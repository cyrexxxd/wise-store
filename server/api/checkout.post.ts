/// POST /api/checkout { nick, items: [{ slug, qty }], method: 'kaspi' | 'card', phone?, promo? }
///  card  → { url } — ссылка на оплату Robokassa;
///  kaspi → { pay: '/pay/<InvId>?t=<token>' } — счёт выставлен в Kaspi на номер покупателя, страница ждёт оплату.
///         Счёт выставляется напрямую от кассира Kaspi Pay (kaspipos).
/// Цены и состав — из каталога в репозитории, браузер присылает только slug и количество.
/// promo — строка кода (WEB-005): скидку, сумму и лимит сервер считает сам, в одной транзакции с заказом.
/// Код не подошёл (истёк, исчерпан, не к этим товарам) — 409 { message, promo: true }, заказа и счёта нет:
/// по полной цене молча не выставляем — покупатель убирает код в корзине и оформляет заново.
/// Разбан — только на забаненный ник: по списку банов от CATDeviceProxy в памяти (banList.ts), до заказа и счёта.
/// MC-023: source — метка ?src= (белый список, иначе null); gift — ник дарителя («Это подарок»); бонус первой
/// покупки — при FLAGS.firstPurchaseBonus и Когтях в корзине: здесь только предварительная проверка (база в этот
/// момент и так читается), окончательно — markPaid под блокировкой ника.
import { nickBanState } from '../utils/banList'
import { needsBanCheck, validateCheckout } from '../utils/catalog'
import { notifyDbDown } from '../utils/discord'
import { createRemoteInvoice, invoiceDescription, KaspiPosError, kaspiUserMessage } from '../utils/kaspipos'
import { markOpenWorkDirty } from '../utils/openWork'
import { createOrder, createOrderWithPromo, kaspiInvoicesToday, nickHasPaidOrder, openKaspiInvoicesForPhone, setProviderRef, setProviderStatus, type Db, type OrderMeta, type Provider } from '../utils/orders'
import { normalizeKzPhone, phoneHash } from '../utils/phone'
import { normalizePromoCode, PROMO_MESSAGES, PromoError } from '../utils/promocodes'
import { allowRequest } from '../utils/rateLimit'
import { paymentUrl } from '../utils/robokassa'
import { normalizeSource } from '../utils/source'

/// Не больше стольких неоплаченных счетов Kaspi на один номер: чужому человеку не завалить push-ами.
const MAX_OPEN_PER_PHONE = 2

