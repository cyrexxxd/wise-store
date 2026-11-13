/// Промокоды в Postgres (WEB-005): проверка кода по базе, резерв использования, списание при оплате,
/// освобождение и операции админки. Расчёт скидки — чистый, в promocodes.ts.
///
/// Жизнь использования (promo_uses, одна строка на заказ):
///   reserved — заказ создан, счёт ждёт оплату; место в лимите кода занято до hold_until;
///   used     — заказ оплачен (в той же транзакции, что markPaid);
///   released — Kaspi подтвердил отмену/истечение, счёт не выставился (error) или вышел срок резерва.
/// Лимит считает used + reserved с hold_until в будущем. Поэтому просроченный резерв перестаёт занимать
/// место сразу, даже если очистка (releaseExpiredPromoHolds) ещё не прошла: она лишь приводит статус в порядок.
///
/// Тип Db берётся из orders.ts только как тип: orders.ts сам вызывает отсюда списание/освобождение,
/// и обратного импорта в рантайме быть не должно.
import type { CheckoutLine } from './catalog'
import type { Db } from './orders'
import {
  computePromoDiscount, PROMO_HOLD_HOURS, PromoError, promoUnusableReason,
  type PromoCalc, type PromoInput, type PromoKind, type PromoRule, type PromoScope, type ProductType,
} from './promocodes'

interface PromoRowSql {
  id: number
  code: string
  kind: string
  value: number
  scope: string
  scope_type: string | null
  scope_slugs: string[] | null
  expires_ms: number | string | null
  max_uses: number | null
  active: boolean
  now_ms: number | string
}

// Время — числом миллисекунд из самой базы (и «сейчас» тоже оттуда): драйверы по-разному отдают timestamptz,
// а часы сервера сайта и базы могут расходиться — срок кода сравнивается с часами базы, как и резервы.
const PROMO_COLS = `id, code, kind, value, scope, scope_type, scope_slugs, max_uses, active,
  (extract(epoch FROM expires_at) * 1000)::float8 AS expires_ms, (extract(epoch FROM now()) * 1000)::float8 AS now_ms`

/// Сколько мест в лимите кода занято: оплаченные + действующие резервы.
const TAKEN = `count(*) FILTER (WHERE state = 'used' OR (state = 'reserved' AND hold_until > now()))`

const toRule = (r: Pick<PromoRowSql, 'kind' | 'value' | 'scope' | 'scope_type' | 'scope_slugs'>): PromoRule => ({
  kind: r.kind as PromoKind,
  value: Number(r.value),
  scope: r.scope as PromoScope,
  scopeType: (r.scope_type as ProductType | null) ?? null,
  scopeSlugs: r.scope_slugs ?? null,
})

export interface PromoApplied extends PromoCalc {
  promoId: number
  code: string
}

/// Проверить код по базе и посчитать скидку на корзину. lock — для оформления: строка кода блокируется
/// (SELECT … FOR UPDATE) до конца транзакции, поэтому конкурирующие заказы с этим кодом проходят проверку
/// лимита по очереди и последнее место достаётся ровно одному. Без lock — превью корзины, ничего не меняет.
/// Отказ — PromoError с понятным покупателю текстом.
export async function checkPromo(q: Db, code: string, lines: readonly CheckoutLine[], lock: boolean): Promise<PromoApplied> {
  const rows = await q.query<PromoRowSql>(`SELECT ${PROMO_COLS} FROM promo_codes WHERE code = $1${lock ? ' FOR UPDATE' : ''}`, [code])
  const p = rows[0]
  if (!p) throw new PromoError('not_found')
  // при оформлении — без SKIP LOCKED: ждём оплату, держащую строку резерва, и видим её итог (иначе просроченный,
  // но оплачиваемый прямо сейчас резерв выпал бы и из очистки, и из TAKEN — лимит превысился бы молча)
  if (lock) await releaseExpiredPromoHolds(q, Number(p.id), false)
  const taken = Number((await q.query<{ n: string }>(`SELECT ${TAKEN}::text AS n FROM promo_uses WHERE promo_id = $1`, [p.id]))[0]!.n)
  const why = promoUnusableReason({
    active: Boolean(p.active),
    expiresAt: p.expires_ms === null ? null : new Date(Number(p.expires_ms)),
    maxUses: p.max_uses === null ? null : Number(p.max_uses),
  }, taken, new Date(Number(p.now_ms)))
  if (why) throw new PromoError(why)
  const r = computePromoDiscount(toRule(p), lines)
  if (!r.ok) throw new PromoError(r.reason)
  return { promoId: Number(p.id), code: p.code, ...r.calc }
}

/// Занять место в лимите за только что созданным заказом (та же транзакция, что INSERT заказа и checkPromo
/// с lock). Срок резерва — от времени создания заказа (PROMO_HOLD_HOURS). UNIQUE(inv_id): один код на заказ.
export async function reservePromoUse(q: Db, promoId: number, invId: number): Promise<void> {
  await q.query(
    `INSERT INTO promo_uses (promo_id, inv_id, hold_until)
     SELECT $1, inv_id, created_at + make_interval(hours => $3) FROM orders WHERE inv_id = $2`,
    [promoId, invId, PROMO_HOLD_HOURS],
  )
}

