// Перенос Франкфурт → Огайо на двух PGlite со схемой сайта (ensureSchema): dry-run ничего не пишет, конфликты
// номеров/счетов/промокодов останавливают перенос, --apply переносит заказы, выдачи и промокоды одной транзакцией.
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it } from 'vitest'
import { ensureSchema } from '../server/utils/orders'
import { applyMigration, checkDecisions, formatPlan, parseIds, planMigration, readSource } from './migrate-frankfurt.mjs'

function pgliteDb(pg) {
  const wrap = (run) => ({
    query: async (text, params) => (await run(text, params)).rows,
    tx: (fn) => pg.transaction((t) => fn(wrap((x, p) => t.query(x, p)))),
  })
  return wrap((x, p) => pg.query(x, p))
}

let src
let dst
const count = async (db, table) => Number((await db.query(`SELECT count(*)::int AS n FROM ${table}`))[0].n)

/// Франкфурт: нумерация с 1000, оплаченный и выданный заказ с промокодом, оплаченный НЕвыданный, висящий счёт.
async function seedSource(db) {
  await db.query('ALTER TABLE orders ALTER COLUMN inv_id RESTART WITH 1000')
  await db.query(`INSERT INTO promo_codes (code, kind, value, scope, max_uses) VALUES ('HALLOWEEN5', 'percent', 40, 'all', 5)`)
  const items = (slug, qty = 1) => JSON.stringify(JSON.stringify([{ slug, qty, name: slug, price: 1599, deliver: ['tellraw {nick} {}'] }]))
  await db.query(`INSERT INTO orders (nick, items, amount_kzt, status, provider, provider_ref, provider_status, paid_at, promo_id, promo_code, subtotal_kzt, discount_kzt)
    VALUES ('LowVector', $1::jsonb, 2279, 'paid', 'kaspipos', '111', 'paid', now(), 1, 'HALLOWEEN5', 3799, 1520)`, [items('role-premium')])
  await db.query(`INSERT INTO deliveries (inv_id, line_no, nick, command, status) VALUES (1000, 1, 'LowVector', 'tellraw {nick} {}', 'done')`)
  await db.query(`INSERT INTO promo_uses (promo_id, inv_id, state, hold_until) VALUES (1, 1000, 'used', now())`)
  await db.query(`INSERT INTO orders (nick, items, amount_kzt, status, provider, provider_ref, provider_status, paid_at)
    VALUES ('Waiter', $1::jsonb, 1250, 'paid', 'kaspipos', '112', 'paid', now())`, [items('claws-250')])
  await db.query(`INSERT INTO deliveries (inv_id, line_no, nick, command, status, attempts) VALUES (1001, 1, 'Waiter', 'claws deliver {nick} 250 wise-{delivery}', 'pending', 3)`)
  await db.query(`INSERT INTO orders (nick, items, amount_kzt, status, provider, provider_ref, provider_status)
    VALUES ('Hanging', $1::jsonb, 500, 'pending', 'kaspipos', '113', 'pending')`, [items('claws-100')])
}

/// Огайо: старые заказы #1–2 и новые с #2000.
async function seedTarget(db) {
  const items = JSON.stringify([{ slug: 'role-cat', qty: 1, name: 'Роль CAT', price: 1599, deliver: ['x'] }])
  await db.query(`INSERT INTO orders (nick, items, amount_kzt, status, provider, provider_ref) VALUES ('Old', $1::jsonb, 1599, 'paid', 'kaspipos', '50'), ('Old2', $1::jsonb, 1599, 'paid', 'kaspipos', '51')`, [items])
  await db.query('ALTER TABLE orders ALTER COLUMN inv_id RESTART WITH 2000')
  await db.query(`INSERT INTO orders (nick, items, amount_kzt, provider) VALUES ('New', $1::jsonb, 1599, 'kaspipos')`, [items])
}

beforeEach(async () => {
  src = pgliteDb(new PGlite())
  dst = pgliteDb(new PGlite())
  await ensureSchema(src)
  await ensureSchema(dst)
  await seedSource(src)
  await seedTarget(dst)
})