export default defineEventHandler(async (event) => {
  const body = await readBody<{ nick?: unknown; items?: unknown; method?: unknown; phone?: unknown; promo?: unknown; source?: unknown; gift?: unknown }>(event)
  const method = body?.method === 'kaspi' ? 'kaspi' : 'card'
  const robokassa = method === 'card' ? useRobokassa() : null
  const kaspipos = method === 'kaspi' && !kaspiPosDead() ? useKaspiPos() : null
  // номер в базе — только HMAC (NUXT_PHONE_HASH_SECRET, обязателен): без секрета Kaspi не открываем
  const hashSecret = String(useRuntimeConfig().phoneHashSecret || '')
  if ((method === 'card' && !robokassa) || (method === 'kaspi' && (!kaspipos || !hashSecret))) {
    throw createError({ statusCode: 503, data: { message: 'Этот способ оплаты скоро откроется.' } })
  }
  // каждый запрос — строка в базе (и счёт в Kaspi): не больше 10 заказов в минуту с одного адреса
  if (!allowRequest(clientIp(event), 10, 60_000)) {
    throw createError({ statusCode: 429, data: { message: 'Слишком много попыток. Подождите минуту.' } })
  }
  const checked = validateCheckout(body?.nick, body?.items, { gift: body?.gift })
  if (!checked.ok) throw createError({ statusCode: 400, data: { message: checked.message } })
  if (needsBanCheck(checked.lines)) {
    const ban = nickBanState(checked.nick)
    if (ban === 'unknown') {
      throw createError({ statusCode: 503, data: { message: 'Проверка банов временно недоступна, попробуйте через пару минут.' } })
    }
    if (ban === 'not_banned') throw createError({ statusCode: 400, data: { message: 'Этот ник не забанен — разбан не нужен.' } })
  }
  const phone = method === 'kaspi' ? normalizeKzPhone(body?.phone) : null
  if (method === 'kaspi' && !phone) {
    throw createError({ statusCode: 400, data: { message: 'Укажите номер Kaspi в формате 8 7XX XXX XX XX.' } })
  }
  // пустая строка/null — без кода; непустая, но не по формату — тот же нейтральный отказ, что и «нет такого»
  const promoRaw = typeof body?.promo === 'string' ? body.promo.trim() : ''
  const promoCode = promoRaw ? normalizePromoCode(promoRaw) : null
  if (promoRaw && !promoCode) throw createError({ statusCode: 409, data: { message: PROMO_MESSAGES.not_found, promo: true } })
  const what = checked.lines.map((l) => (l.qty > 1 ? `${l.name} ×${l.qty}` : l.name)).join(', ')

  let db: Db
  try {
    db = await useDb()
  } catch (error) {
    console.error('[checkout] база недоступна', error)
    notifyDbDown(error instanceof Error ? error.message : String(error))
    throw createError({ statusCode: 502, data: { message: 'Не получилось создать заказ. Попробуйте через минуту.' } })
  }

  // суженный (ok: true) результат проверки — во вложенную функцию сужение по checked.ok не переходит
  const cart = checked
  const meta: OrderMeta = { source: normalizeSource(body?.source), giftFrom: cart.gift ?? null }
  if (cart.bonusClaws) {
    try {
      // уже был оплаченный заказ — бонуса нет; ошибка чтения — бонус не обещаем, заказ всё равно оформляется
      if (!(await nickHasPaidOrder(db, cart.nick))) meta.firstBonusClaws = cart.bonusClaws
    } catch (error) {
      console.warn('[checkout] проверка первой покупки не удалась', error instanceof Error ? error.message : error)
    }
  }
  /// Заказ на сумму к оплате: без кода — по каталогу, с кодом — в транзакции с резервом использования.
  async function newOrder(isTest: boolean, provider: Provider, hash: string | null): Promise<{ invId: number; token: string; total: number }> {
    try {
      if (!promoCode) return { ...(await createOrder(db, cart.nick, cart.lines, cart.total, isTest, provider, hash, null, meta)), total: cart.total }
      return await createOrderWithPromo(db, cart.nick, cart.lines, isTest, provider, hash, promoCode, meta)
    } catch (error) {
      if (error instanceof PromoError) throw createError({ statusCode: 409, data: { message: error.message, promo: true } })
      console.error('[checkout] заказ не создан', error)
      notifyDbDown(error instanceof Error ? error.message : String(error))
      throw createError({ statusCode: 502, data: { message: 'Не получилось создать заказ. Попробуйте через минуту.' } })
    }
  }

  if (method === 'card') {
    const order = await newOrder(robokassa!.isTest, 'robokassa', null)
    return { url: paymentUrl(robokassa!, { invId: order.invId, kzt: order.total, description: `wisepvp.net #${order.invId}: ${what} → ${checked.nick}` }) }
  }

  // Kaspi: лимиты до выставления счёта (номер в базе — только хэш)
  const hash = phoneHash(phone!, hashSecret)
  if (await openKaspiInvoicesForPhone(db, hash) >= MAX_OPEN_PER_PHONE) {
    throw createError({ statusCode: 429, data: { message: 'На этот номер уже выставлены неоплаченные счета — оплатите их в Kaspi или подождите сутки.' } })
  }
  const dailyLimit = Number(useRuntimeConfig().kaspipos.dailyLimit) || 40
  if (await kaspiInvoicesToday(db) >= dailyLimit) {
    console.error(`[checkout] дневной бюджет счетов Kaspi (${dailyLimit}) исчерпан`)
    throw createError({ statusCode: 429, data: { message: 'Оплата через Kaspi на сегодня недоступна — оплатите картой или попробуйте завтра.' } })
  }
  const order = await newOrder(false, 'kaspipos', hash)
  // новый неоплаченный заказ — фоновая сверка перечитает списки (и ещё раз, когда к заказу привяжется счёт)
  markOpenWorkDirty()
  const pay = `/pay/${order.invId}?t=${order.token}`
  let ref: number
  try {
    // сумма — из заказа (после скидки): её же сверит markPaid с оплатой Kaspi
    ref = await createRemoteInvoice(kaspipos!, kaspiposFetch, { phone8: phone!, kzt: order.total, comment: invoiceDescription(order.invId, what) })
    markKaspiPosAlive()
  } catch (error) {
    console.error(`[checkout] счёт Kaspi (кассир) для заказа ${order.invId} не выставлен`, error instanceof Error ? error.message : error)
    if (error instanceof KaspiPosError && error.sessionDead) {
      // сессия/версия: Kaspi не принял запрос кассира — счёта нет; заказ закрываем (и резерв промокода), оплату скрываем
      markKaspiPosDead(error.message)
      await setProviderStatus(db, order.invId, 'error').catch(() => {})
      markOpenWorkDirty()
      throw createError({ statusCode: 503, data: { message: kaspiUserMessage(error) } })
    }
    if (error instanceof KaspiPosError && error.definitiveRejection) {
      // внятный отказ Kaspi (неверный номер и т.п.) — счёта нет: страница сразу покажет ошибку, сверка заказ не трогает,
      // резерв промокода освобождается (setProviderStatus)
      await setProviderStatus(db, order.invId, 'error').catch(() => {})
      markOpenWorkDirty()
      throw createError({ statusCode: 502, data: { message: kaspiUserMessage(error) } })
    }
    // сеть, таймаут, 5xx, непонятный ответ — счёт мог создаться: сверка найдёт его по комментарию, покупатель ждёт;
    // резерв промокода держится (не найдётся — lost, затем освобождение по сроку резерва)
    return { pay }
  }
  try {
    await setProviderRef(db, order.invId, String(ref), 'pending')
    markOpenWorkDirty()
  } catch (error) {
    // счёт в Kaspi уже есть: сверка найдёт его по комментарию и привяжет
    console.error(`[checkout] счёт Kaspi ${ref} не привязан к заказу ${order.invId}`, error)
  }
  return { pay }
})
