/// Заказы и очередь выдачи в Postgres. Чистая логика поверх интерфейса Db — в проде это postgres.js
/// (server/utils/db.ts), в тестах PGlite (настоящий Postgres в WASM), поэтому транзакции и FOR UPDATE
/// проверяются по-настоящему.
///
/// Жизнь заказа: pending (ссылка выдана) → paid (ResultURL прошёл проверку, строки выдачи созданы).
/// Жизнь строки выдачи: pending → claimed (плагин забрал) → done | failed (плагин подтвердил).
/// Игрок не в сети — плагин не подтверждает, строка через CLAIM_TIMEOUT возвращается в pending.
/// Тестовый заказ (Robokassa IsTest) выдачу НЕ получает — иначе тестовая «оплата» раздавала бы товар даром;
/// исключение — явный allowTestDelivery (только локальный стенд).
///
/// У строки выдачи есть адресат (target): game — плагин WiseDelivery на CAT, proxy — CATDeviceProxy на
/// Velocity-прокси (разбан). Каждый плагин видит и подтверждает только свои строки.
import { deliveryCommands, firstBonusCommands, type CheckoutLine, type DeliveryTarget } from './catalog'
import { notifyAlert } from './discord'
import { markOpenWorkDirty, noteGameDelivery } from './openWork'
import { markProxyOpen } from './unbanQueue'
import { checkPromo, releasePromoUse, reservePromoUse, settlePromoUse } from './promoReservations'
import { sameAmount } from './robokassa'

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>
  tx<T>(fn: (q: Db) => Promise<T>): Promise<T>
}

