/// POST /api/promocodes/validate { code, items: [{ slug, qty }] } — превью скидки для корзины (WEB-005).
/// Ничего не резервирует и не меняет: место в лимите занимает только оформление (/api/checkout), где код
/// проверяется заново. Ответ — только то, что покупатель и так увидит: код, сумма, скидка, итог.
/// Отказ — 409 с нейтральным текстом (нет такого / выключен / истёк / исчерпан звучат одинаково).
import { validateCheckout } from '../../utils/catalog'
import { normalizePromoCode, PROMO_MESSAGES, PromoError } from '../../utils/promocodes'
import { checkPromo } from '../../utils/promoReservations'
import { allowRequest } from '../../utils/rateLimit'

/// Ник для превью не нужен — проверяется только корзина; validateCheckout требует ник, даём заведомо валидный.
const PREVIEW_NICK = 'preview'

export default defineEventHandler(async (event) => {
  // перебор кодов: не больше 20 проверок в минуту с адреса (свой ключ — лимит оформления не делит)
  if (!allowRequest(`promo-validate:${clientIp(event)}`, 20, 60_000)) {
    throw createError({ statusCode: 429, data: { message: 'Слишком много попыток. Подождите минуту.' } })
  }
  const body = await readBody<{ code?: unknown; items?: unknown }>(event)
  const code = normalizePromoCode(body?.code)
  if (!code) throw createError({ statusCode: 409, data: { message: PROMO_MESSAGES.not_found } })
  const checked = validateCheckout(PREVIEW_NICK, body?.items)
  if (!checked.ok) throw createError({ statusCode: 400, data: { message: checked.message } })

  let db
  try {
    db = await useDb()
  } catch (error) {
    console.error('[promo] база недоступна', error)
    throw createError({ statusCode: 502, data: { message: 'Не получилось проверить промокод. Попробуйте через минуту.' } })
  }
  try {
    const p = await checkPromo(db, code, checked.lines, false)
    return { code: p.code, subtotal: p.subtotal, discount: p.discount, total: p.total }
  } catch (error) {
    if (error instanceof PromoError) throw createError({ statusCode: 409, data: { message: error.message } })
    console.error('[promo] проверка не удалась', error)
    throw createError({ statusCode: 502, data: { message: 'Не получилось проверить промокод. Попробуйте через минуту.' } })
  }
})
