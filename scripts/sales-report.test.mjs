// Отчёт по продажам на PGlite: только оплаченные нетестовые без возвратов, период по Алматы включительно,
// по товарам и по источнику, доля невыданных.
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it } from 'vitest'
import { ensureSchema } from '../server/utils/orders'
import { buildReport, formatReport, period } from './sales-report.mjs'

let db
const line = (slug, name, price, qty = 1) => ({ slug, name, price, qty, deliver: [] })

async function order({ amount, items, status = 'paid', isTest = false, paidAt, source = null, ps = 'paid', delivered = true }) {
  const [o] = await db.query(
    `INSERT INTO orders (nick, items, amount_kzt, status, is_test, paid_at, source, provider, provider_status)
     VALUES ('N', $1::jsonb, $2, $3, $4, $5::timestamptz, $6, 'kaspipos', $7) RETURNING inv_id`,
    [JSON.stringify(items), amount, status, isTest, paidAt, source, ps])
  await db.query(`INSERT INTO deliveries (inv_id, line_no, nick, command, status) VALUES ($1, 1, 'N', 'x', $2)`, [o.inv_id, delivered ? 'done' : 'pending'])
  return o.inv_id
}

beforeEach(async () => {
  const pg = new PGlite()
  db = { query: async (t, p) => (await pg.query(t, p)).rows }
  await ensureSchema(db)
})

describe('отчёт по продажам', () => {
  it('период по Алматы включительно; без дат — 7 последних дней', () => {
    expect(period('2026-12-01', '2026-12-07')).toMatchObject({ fromTs: '2026-12-01T00:00:00+05:00', toTs: '2026-12-08T00:00:00+05:00' })
    expect(period(undefined, undefined, new Date('2026-12-07T20:00:00Z'))).toMatchObject({ from: '2026-12-02', to: '2026-12-08' })
    expect(() => period('2026-12-09', '2026-12-01')).toThrow()
    expect(() => period('1.12.2026', undefined)).toThrow()
  })

  it('считает только оплаченные нетестовые без возвратов, по товарам и источникам', async () => {
    const inside = '2026-12-03T10:00:00+05:00'
    await order({ amount: 1599, items: [line('role-cat', 'Роль CAT', 1599)], paidAt: inside, source: 'mc' })
    await order({ amount: 2500, items: [line('claws-250', '250 Когтей', 1250, 2)], paidAt: inside, source: 'ds', delivered: false })
    await order({ amount: 1279, items: [line('role-cat', 'Роль CAT', 1599)], paidAt: inside }) // с промокодом
    await order({ amount: 500, items: [line('claws-100', '100 Когтей', 500)], paidAt: inside, isTest: true })
    await order({ amount: 500, items: [line('claws-100', '100 Когтей', 500)], paidAt: inside, status: 'refunded' })
    await order({ amount: 500, items: [line('claws-100', '100 Когтей', 500)], paidAt: inside, ps: 'partially_refunded' })
    await order({ amount: 500, items: [line('claws-100', '100 Когтей', 500)], paidAt: '2026-12-07T23:30:00+05:00' }) // после периода
    await order({ amount: 500, items: [line('claws-100', '100 Когтей', 500)], paidAt: '2026-11-30T19:30:00Z' }) // 01.12 00:30 по Алматы — в периоде
    await order({ amount: 900, status: 'pending', items: [line('claws-100', '100 Когтей', 500)], paidAt: null })

    const r = await buildReport(db, period('2026-12-01', '2026-12-06'))
    expect(r.orders).toBe(4)
    expect(r.revenueKzt).toBe(1599 + 2500 + 1279 + 500)
    expect(r.avgKzt).toBe(Math.round((1599 + 2500 + 1279 + 500) / 4))
    expect(r.excluded).toEqual({ refunded: 1, partiallyRefunded: 1 })
    expect(r.products).toEqual([
      { slug: 'role-cat', name: 'Роль CAT', units: 2, orders: 2, grossKzt: 3198 },
      { slug: 'claws-250', name: '250 Когтей', units: 2, orders: 1, grossKzt: 2500 },
      { slug: 'claws-100', name: '100 Когтей', units: 1, orders: 1, grossKzt: 500 },
    ])
    expect(r.sources).toEqual([
      { source: 'ds', orders: 1, revenueKzt: 2500 },
      { source: '—', orders: 2, revenueKzt: 1779 },
      { source: 'mc', orders: 1, revenueKzt: 1599 },
    ])
    expect(r.undelivered).toMatchObject({ orders: 1, share: 0.25 })
    expect(formatReport(r)).toContain('Заказов: 4')
  })

  it('старая база без колонки source — отчёт строится, источник у всех «—»', async () => {
    await db.query('ALTER TABLE orders DROP COLUMN source')
    await db.query(`INSERT INTO orders (nick, items, amount_kzt, status, paid_at) VALUES ('N', '[]'::jsonb, 100, 'paid', '2026-12-02T12:00:00+05:00')`)
    const r = await buildReport(db, period('2026-12-01', '2026-12-02'))
    expect(r.sources).toEqual([{ source: '—', orders: 1, revenueKzt: 100 }])
  })
})