/// Списание при оплате — вызывается из markPaid в его транзакции (строка заказа уже заблокирована).
///  none — заказ без промокода; used — резерв засчитан;
///  late — резерв уже был освобождён (Kaspi отменил/истёк счёт или вышел срок), а деньги всё же пришли:
///         использование засчитывается (покупатель заплатил сумму со скидкой), но лимит мог быть превышен —
///         вызывающий поднимает тревогу для ручной сверки, молча это не проходит.
export async function settlePromoUse(q: Db, invId: number): Promise<'none' | 'used' | 'late'> {
  // FOR UPDATE: если очистка резервов успела изменить строку, видим уже её итог, а не старый снимок
  const rows = await q.query<{ id: number; state: string; expired: boolean }>(
    'SELECT id, state, hold_until <= now() AS expired FROM promo_uses WHERE inv_id = $1 FOR UPDATE', [invId])
  const use = rows[0]
  if (!use) return 'none'
  if (use.state === 'used') return 'used'
  await q.query(`UPDATE promo_uses SET state = 'used', settled_at = now() WHERE id = $1`, [use.id])
  // просроченный резерв уже не держал место в лимите (TAKEN его не считает) — оплата по нему тоже «поздняя»
  return use.state === 'released' || Boolean(use.expired) ? 'late' : 'used'
}

/// Освободить резерв заказа: Kaspi подтвердил отмену/истечение или счёт точно не выставлен (error).
/// Оплаченное (used) не трогается. true — резерв был и освобождён.
export async function releasePromoUse(q: Db, invId: number): Promise<boolean> {
  const rows = await q.query(
    `UPDATE promo_uses SET state = 'released', settled_at = now() WHERE inv_id = $1 AND state = 'reserved' RETURNING id`,
    [invId],
  )
  return rows.length > 0
}

/// Освободить резервы с истёкшим сроком (lost-счёт так и не нашёлся за 25 ч, Robokassa не оплачена).
/// Зовут фоновая сверка и оформление перед проверкой лимита (тогда — только по своему коду).
/// skipLocked (фоновая сверка): строку, которую прямо сейчас списывает markPaid, не ждём и не трогаем — её
/// судьбу решит он. Оформление (checkPromo) зовёт с skipLocked = false: ждёт такую оплату, чтобы считать лимит
/// по её итогу. Возвращает число освобождённых.
export async function releaseExpiredPromoHolds(db: Db, promoId?: number, skipLocked = true): Promise<number> {
  const rows = await db.query(
    `WITH due AS (
       SELECT id FROM promo_uses
        WHERE state = 'reserved' AND hold_until <= now() AND ($1::int IS NULL OR promo_id = $1::int)
        ORDER BY id FOR UPDATE${skipLocked ? ' SKIP LOCKED' : ''}
     )
     UPDATE promo_uses u SET state = 'released', settled_at = now() FROM due WHERE u.id = due.id RETURNING u.id`,
    [promoId ?? null],
  )
  return rows.length
}

// ─── админка ───

export interface PromoListItem {
  id: number
  code: string
  kind: PromoKind
  value: number
  scope: PromoScope
  scopeType: ProductType | null
  scopeSlugs: string[] | null
  expiresAt: string | null
  maxUses: number | null
  active: boolean
  createdAt: string
  /// оплаченные заказы с кодом
  used: number
  /// неоплаченные заказы, ещё держащие место в лимите
  reserved: number
}

/// Список кодов для админки — только сами коды и счётчики, без заказов и покупателей.
export async function listPromoCodes(db: Db): Promise<PromoListItem[]> {
  await releaseExpiredPromoHolds(db)
  const rows = await db.query<Omit<PromoRowSql, 'now_ms'> & { created_ms: number | string; used: string; reserved: string }>(
    `SELECT c.id, c.code, c.kind, c.value, c.scope, c.scope_type, c.scope_slugs, c.max_uses, c.active,
            (extract(epoch FROM c.expires_at) * 1000)::float8 AS expires_ms,
            (extract(epoch FROM c.created_at) * 1000)::float8 AS created_ms,
            (SELECT count(*) FROM promo_uses u WHERE u.promo_id = c.id AND u.state = 'used')::text AS used,
            (SELECT count(*) FROM promo_uses u WHERE u.promo_id = c.id AND u.state = 'reserved' AND u.hold_until > now())::text AS reserved
       FROM promo_codes c ORDER BY c.active DESC, c.created_at DESC, c.id DESC`,
  )
  return rows.map((r) => ({
    id: Number(r.id),
    ...toRule(r),
    code: r.code,
    expiresAt: r.expires_ms === null ? null : new Date(Number(r.expires_ms)).toISOString(),
    maxUses: r.max_uses === null ? null : Number(r.max_uses),
    active: Boolean(r.active),
    createdAt: new Date(Number(r.created_ms)).toISOString(),
    used: Number(r.used),
    reserved: Number(r.reserved),
  }))
}

/// Новый код. null — такой код уже есть (в том числе выключенный: коды не удаляются, и старое имя не
/// переиспользуется, чтобы в заказах и Discord код однозначно указывал на свои условия).
export async function createPromoCode(db: Db, p: PromoInput): Promise<number | null> {
  const rows = await db.query<{ id: number }>(
    `INSERT INTO promo_codes (code, kind, value, scope, scope_type, scope_slugs, expires_at, max_uses)
     VALUES ($1, $2, $3, $4, $5, $6::text[], $7::timestamptz, $8) ON CONFLICT (code) DO NOTHING RETURNING id`,
    [p.code, p.kind, p.value, p.scope, p.scopeType, p.scopeSlugs, p.expiresAt?.toISOString() ?? null, p.maxUses],
  )
  return rows[0] ? Number(rows[0].id) : null
}

/// Выключить код (не удалять: на него ссылаются заказы). Уже созданные заказы с кодом оплачиваются
/// как выставлены; новые с ним не оформляются. false — кода нет.
export async function disablePromoCode(db: Db, id: number): Promise<boolean> {
  const rows = await db.query(
    'UPDATE promo_codes SET active = false, disabled_at = coalesce(disabled_at, now()) WHERE id = $1 RETURNING id',
    [id],
  )
  return rows.length > 0
}