/// Через сколько незаподтверждённая строка снова отдаётся плагину. Плагин не начинает новые строки
/// партии позже 60 с после её получения — запас вдвое.
export const CLAIM_TIMEOUT_SECONDS = 120

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  inv_id      INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nick        TEXT NOT NULL,
  items       JSONB NOT NULL,
  amount_kzt  NUMERIC(12,2) NOT NULL CHECK (amount_kzt > 0),
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','refunded')),
  is_test     BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at     TIMESTAMPTZ,
  result_raw  JSONB
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'robokassa';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS provider_ref TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS provider_status TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS public_token UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE orders ADD COLUMN IF NOT EXISTS phone_hash TEXT;
CREATE INDEX IF NOT EXISTS orders_phone_hash ON orders (phone_hash) WHERE phone_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_provider_ref ON orders (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS deliveries (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inv_id       INTEGER NOT NULL REFERENCES orders(inv_id),
  line_no      INTEGER NOT NULL,
  nick         TEXT NOT NULL,
  command      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','done','failed')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  claimed_at   TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  error        TEXT,
  UNIQUE (inv_id, line_no)
);
CREATE INDEX IF NOT EXISTS deliveries_queue ON deliveries (status, lower(nick), inv_id, line_no);
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS target TEXT NOT NULL DEFAULT 'game';
CREATE INDEX IF NOT EXISTS deliveries_proxy_open ON deliveries (inv_id, line_no) WHERE target = 'proxy' AND status IN ('pending', 'claimed');
CREATE TABLE IF NOT EXISTS promo_codes (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  kind         TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  value        INTEGER NOT NULL CHECK (value > 0 AND (kind <> 'percent' OR value <= 100)),
  scope        TEXT NOT NULL CHECK (scope IN ('all','type','slugs')),
  scope_type   TEXT CHECK (scope_type IN ('rank','currency')),
  scope_slugs  TEXT[],
  expires_at   TIMESTAMPTZ,
  max_uses     INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
  active       BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  disabled_at  TIMESTAMPTZ,
  CHECK ((scope = 'all' AND scope_type IS NULL AND scope_slugs IS NULL)
      OR (scope = 'type' AND scope_type IS NOT NULL AND scope_slugs IS NULL)
      OR (scope = 'slugs' AND scope_type IS NULL AND cardinality(scope_slugs) > 0))
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_id INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kzt NUMERIC(12,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kzt NUMERIC(12,2);
CREATE TABLE IF NOT EXISTS promo_uses (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  promo_id     INTEGER NOT NULL REFERENCES promo_codes(id),
  inv_id       INTEGER NOT NULL UNIQUE REFERENCES orders(inv_id),
  state        TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','used','released')),
  reserved_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  hold_until   TIMESTAMPTZ NOT NULL,
  settled_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS promo_uses_taken ON promo_uses (promo_id, state, hold_until);
CREATE INDEX IF NOT EXISTS promo_uses_due ON promo_uses (hold_until) WHERE state = 'reserved';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gift_from TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS first_bonus_claws INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS kaspi_qr TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS kaspi_qr_expires TIMESTAMPTZ;
`
// QR Kaspi (2026-12-11, вместо счёта на номер): kaspi_qr — ссылка из QR (https://qr.kaspi.kz/...), kaspi_qr_expires —
// до какого момента его можно отсканировать. provider_ref такого заказа — «qr:<QrOperationId>». Только добавление.
// MC-023: source — метка ?src= (mc/ds/site), gift_from — ник дарителя, first_bonus_claws — Когти за первую покупку:
// при оформлении — сколько положено, если заказ окажется первым; при оплате markPaid оставляет число (бонус выдан)
// или ставит 0 (у ника уже был оплаченный заказ). Все три — только добавление, NULL у старых заказов.

export async function ensureSchema(db: Db): Promise<void> {
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await db.query(stmt)
}

/// Провайдер новых заказов: robokassa (карта) или kaspipos (Kaspi напрямую от кассира: с 2026-12-11 — QR, provider_ref
/// «qr:<id>»; старые заказы — счёт по номеру, provider_ref — номер счёта без префикса).
/// В старых строках БД бывают и другие значения provider — такие заказы только показываются, не сверяются.
export type Provider = 'robokassa' | 'kaspipos'

/// Снимок промокода в заказе: код хранится строкой, чтобы заказ и уведомление показывали его и после выключения.
export interface OrderPromo { promoId: number; code: string; subtotal: number; discount: number }

/// Необязательные сведения о заказе (MC-023): источник, даритель, Когти за первую покупку (если заказ окажется первым).
export interface OrderMeta { source?: string | null; giftFrom?: string | null; firstBonusClaws?: number | null }

/// Новый заказ. token — секрет страницы ожидания оплаты (номер заказа последовательный, по нему одному статус не отдаём).
/// totalKzt — сумма к оплате (после скидки, если есть promo): её же выставляет счёт и сверяет markPaid.
export async function createOrder(db: Db, nick: string, lines: readonly CheckoutLine[], totalKzt: number, isTest: boolean,
  provider: Provider = 'robokassa', phoneHash: string | null = null, promo: OrderPromo | null = null, meta: OrderMeta = {}): Promise<{ invId: number; token: string }> {
  const rows = await db.query<{ inv_id: number; public_token: string }>(
    `INSERT INTO orders (nick, items, amount_kzt, is_test, provider, phone_hash, promo_id, promo_code, subtotal_kzt, discount_kzt,
       source, gift_from, first_bonus_claws)
     VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING inv_id, public_token::text AS public_token`,
    [nick, JSON.stringify(lines), totalKzt, isTest, provider, phoneHash, promo?.promoId ?? null, promo?.code ?? null, promo?.subtotal ?? null, promo?.discount ?? null,
      meta.source ?? null, meta.giftFrom ?? null, meta.firstBonusClaws && meta.firstBonusClaws > 0 ? meta.firstBonusClaws : null],
  )
  return { invId: Number(rows[0]!.inv_id), token: rows[0]!.public_token }
}

/// Был ли у ника (без учёта регистра) оплаченный заказ — для бонуса первой покупки. Возвращённые тоже считаются
/// (иначе «купил — вернул — купил снова» давал бы бонус повторно), тестовые — нет. Зовётся только из checkout,
/// когда база и так читается; окончательно решает markPaid под блокировкой ника.
export async function nickHasPaidOrder(db: Db, nick: string, exceptInvId = 0): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM orders WHERE lower(nick) = lower($1) AND inv_id <> $2 AND status IN ('paid', 'refunded') AND NOT is_test LIMIT 1`,
    [nick, exceptInvId],
  )
  return rows.length > 0
}

/// Заказ с промокодом — одной транзакцией: строка кода блокируется (FOR UPDATE), ограничения и скидка
/// проверяются заново по актуальной корзине, затем создаются заказ на сумму со скидкой и резерв использования.
/// Сбой на любом шаге откатывает всё — заказа без резерва или резерва без заказа не бывает.
/// Код не подошёл — PromoError (заказ не создаётся, счёт не выставляется).
export async function createOrderWithPromo(db: Db, nick: string, lines: readonly CheckoutLine[], isTest: boolean,
  provider: Provider, phoneHash: string | null, code: string, meta: OrderMeta = {}): Promise<{ invId: number; token: string; total: number } & OrderPromo> {
  return db.tx(async (q) => {
    const p = await checkPromo(q, code, lines, true)
    const order = await createOrder(q, nick, lines, p.total, isTest, provider, phoneHash, p, meta)
    await reservePromoUse(q, p.promoId, order.invId)
    return { ...order, promoId: p.promoId, code: p.code, subtotal: p.subtotal, discount: p.discount, total: p.total }
  })
}

/// Счёт у платёжного сервиса выставлен — запомнить его id (для вебхука и сверки статуса).
export async function setProviderRef(db: Db, invId: number, ref: string, status: string | null): Promise<void> {
  await db.query('UPDATE orders SET provider_ref = $2, provider_status = $3 WHERE inv_id = $1', [invId, ref, status])
}

/// Неоплаченные счета Kaspi на этот номер за сутки (кроме отменённых/истёкших) — защита от спама счетами чужим людям.
export async function openKaspiInvoicesForPhone(db: Db, phoneHash: string): Promise<number> {
  const rows = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM orders WHERE provider = 'kaspipos' AND phone_hash = $1 AND status = 'pending'
       AND created_at > now() - interval '24 hours' AND coalesce(provider_status, '') NOT IN ('cancelled', 'expired', 'error')`,
    [phoneHash],
  )
  return Number(rows[0]!.n)
}

/// Счета Kaspi, выставленные с начала суток по Алматы: защита от спама счетами (у кассира лимита тарифа
/// нет, но частые счета заметны антифроду Kaspi).
export async function kaspiInvoicesToday(db: Db): Promise<number> {
  const rows = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM orders WHERE provider = 'kaspipos'
       AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Almaty') AT TIME ZONE 'Asia/Almaty')`,
  )
  return Number(rows[0]!.n)
}

/// Привязать счёт к заказу, если связь не записалась при выставлении (только если ещё не привязан).
export async function linkProviderRef(db: Db, invId: number, ref: string, provider: Provider): Promise<boolean> {
  const rows = await db.query(
    `UPDATE orders SET provider_ref = $2 WHERE inv_id = $1 AND provider = $3 AND provider_ref IS NULL RETURNING inv_id`,
    [invId, ref, provider],
  )
  return rows.length > 0
}

/// Полный возврат: заказ refunded, невыданные строки выдачи снимаются (уже выданное снимает администратор вручную).
export async function refundOrder(db: Db, invId: number): Promise<{ undelivered: number; delivered: number }> {
  return db.tx(async (q) => {
    await q.query(`UPDATE orders SET status = 'refunded' WHERE inv_id = $1`, [invId])
    const cancelled = await q.query(
      `UPDATE deliveries SET status = 'failed', error = 'refunded' WHERE inv_id = $1 AND status IN ('pending', 'claimed') RETURNING id`,
      [invId],
    )
    const done = await q.query(`SELECT 1 FROM deliveries WHERE inv_id = $1 AND status = 'done'`, [invId])
    return { undelivered: cancelled.length, delivered: done.length }
  }).finally(markOpenWorkDirty)
}

export interface KaspiOrderToSync {
  invId: number; providerRef: string | null; providerStatus: string | null; ageSeconds: number
  /** Срок QR (мс эпохи) — для заказов с QR; у счетов по номеру null. */
  qrExpiresAtMs: number | null
}

/// Неоплаченные заказы кассира Kaspi (kaspipos) моложе 25 ч (счёт живёт 24 ч) — для фоновой сверки со статусом в Kaspi.
/// Без заказов, у которых счёта точно нет (не привязан и помечен error), и без окончательных статусов
/// (отклонён/истёк — у Kaspi в оплату не переходят). Заказы других провайдеров сюда не попадают.
export async function kaspiOrdersToSync(db: Db, limit = 100): Promise<KaspiOrderToSync[]> {
  const rows = await db.query<{ inv_id: number; provider_ref: string | null; provider_status: string | null; age: string; qr_exp: string | null }>(
    `SELECT inv_id, provider_ref, provider_status, extract(epoch FROM now() - created_at)::int::text AS age,
            (extract(epoch FROM kaspi_qr_expires) * 1000)::bigint::text AS qr_exp FROM orders
      WHERE provider = 'kaspipos' AND status = 'pending' AND created_at > now() - interval '25 hours'
        AND NOT (provider_ref IS NULL AND coalesce(provider_status, '') = 'error')
        AND coalesce(provider_status, '') NOT IN ('cancelled', 'expired', 'qr_expired')
      ORDER BY created_at DESC LIMIT $1`,
    [limit],
  )
  return rows.map((r) => ({ invId: Number(r.inv_id), providerRef: r.provider_ref, providerStatus: r.provider_status, ageSeconds: Number(r.age),
    qrExpiresAtMs: r.qr_exp === null ? null : Number(r.qr_exp) }))
}

/// Оплаченные заказы кассира Kaspi (kaspipos) с ещё не выданными строками — проверить, не вернули ли деньги:
/// вебхука о возврате у Kaspi нет, а невыданное после возврата выдавать нельзя (игрок не в сети, владелец вернул).
/// Только счета по номеру: у оплаты по QR сумму возвратов в статусе Kaspi не видно — возврат QR-заказа снимается вручную.
export async function kaspiposPaidUndelivered(db: Db, limit = 20): Promise<Array<{ invId: number; providerRef: string }>> {
  const rows = await db.query<{ inv_id: number; provider_ref: string }>(
    `SELECT o.inv_id, o.provider_ref FROM orders o WHERE o.provider = 'kaspipos' AND o.status = 'paid' AND o.provider_ref IS NOT NULL
        AND o.provider_ref NOT LIKE 'qr:%'
        AND o.paid_at > now() - interval '25 hours'
        AND EXISTS (SELECT 1 FROM deliveries d WHERE d.inv_id = o.inv_id AND d.status IN ('pending', 'claimed'))
      ORDER BY o.paid_at DESC LIMIT $1`,
    [limit],
  )
  return rows.map((r) => ({ invId: Number(r.inv_id), providerRef: r.provider_ref }))
}

/// Статусы провайдера, после которых счёта к оплате точно нет: Kaspi подтвердил отмену/истечение или
/// отказал при выставлении (error). Резерв промокода такого заказа освобождается вместе с записью статуса.
/// lost сюда НЕ входит: счёт мог создаться и ещё ищется — резерв держится до hold_until (25 ч).
const RELEASE_PROMO_ON = new Set(['cancelled', 'expired', 'error'])

/// expectRef (если передан) — статус пишется, только пока у заказа этот provider_ref: ответ Kaspi о прежнем QR,
/// пришедший после замены QR, новый QR не отменяет и резерв промокода не освобождает.
export async function setProviderStatus(db: Db, invId: number, status: string, expectRef?: string | null): Promise<void> {
  const sql = expectRef === undefined
    ? 'UPDATE orders SET provider_status = $2 WHERE inv_id = $1 RETURNING inv_id'
    : 'UPDATE orders SET provider_status = $2 WHERE inv_id = $1 AND provider_ref IS NOT DISTINCT FROM $3 RETURNING inv_id'
  const params = expectRef === undefined ? [invId, status] : [invId, status, expectRef]
  if (!RELEASE_PROMO_ON.has(status)) {
    await db.query(sql, params)
    return
  }
  // одной транзакцией; UPDATE блокирует строку заказа — как FOR UPDATE в markPaid, поэтому освобождение
  // и списание резерва одного заказа идут строго по очереди
  await db.tx(async (q) => {
    if ((await q.query(sql, params)).length) await releasePromoUse(q, invId)
  })
}

export interface OrderView {
  invId: number
  status: string
  /// строка из БД: у старых заказов бывают провайдеры, которых в Provider больше нет
  provider: string
  providerRef: string | null
  providerStatus: string | null
  amountKzt: number
  isTest: boolean
  createdAt: string
  /** QR Kaspi: ссылка из QR и срок сканирования (ISO); у счетов по номеру и других провайдеров null. */
  kaspiQr: string | null
  kaspiQrExpires: string | null
}

const ORDER_VIEW = `inv_id, status, provider, provider_ref, provider_status, amount_kzt, is_test, created_at::text AS created_at,
  kaspi_qr, to_char(kaspi_qr_expires AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS kaspi_qr_expires`
const toView = (r: Record<string, unknown>): OrderView => ({
  invId: Number(r.inv_id), status: String(r.status), provider: String(r.provider), providerRef: (r.provider_ref as string) ?? null,
  providerStatus: (r.provider_status as string) ?? null, amountKzt: Number(r.amount_kzt), isTest: Boolean(r.is_test), createdAt: String(r.created_at),
  kaspiQr: (r.kaspi_qr as string) ?? null, kaspiQrExpires: (r.kaspi_qr_expires as string) ?? null,
})

/// Новый QR выдаётся, пока заказу меньше суток (резерв промокода держится 25 ч).
export const QR_REFRESH_MAX_AGE_SECONDS = 24 * 3600

/// Возраст заказа по created_at (текст Postgres); не разобрался — считаем заказ свежим.
export function orderAgeSeconds(order: Pick<OrderView, 'createdAt'>, now = Date.now()): number {
  const created = Date.parse(order.createdAt)
  return Number.isFinite(created) ? Math.max(0, (now - created) / 1000) : 0
}

/// Привязать к заказу QR Kaspi (первый или новый взамен истёкшего). expectRef — какой provider_ref должен стоять
/// сейчас (null — ещё никакого). Замена — только из qr_expired: если заказ успели оплатить, отменить (резерв промокода
/// освобождён), обновить QR параллельно или прежний QR снова ожил, запись не делается.
export async function setKaspiQr(db: Db, invId: number, qr: { ref: string; link: string; expiresAt: Date }, expectRef: string | null): Promise<boolean> {
  const rows = await db.query(
    `UPDATE orders SET provider_ref = $2, provider_status = 'pending', kaspi_qr = $3, kaspi_qr_expires = $4
      WHERE inv_id = $1 AND provider = 'kaspipos' AND status = 'pending' AND provider_ref IS NOT DISTINCT FROM $5
        AND ($5::text IS NULL OR provider_status = 'qr_expired') RETURNING inv_id`,
    [invId, qr.ref, qr.link, qr.expiresAt.toISOString(), expectRef],
  )
  return rows.length > 0
}

/// Заказ для страницы ожидания оплаты — только по паре (номер, секретный токен).
export async function orderByToken(db: Db, invId: number, token: string): Promise<OrderView | null> {
  const rows = await db.query(`SELECT ${ORDER_VIEW} FROM orders WHERE inv_id = $1 AND public_token = $2::uuid`, [invId, token])
  return rows[0] ? toView(rows[0]) : null
}

const TERMINAL_FAIL = new Set(['cancelled', 'expired', 'error', 'lost'])

export interface PayPageState {
  state: 'pending' | 'paid' | 'failed' | 'refunded'
  providerStatus: string | null
  /// заказ не kaspipos (старый провайдер, отключён): сайт его больше не проверяет — только поддержка
  legacy: boolean
}

/// Состояние заказа для страницы ожидания оплаты /pay. Неоплаченный заказ не kaspipos никто больше не сверяет —
/// отдаём его завершённым (failed/expired, legacy), чтобы страница не ждала вечно, а отправила в поддержку.
/// У kaspipos cancelled/expired/error/lost показываются как failed, но страница ещё проверяет (оплата в последний момент).
export function payPageState(order: Pick<OrderView, 'status' | 'provider' | 'providerStatus'>): PayPageState {
  const legacy = order.provider !== 'kaspipos'
  if (order.status === 'paid') return { state: 'paid', providerStatus: order.providerStatus, legacy }
  if (order.status === 'refunded') return { state: 'refunded', providerStatus: order.providerStatus, legacy }
  if (legacy) return { state: 'failed', providerStatus: 'expired', legacy }
  const failed = order.providerStatus !== null && TERMINAL_FAIL.has(order.providerStatus)
  return { state: failed ? 'failed' : 'pending', providerStatus: order.providerStatus, legacy }
}

export async function orderByProviderRef(db: Db, provider: Provider, ref: string): Promise<OrderView | null> {
  const rows = await db.query(`SELECT ${ORDER_VIEW} FROM orders WHERE provider = $1 AND provider_ref = $2`, [provider, ref])
  return rows[0] ? toView(rows[0]) : null
}

export type PaidResult = 'paid' | 'paid_test' | 'already_paid' | 'unknown_order' | 'amount_mismatch' | 'refunded'

/// Обработка проверенного (по подписи) уведомления: один раз переводит заказ в paid и создаёт строки
/// выдачи. Повтор уведомления — already_paid без новых строк (блокировка строки + UNIQUE(inv_id, line_no)).
/// Тестовый заказ — paid_test: оплачен, но строк выдачи нет (если не allowTestDelivery).
/// Промокод заказа переходит reserved → used в той же транзакции. Если резерв к оплате уже был освобождён
/// (поздняя оплата после отмены/истечения счёта) — оплата проходит и использование засчитывается (покупатель
/// заплатил сумму со скидкой), но владельцу уходит тревога: лимит кода мог быть превышен, нужна ручная сверка.
export async function markPaid(db: Db, invId: number, outSum: string, raw: Record<string, unknown>,
  opts: { allowTestDelivery?: boolean; provider?: Provider; forceTest?: boolean; isTest?: boolean } = {}): Promise<PaidResult> {
  let latePromo = false
  let proxyLines = false
  let gameNick: string | null = null
  const result = await db.tx<PaidResult>(async (q) => {
    const rows = await q.query<{ nick: string; items: unknown; amount_kzt: string; status: string; is_test: boolean; provider: string; first_bonus_claws: number | null }>(
      'SELECT nick, items, amount_kzt, status, is_test, provider, first_bonus_claws FROM orders WHERE inv_id = $1 FOR UPDATE',
      [invId],
    )
    const order = rows[0]
    if (!order) return 'unknown_order'
    // уведомление одного платёжного сервиса не может оплатить заказ, выставленный через другой
    if (opts.provider && order.provider !== opts.provider) return 'unknown_order'
    if (!sameAmount(outSum, Number(order.amount_kzt))) return 'amount_mismatch'
    if (order.status === 'paid') return 'already_paid'
    if (order.status === 'refunded') return 'refunded'
    await q.query("UPDATE orders SET status = 'paid', paid_at = now(), result_raw = $2::jsonb WHERE inv_id = $1", [invId, JSON.stringify(raw)])
    latePromo = (await settlePromoUse(q, invId)) === 'late'
    // тестовый заказ или тестовая (песочная) оплата — без выдачи
    // isTest (если передан) — решение платёжного сервиса об этой оплате; иначе — флаг заказа
    const test = opts.isTest ?? (order.is_test || Boolean(opts.forceTest))
    const bonus = Number(order.first_bonus_claws ?? 0)
    // тестовая оплата бонус не получает и первой покупкой не считается
    if (bonus > 0 && test) await q.query('UPDATE orders SET first_bonus_claws = 0 WHERE inv_id = $1', [invId])
    if (test && !opts.allowTestDelivery) return 'paid_test'
    const lines = (typeof order.items === 'string' ? JSON.parse(order.items) : order.items) as CheckoutLine[]
    const cmds = deliveryCommands(lines)
    if (bonus > 0 && !test && await grantFirstBonus(q, invId, order.nick)) {
      let lineNo = cmds.length
      for (const template of firstBonusCommands(bonus)) cmds.push({ lineNo: ++lineNo, template, target: 'game' })
    }
    for (const cmd of cmds) {
      await q.query(
        'INSERT INTO deliveries (inv_id, line_no, nick, command, target) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (inv_id, line_no) DO NOTHING',
        [invId, cmd.lineNo, order.nick, cmd.template, cmd.target],
      )
      if (cmd.target === 'proxy') proxyLines = true
      else gameNick = order.nick
    }
    return 'paid'
  })
  // строки для прокси видны другим соединениям только после коммита — флаг опроса ставится после него
  // (иначе опрос мог бы не увидеть строку, решить «очередь пуста» и перестать ходить в базу)
  if (result === 'paid' && proxyLines) markProxyOpen()
  // то же для опроса WiseDelivery и списков фоновой сверки (openWork.ts): заказ ушёл из неоплаченных
  if (result === 'paid' && gameNick !== null) noteGameDelivery(gameNick)
  if (result === 'paid' || result === 'paid_test') markOpenWorkDirty()
  // тревога — после коммита: оплата уже записана, уведомление её не задерживает
  if (latePromo) {
    console.error(`[promo] заказ ${invId} оплачен после освобождения резерва промокода — лимит кода мог быть превышен, сверить вручную`)
    notifyAlert(`Заказ #${invId} оплачен после отмены/истечения счёта: промокод засчитан сверх резерва — проверить лимит кода вручную`)
  }
  return result
}

/// Бонус первой покупки (внутри транзакции markPaid, заказ уже помечен paid): выдаётся, только если у ника нет другого
/// оплаченного или возвращённого нетестового заказа. Рекомендательная блокировка по нику до конца транзакции:
/// две одновременные оплаты первых заказов одного ника проверяются по очереди, и вторая уже видит первую
/// оплаченной (READ COMMITTED — каждый запрос видит закоммиченное к его началу). Не первый — first_bonus_claws = 0.
async function grantFirstBonus(q: Db, invId: number, nick: string): Promise<boolean> {
  await q.query(`SELECT pg_advisory_xact_lock(hashtext('wise-first-bonus:' || lower($1)))`, [nick])
  if (await nickHasPaidOrder(q, nick, invId)) {
    await q.query('UPDATE orders SET first_bonus_claws = 0 WHERE inv_id = $1', [invId])
    return false
  }
  return true
}

/// Сведения о заказе для объявления WiseDelivery «<ник> поддержал сервер — <товары>» (MC-023, этап 2).
/// announce — только у последней строки game заказа и только если все ОСТАЛЬНЫЕ строки game заказа уже done или
/// выдаются этой же партией (плагин добавочно не объявляет, если строка заказа в партии не выдалась). Упавшая
/// (failed) или зависшая в чужом захвате строка объявление блокирует: givepack упал — ложного «поддержал» не будет.
/// gift — только признак подарка: ник дарителя не подтверждён и в публичный чат не идёт (он есть лишь в личном
/// tellraw получателю).
export interface DeliveryOrderInfo {
  invId: number
  announce: boolean
  products: Array<{ slug: string; name: string; qty: number }>
  gift: boolean
}

export interface PendingDelivery {
  id: string
  nick: string
  command: string
  /// у строк из claimPending есть всегда; в старых тестах и моках может не быть
  order?: DeliveryOrderInfo
}

/// Отдать плагину партию выдачи для игроков В СЕТИ (online — их ники от плагина): сначала вернуть в очередь
/// зависшие claimed, затем захватить до limit строк этих игроков по порядку заказа и строк (SKIP LOCKED —
/// два одновременных опроса не получат одну строку). Строки игроков не в сети не трогаются вовсе:
/// опечатка в нике не забивает очередь, пустой онлайн не ходит в базу (см. pending.get.ts).
export async function claimPending(db: Db, limit: number, online: readonly string[]): Promise<PendingDelivery[]> {
  const nicks = [...new Set(online.map((n) => n.toLowerCase()))]
  if (!nicks.length) return []
  const rows = await db.tx(async (q) => {
    await q.query(
      `UPDATE deliveries SET status = 'pending', claimed_at = NULL
        WHERE target = 'game' AND status = 'claimed' AND claimed_at < now() - make_interval(secs => $1)`,
      [CLAIM_TIMEOUT_SECONDS],
    )
    // заодно — сведения о заказе для объявления в чат (тем же запросом: лишнего обращения к базе нет)
    return q.query<{ id: string; nick: string; command: string; inv_id: number; announce: boolean; items: unknown; gift: boolean }>(
      `WITH picked AS (
         SELECT id FROM deliveries
          WHERE status = 'pending' AND target = 'game' AND lower(nick) = ANY($2::text[])
          ORDER BY inv_id, line_no LIMIT $1 FOR UPDATE SKIP LOCKED
       ), claimed AS (
         UPDATE deliveries d SET status = 'claimed', claimed_at = now(), attempts = d.attempts + 1
           FROM picked WHERE d.id = picked.id
         RETURNING d.id, d.nick, d.command, d.inv_id, d.line_no
       )
       SELECT c.id::text AS id, c.nick, c.command, c.inv_id, o.items, o.gift_from IS NOT NULL AS gift,
              -- подзапросы видят строки до UPDATE этого же запроса: захваченные сейчас ещё pending — их исключаем по id
              c.line_no = (SELECT max(d2.line_no) FROM deliveries d2 WHERE d2.inv_id = c.inv_id AND d2.target = 'game')
              AND NOT EXISTS (SELECT 1 FROM deliveries d3 WHERE d3.inv_id = c.inv_id AND d3.target = 'game'
                                AND d3.status <> 'done' AND d3.id NOT IN (SELECT id FROM claimed)) AS announce
         FROM claimed c JOIN orders o ON o.inv_id = c.inv_id
        ORDER BY c.inv_id, c.line_no`,
      [Math.max(1, Math.min(limit, 50)), nicks],
    )
  })
  return rows.map((r) => ({ id: r.id, nick: r.nick, command: r.command, order: orderInfo(r) }))
}

function orderInfo(r: { inv_id: number; announce: boolean; items: unknown; gift: boolean }): DeliveryOrderInfo {
  let products: DeliveryOrderInfo['products'] = []
  try {
    const items = (typeof r.items === 'string' ? JSON.parse(r.items) : r.items) as Array<Partial<CheckoutLine>>
    if (Array.isArray(items)) {
      products = items.filter((l) => typeof l?.slug === 'string' && typeof l.name === 'string')
        .map((l) => ({ slug: l.slug!, name: l.name!, qty: Number.isInteger(l.qty) && l.qty! > 0 ? l.qty! : 1 }))
    }
  } catch {
    // испорченный снимок товаров не должен мешать выдаче — объявления просто не будет
  }
  return { invId: Number(r.inv_id), announce: Boolean(r.announce), products, gift: Boolean(r.gift) }
}

export interface ConfirmedRow {
  invId: number
  nick: string
  /// статус строки до этого подтверждения и после него
  prevStatus: string
  status: string
}

/// Подтверждение плагина. Повторное подтверждение того же исхода безопасно; уже done не меняется;
/// у уже failed строки повторная неудача сохраняет первую причину (refunded, stuck).
/// Строка чужого адресата (target) не трогается — для этого плагина её нет. null — строки нет (неверный id).
/// FOR UPDATE: два одновременных подтверждения одной строки идут по очереди — второе видит статус после первого.
async function confirmRow(db: Db, id: string, success: boolean, error: string | null, target: DeliveryTarget): Promise<ConfirmedRow | null> {
  const row = await db.tx<ConfirmedRow | null>(async (q) => {
    const prev = await q.query<{ status: string; error: string | null }>(
      'SELECT status, error FROM deliveries WHERE id = $1::uuid AND target = $2 FOR UPDATE', [id, target])
    if (!prev[0]) return null
    // строку отменили возвратом, пока плагин её выдавал: товар в игре уже есть — фиксируем это, а не прячем
    const afterRefund = prev[0].status === 'failed' && prev[0].error === 'refunded'
    const rows = await q.query<{ inv_id: number; nick: string; status: string }>(
      `UPDATE deliveries d SET status = CASE WHEN d.status = 'done' THEN 'done' WHEN $2 THEN 'done' ELSE 'failed' END,
              confirmed_at = COALESCE(d.confirmed_at, now()),
              error = CASE WHEN $2 AND $4 THEN 'delivered after refund' WHEN $2 THEN d.error
                           WHEN d.status = 'failed' THEN d.error ELSE $3 END
        WHERE d.id = $1::uuid RETURNING d.inv_id, d.nick, d.status`,
      [id, success, error?.slice(0, 500) ?? null, afterRefund],
    )
    const r = rows[0]!
    if (success && afterRefund) console.error(`[delivery] заказ ${r.inv_id}: строка выдана ПОСЛЕ возврата денег — снять вручную`)
    return { invId: Number(r.inv_id), nick: r.nick, prevStatus: prev[0].status, status: r.status }
  })
  // строка закрыта — списки сверки перечитать (база сейчас не спит, лишнего пробуждения нет)
  if (row) markOpenWorkDirty()
  return row
}

/// Ники (в нижнем регистре) с открытыми строками выдачи game — для опроса WiseDelivery без базы (openWork.ts).
export async function openGameNicks(db: Db): Promise<string[]> {
  const rows = await db.query<{ nick: string }>(
    `SELECT DISTINCT lower(nick) AS nick FROM deliveries WHERE target = 'game' AND status IN ('pending', 'claimed')`)
  return rows.map((r) => r.nick)
}

/// Подтверждение WiseDelivery (только строки game). false — строки нет (неверный id).
export async function confirmDelivery(db: Db, id: string, success: boolean, error: string | null): Promise<boolean> {
  return (await confirmRow(db, id, success, error, 'game')) !== null
}

/// Ошибка прокси «активного бана нет»: разбан не нужен, деньги вернуть (решение владельца).
export const UNBAN_NOT_BANNED = 'not banned'
/// Строку разбана выдавали UNBAN_MAX_ATTEMPTS раз, а подтверждения так и нет — дальше не выдаём (иначе вечный круг
/// claim → таймаут → claim будил бы Neon каждые 15 с), владелец проверяет вручную.
export const UNBAN_STUCK = 'stuck'
export const UNBAN_MAX_ATTEMPTS = 20

/// Текст тревоги о невыданном разбане. Ник проверен NICK_RE при оформлении — в тексте он безопасен.
export function unbanFailedAlert(invId: number, nick: string, error: string | null): string {
  if (error === UNBAN_STUCK) return `Разбан завис, заказ №${invId} (ник ${nick}) — проверить вручную`
  if (error === UNBAN_NOT_BANNED) return `Разбан не выдан — вернуть деньги, заказ №${invId} (ник ${nick}): активного бана нет`
  return `Разбан не выдан, заказ №${invId} (ник ${nick}): ${error ?? 'без причины'} — проверить вручную`
}

/// Подтверждение CATDeviceProxy (только строки proxy). Неудача — тревога владельцу ОДИН раз: только при переходе
/// строки в failed (повтор того же confirm строку не меняет и тревогу не дублирует). Строку, уже отменённую
/// возвратом (failed/refunded), тревога не касается — деньги уже вернули. false — строки нет.
export async function confirmProxyDelivery(db: Db, id: string, success: boolean, error: string | null): Promise<boolean> {
  const r = await confirmRow(db, id, success, error, 'proxy')
  if (!r) return false
  if (!success && r.status === 'failed' && r.prevStatus !== 'failed') {
    console.error(`[unban] заказ ${r.invId} (${r.nick}): разбан не выдан — ${error ?? 'без причины'}`)
    notifyAlert(unbanFailedAlert(r.invId, r.nick, error))
  }
  return true
}

export interface PendingUnban {
  id: string
  nick: string
}

/// Партия разбанов для CATDeviceProxy: как claimPending (возврат зависших claimed, SKIP LOCKED), но только
/// строки proxy и без фильтра «в сети» — забаненный в сети быть не может. open — остались ли открытые строки
/// proxy (выданные сейчас, ждущие подтверждения claimed или занятые чужим опросом pending): нет — опрос может
/// перестать ходить в базу (unbanQueue.ts). Строки, выданные UNBAN_MAX_ATTEMPTS раз без подтверждения, закрываются
/// failed/stuck — с одной тревогой (переход pending → failed бывает у строки один раз).
export async function claimProxyPending(db: Db, limit: number): Promise<{ rows: PendingUnban[]; open: boolean }> {
  let stuck: Array<{ inv_id: number; nick: string }> = []
  const result = await db.tx(async (q) => {
    await q.query(
      `UPDATE deliveries SET status = 'pending', claimed_at = NULL
        WHERE target = 'proxy' AND status = 'claimed' AND claimed_at < now() - make_interval(secs => $1)`,
      [CLAIM_TIMEOUT_SECONDS],
    )
    stuck = await q.query<{ inv_id: number; nick: string }>(
      `UPDATE deliveries SET status = 'failed', error = $2, confirmed_at = now()
        WHERE target = 'proxy' AND status = 'pending' AND attempts >= $1 RETURNING inv_id, nick`,
      [UNBAN_MAX_ATTEMPTS, UNBAN_STUCK],
    )
    const rows = await q.query<PendingUnban>(
      `WITH picked AS (
         SELECT id FROM deliveries
          WHERE target = 'proxy' AND status = 'pending'
          ORDER BY inv_id, line_no LIMIT $1 FOR UPDATE SKIP LOCKED
       ), claimed AS (
         UPDATE deliveries d SET status = 'claimed', claimed_at = now(), attempts = d.attempts + 1
           FROM picked WHERE d.id = picked.id
         RETURNING d.id, d.nick, d.inv_id, d.line_no
       )
       SELECT id::text AS id, nick FROM claimed ORDER BY inv_id, line_no`,
      [Math.max(1, Math.min(limit, 50))],
    )
    if (rows.length) return { rows, open: true }
    return { rows, open: await hasOpenProxyRows(q) }
  })
  // тревоги — после коммита
  for (const s of stuck) {
    console.error(`[unban] заказ ${s.inv_id} (${s.nick}): разбан выдан ${UNBAN_MAX_ATTEMPTS} раз без подтверждения — stuck`)
    notifyAlert(unbanFailedAlert(Number(s.inv_id), s.nick, UNBAN_STUCK))
  }
  return result
}

/// Есть ли открытые (pending/claimed) строки разбана — для опроса и 5-минутной страховки флага (kaspipos-sync).
export async function hasOpenProxyRows(db: Db): Promise<boolean> {
  const rows = await db.query(`SELECT 1 FROM deliveries WHERE target = 'proxy' AND status IN ('pending', 'claimed') LIMIT 1`)
  return rows.length > 0
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const NICK_LIST_RE = /^[A-Za-z0-9_]{3,16}$/
