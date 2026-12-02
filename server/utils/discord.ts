/// Уведомления владельцу в Discord через вебхук канала (NUXT_DISCORD_WEBHOOK_URL). Только оповещение:
/// никогда не бросает и не задерживает оплату/выдачу — вызывать через `void`. Пустой URL — уведомления выключены.
import type { CheckoutLine } from './catalog'
import type { Db } from './orders'

const WEBHOOK_RE = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/

type PostFn = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number }>

function webhookUrl(): string {
  // вне Nitro (vitest) useRuntimeConfig не определён — уведомления просто выключены
  try { return String(useRuntimeConfig().discordWebhookUrl || '') } catch { return '' }
}

export async function notifyDiscord(text: string, deps: { url?: string; post?: PostFn } = {}): Promise<boolean> {
  const url = deps.url ?? webhookUrl()
  if (!url) return false
  if (!WEBHOOK_RE.test(url)) {
    console.warn('[discord] NUXT_DISCORD_WEBHOOK_URL не похож на вебхук Discord — уведомление не отправлено')
    return false
  }
  const post: PostFn = deps.post ?? ((u, init) => fetch(u, { ...init, signal: AbortSignal.timeout(5_000) }))
  try {
    const res = await post(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // allowed_mentions: ни ник, ни название товара не пингуют @everyone/@here/роли
      body: JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } }),
    })
    if (res.status >= 300) console.warn(`[discord] вебхук ответил ${res.status}`)
    return res.status < 300
  } catch (e) {
    console.warn(`[discord] не отправлено: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}

const kzt = (n: number) => `${new Intl.NumberFormat('ru-RU').format(n).replace(/ /g, ' ')} ₸`

/// amountKzt — оплаченная сумма (после скидки). Промокод (WEB-005) — отдельным звеном: код и размер скидки;
/// код создаёт только админка ([A-Z0-9_-]), в обратных кавычках он безопасен.
/// MC-023: giftFrom — даритель (ник по NICK_RE), firstBonus — выданные Когти за первую покупку, source — метка
/// источника из белого списка (mc/ds/site). Всё это в конце строки и только если есть.
export function formatPaid(o: { invId: number; nick: string; items: CheckoutLine[]; amountKzt: number; provider: string; isTest: boolean;
  promoCode?: string | null; discountKzt?: number | null; giftFrom?: string | null; firstBonus?: number | null; source?: string | null }): string {
  const what = o.items.map((l) => (l.qty > 1 ? `${l.name} ×${l.qty}` : l.name)).join(', ')
  const via = o.provider === 'kaspipos' ? 'Kaspi' : o.provider === 'robokassa' ? 'Robokassa' : o.provider
  const promo = o.promoCode ? ` · 🏷️ \`${o.promoCode}\` −${kzt(o.discountKzt ?? 0)}` : ''
  const gift = o.giftFrom ? ` · 🎁 от \`${o.giftFrom}\`` : ''
  const bonus = o.firstBonus && o.firstBonus > 0 ? ` · ⭐ +${o.firstBonus} Когтей за первую покупку` : ''
  const source = o.source ? ` · 📍 ${o.source}` : ''
  return `💰 **#${o.invId}** · \`${o.nick}\` · ${what} · **${kzt(o.amountKzt)}**${promo} · ${via}${o.isTest ? ' · ТЕСТ' : ''}${gift}${bonus}${source}`
}

/// Уведомление об оплаченном заказе: ник, товары, сумма и промокод берутся из БД.
export async function notifyOrderPaid(db: Db, invId: number): Promise<void> {
  if (!webhookUrl()) return
  try {
    const rows = await db.query<{ nick: string; items: unknown; amount_kzt: string; provider: string; is_test: boolean;
      promo_code: string | null; discount_kzt: string | null; gift_from: string | null; first_bonus_claws: number | null; source: string | null }>(
      `SELECT nick, items, amount_kzt, provider, is_test, promo_code, discount_kzt, gift_from, first_bonus_claws, source
         FROM orders WHERE inv_id = $1`, [invId])
    const r = rows[0]
    if (!r) return
    const items = (typeof r.items === 'string' ? JSON.parse(r.items) : r.items) as CheckoutLine[]
    await notifyDiscord(formatPaid({
      invId, nick: r.nick, items, amountKzt: Number(r.amount_kzt), provider: r.provider, isTest: r.is_test,
      promoCode: r.promo_code, discountKzt: r.discount_kzt === null ? null : Number(r.discount_kzt),
      giftFrom: r.gift_from, firstBonus: r.first_bonus_claws, source: r.source,
    }))
  } catch (e) {
    console.warn(`[discord] заказ ${invId}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/// Тревога, требующая действий владельца (сессия кассира, возврат, неверная сумма).
export function notifyAlert(text: string): void {
  void notifyDiscord(`⚠️ ${text}`)
}

/// Тревога «база недоступна»: магазин при этом выглядит живым (главная и каталог отдаются), а заказы не
/// создаются — в октябре и ноябре 2026 такой простой дважды длился неделями незамеченным. Зовут оформление
/// заказа и фоновая сверка; повтор — не чаще раза в DB_ALERT_EVERY_MS, пока база не ответит (notifyDbUp).
export const DB_ALERT_EVERY_MS = 3 * 60 * 60_000
let dbDownAlertAt: number | undefined

/// true — тревога отправлена (а не подавлена как повтор).
export function notifyDbDown(reason: string, nowMs: number = Date.now()): boolean {
  if (dbDownAlertAt !== undefined && nowMs - dbDownAlertAt < DB_ALERT_EVERY_MS) return false
  dbDownAlertAt = nowMs
  notifyAlert(`База магазина недоступна — заказы не создаются: ${reason.slice(0, 300)}`)
  return true
}

/// База ответила. true — до этого была тревога, отправлено «снова работает».
export function notifyDbUp(): boolean {
  if (dbDownAlertAt === undefined) return false
  dbDownAlertAt = undefined
  void notifyDiscord('✅ База магазина снова доступна — заказы создаются')
  return true
}