describe('перенос Франкфурт → Огайо', () => {
  it('dry-run: план без конфликтов, отчёт для владельца, назначение не меняется', async () => {
    const before = await count(dst, 'orders')
    const source = await readSource(src, 1000)
    const plan = await planMigration(source, dst)
    expect(plan.conflicts).toEqual([])
    expect(plan.review.orders).toBe(3)
    expect(plan.review.paid).toBe(2)
    expect(plan.review.paidKzt).toBe(2279 + 1250)
    expect(plan.review.paidUndelivered.map((o) => o.invId)).toEqual([1001])
    expect(plan.review.unpaid.map((o) => o.invId)).toEqual([1002])
    expect(plan.promoInsert.map((p) => p.code)).toEqual(['HALLOWEEN5'])
    expect(await count(dst, 'orders')).toBe(before)
  })

  it('--apply переносит заказы с номерами, выдачи, промокод (новый id) и использование; повтор — конфликт', async () => {
    const source = await readSource(src, 1000)
    const done = await applyMigration(dst, source, { deliver: [1001] })
    expect(done).toMatchObject({ orders: 3, deliveries: 2, promoCodes: 1, promoUses: 1 })
    const orders = await dst.query('SELECT inv_id, nick, status, promo_id, promo_code, amount_kzt::text AS amt, items FROM orders WHERE inv_id >= 1000 AND inv_id < 2000 ORDER BY inv_id')
    expect(orders.map((o) => [o.inv_id, o.nick, o.status, o.amt])).toEqual([[1000, 'LowVector', 'paid', '2279.00'], [1001, 'Waiter', 'paid', '1250.00'], [1002, 'Hanging', 'pending', '500.00']])
    // items сохраняется как было (в том числе JSON-строкой внутри jsonb)
    expect(typeof orders[0].items).toBe('string')
    const [promo] = await dst.query("SELECT id FROM promo_codes WHERE code = 'HALLOWEEN5'")
    expect(orders[0].promo_id).toBe(promo.id)
    const [use] = await dst.query('SELECT promo_id, state FROM promo_uses WHERE inv_id = 1000')
    expect(use).toEqual({ promo_id: promo.id, state: 'used' })
    const lines = await dst.query('SELECT inv_id, status, attempts FROM deliveries WHERE inv_id >= 1000 AND inv_id < 2000 ORDER BY inv_id')
    expect(lines).toEqual([{ inv_id: 1000, status: 'done', attempts: 0 }, { inv_id: 1001, status: 'pending', attempts: 3 }])
    // счётчик назначения не сдвинулся: следующий заказ — #2001
    const [next] = await dst.query(`INSERT INTO orders (nick, items, amount_kzt) VALUES ('After', '[]'::jsonb, 1) RETURNING inv_id`)
    expect(next.inv_id).toBe(2001)

    const again = await planMigration(await readSource(src, 1000), dst)
    expect(again.conflicts.some((c) => c.includes('номера заказов уже заняты'))).toBe(true)
    await expect(applyMigration(dst, await readSource(src, 1000), { deliver: [1001] })).rejects.toThrow(/конфликты/)
  })

  it('без решения по оплаченному невыданному заказу --apply отклоняется со списком, назначение не меняется', async () => {
    const before = await count(dst, 'orders')
    const source = await readSource(src, 1000)
    await expect(applyMigration(dst, source)).rejects.toThrow(/нет решения по оплаченным невыданным заказам.*#1001 Waiter/)
    expect(await count(dst, 'orders')).toBe(before)
    expect(await count(dst, 'promo_codes')).toBe(0)
    // dry-run показывает, что решения нет, и как его дать
    const plan = await planMigration(source, dst)
    expect(formatPlan(plan)).toMatch(/#1001 Waiter: .*→ НЕТ РЕШЕНИЯ/)
    expect(formatPlan(plan, {}, { refund: [1001] })).toMatch(/#1001 Waiter: .*→ ВЕРНУТЬ \(--refund\)/)
  })

  it('--refund: заказ refunded, невыданные строки failed/refunded — в той же транзакции; выдавать нечего', async () => {
    const done = await applyMigration(dst, await readSource(src, 1000), { refund: [1001] })
    expect(done).toMatchObject({ refunded: 1, cancelledLines: 1 })
    const [o] = await dst.query('SELECT status FROM orders WHERE inv_id = 1001')
    expect(o.status).toBe('refunded')
    const lines = await dst.query('SELECT status, error, claimed_at FROM deliveries WHERE inv_id = 1001')
    expect(lines).toEqual([{ status: 'failed', error: 'refunded', claimed_at: null }])
    // остальное — как было
    expect((await dst.query('SELECT status FROM orders WHERE inv_id = 1000'))[0].status).toBe('paid')
    expect((await dst.query('SELECT status FROM deliveries WHERE inv_id = 1000'))[0].status).toBe('done')
    expect(await dst.query("SELECT 1 FROM deliveries WHERE status IN ('pending', 'claimed') AND inv_id < 2000")).toEqual([])
  })

  it('неверные решения: номер в обоих списках, номер не из оплаченных, мусор в параметре', async () => {
    const rev = (await planMigration(await readSource(src, 1000), dst)).review
    expect(checkDecisions(rev, { refund: [1001], deliver: [1001] }).problems.join('\n')).toMatch(/одновременно/)
    expect(checkDecisions(rev, { deliver: [1001], refund: [1002, 5555] }).problems.join('\n')).toMatch(/не из оплаченных заказов переноса: 1002, 5555/)
    expect(checkDecisions(rev, { deliver: [1001] }).problems).toEqual([])
    await expect(applyMigration(dst, await readSource(src, 1000), { refund: [1001], deliver: [1001] })).rejects.toThrow(/одновременно/)
    expect(parseIds('1001, 1005,1001', '--refund')).toEqual([1001, 1005])
    expect(parseIds(undefined, '--refund')).toEqual([])
    expect(() => parseIds('1001,abc', '--refund')).toThrow(/--refund/)
    expect(() => parseIds('', '--deliver')).toThrow()
  })

  it('конфликт номера с будущими заказами назначения и занятый счёт Kaspi — перенос отменяется целиком', async () => {
    await dst.query('ALTER TABLE orders ALTER COLUMN inv_id RESTART WITH 1001')
    await dst.query(`INSERT INTO orders (nick, items, amount_kzt, provider, provider_ref) VALUES ('Clash', '[]'::jsonb, 1, 'kaspipos', '112')`)
    const before = await count(dst, 'orders')
    const plan = await planMigration(await readSource(src, 1000), dst)
    expect(plan.conflicts.join('\n')).toMatch(/номера заказов уже заняты в назначении: 1001/)
    expect(plan.conflicts.join('\n')).toMatch(/не меньше следующего номера/)
    expect(plan.conflicts.join('\n')).toMatch(/счёт kaspipos 112/)
    await expect(applyMigration(dst, await readSource(src, 1000), { deliver: [1001] })).rejects.toThrow(/конфликты/)
    expect(await count(dst, 'orders')).toBe(before)
    expect(await count(dst, 'promo_codes')).toBe(0)
  })

  it('промокод: тот же код с теми же условиями переиспользуется, с другими — конфликт', async () => {
    await dst.query(`INSERT INTO promo_codes (code, kind, value, scope, max_uses) VALUES ('HALLOWEEN5', 'percent', 40, 'all', 5)`)
    const same = await planMigration(await readSource(src, 1000), dst)
    expect(same.conflicts).toEqual([])
    expect(Object.keys(same.promoMap)).toEqual(['1'])
    await dst.query(`UPDATE promo_codes SET value = 10 WHERE code = 'HALLOWEEN5'`)
    const other = await planMigration(await readSource(src, 1000), dst)
    expect(other.conflicts.join('\n')).toMatch(/HALLOWEEN5 уже есть в назначении с другими условиями \(value\)/)
  })

  it('колонка с данными, которой нет в назначении, — конфликт (данные не теряются молча)', async () => {
    await src.query('ALTER TABLE orders ADD COLUMN extra_note TEXT')
    await src.query(`UPDATE orders SET extra_note = 'x' WHERE inv_id = 1000`)
    const plan = await planMigration(await readSource(src, 1000), dst)
    expect(plan.conflicts.join('\n')).toMatch(/orders\.extra_note нет в назначении/)
  })
})
