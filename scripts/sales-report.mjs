#!/usr/bin/env node
/// Отчёт по продажам за период (MC-023, этап 3) — только чтение (транзакция READ ONLY).
/// Оплаченные заказы без тестовых и без возвратов (status = 'paid', не is_test; частичные возвраты Kaspi —
/// provider_status 'partially_refunded' — тоже исключены и показаны отдельной строкой). Даты — по Алматы (UTC+5),
/// включительно, по времени оплаты paid_at.
///
///   DATABASE_URL=<строка Neon> node scripts/sales-report.mjs [--from 2026-12-01] [--to 2026-12-07]
///
/// Без дат — последние 7 дней, включая сегодня. Запуск будит базу один раз (разовый ручной отчёт, не по таймеру).
/// Выручка по товарам — по ценам каталога из снимка заказа (до скидки промокода), итоговая выручка — оплаченная сумма.

import { pathToFileURL } from 'node:url'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SOURCES = ['mc', 'ds', 'site']

function itemsOf(raw) {
  let v = raw
  if (typeof v === 'string') {
    try { v = JSON.parse(v) } catch { return [] }
  }
  return Array.isArray(v) ? v : []
}

/// Период: даты Алматы включительно → [from 00:00+05, to+1 00:00+05).
export function period(from, to, today = new Date()) {
  const almatyToday = new Date(today.getTime() + 5 * 3600_000).toISOString().slice(0, 10)
  const end = to ?? almatyToday
  const start = from ?? new Date(Date.parse(`${end}T00:00:00Z`) - 6 * 86400_000).toISOString().slice(0, 10)
  if (!DATE_RE.test(start) || !DATE_RE.test(end) || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) throw new Error('даты — в формате ГГГГ-ММ-ДД')
  if (start > end) throw new Error('--from позже --to')
  const next = new Date(Date.parse(`${end}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10)
  return { from: start, to: end, fromTs: `${start}T00:00:00+05:00`, toTs: `${next}T00:00:00+05:00` }
}

export async function buildReport(db, p) {
  // колонки source может ещё не быть (сайт до MC-023) — тогда источник «—» у всех
  const hasSource = (await db.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'orders' AND column_name = 'source'`)).length > 0
  const rows = await db.query(
    `SELECT o.inv_id, o.amount_kzt::text AS amount, o.items, o.provider_status, ${hasSource ? 'o.source' : 'NULL::text AS source'},
            (SELECT count(*)::int FROM deliveries d WHERE d.inv_id = o.inv_id) AS lines,
            (SELECT count(*)::int FROM deliveries d WHERE d.inv_id = o.inv_id AND d.status <> 'done') AS open_lines
       FROM orders o
      WHERE o.status = 'paid' AND NOT o.is_test AND o.paid_at >= $1::timestamptz AND o.paid_at < $2::timestamptz
      ORDER BY o.inv_id`,
    [p.fromTs, p.toTs])
  const partial = rows.filter((r) => r.provider_status === 'partially_refunded')
  const paid = rows.filter((r) => r.provider_status !== 'partially_refunded')
  const refunded = await db.query(
    `SELECT count(*)::int AS n FROM orders WHERE status = 'refunded' AND NOT is_test AND paid_at >= $1::timestamptz AND paid_at < $2::timestamptz`,
    [p.fromTs, p.toTs])

  const revenue = paid.reduce((s, r) => s + Number(r.amount), 0)
  const products = new Map()
  const sources = new Map()
  for (const r of paid) {
    for (const l of itemsOf(r.items)) {
      const key = l.slug ?? '?'
      const cur = products.get(key) ?? { slug: key, name: l.name ?? key, units: 0, orders: 0, grossKzt: 0 }
      cur.units += Number(l.qty) || 0
      cur.orders += 1
      cur.grossKzt += (Number(l.price) || 0) * (Number(l.qty) || 0)
      products.set(key, cur)
    }
    const src = SOURCES.includes(r.source) ? r.source : '—'
    const s = sources.get(src) ?? { source: src, orders: 0, revenueKzt: 0 }
    s.orders += 1
    s.revenueKzt += Number(r.amount)
    sources.set(src, s)
  }
  const undelivered = paid.filter((r) => r.open_lines > 0 || r.lines === 0)
  return {
    from: p.from,
    to: p.to,
    orders: paid.length,
    revenueKzt: revenue,
    avgKzt: paid.length ? Math.round(revenue / paid.length) : 0,
    products: [...products.values()].sort((a, b) => b.grossKzt - a.grossKzt),
    sources: [...sources.values()].sort((a, b) => b.revenueKzt - a.revenueKzt),
    undelivered: { orders: undelivered.length, share: paid.length ? undelivered.length / paid.length : 0, ids: undelivered.map((r) => r.inv_id) },
    excluded: { refunded: refunded[0].n, partiallyRefunded: partial.length },
  }
}

const kzt = (n) => `${new Intl.NumberFormat('ru-RU').format(n).replace(/ /g, ' ')} ₸`

export function formatReport(r) {
  const out = []
  out.push(`Продажи ${r.from} — ${r.to} (Алматы, по времени оплаты; без тестовых и возвратов)`)
  out.push(`Заказов: ${r.orders} · выручка: ${kzt(r.revenueKzt)} · средний чек: ${kzt(r.avgKzt)}`)
  out.push(`Исключено: возвратов ${r.excluded.refunded}, частичных возвратов ${r.excluded.partiallyRefunded}`)
  out.push(`Невыданные: ${r.undelivered.orders} (${(r.undelivered.share * 100).toFixed(0)}%)${r.undelivered.ids.length ? ` — #${r.undelivered.ids.join(', #')}` : ''}`)
  out.push('')
  out.push('По товарам (шт. · заказов · по цене каталога):')
  for (const p of r.products) out.push(`  ${p.name} [${p.slug}]: ${p.units} шт. · ${p.orders} · ${kzt(p.grossKzt)}`)
  if (!r.products.length) out.push('  —')
  out.push('По источнику (mc — игра, ds — Discord, site — сайт, — — без метки):')
  for (const s of r.sources) out.push(`  ${s.source}: ${s.orders} заказ(ов) · ${kzt(s.revenueKzt)}`)
  if (!r.sources.length) out.push('  —')
  return out.join('\n')
}

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) {
    console.error('Нужен DATABASE_URL (строка подключения к базе магазина).')
    process.exit(2)
  }
  const p = period(arg('--from'), arg('--to'))
  const { default: postgres } = await import('postgres')
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 30, idle_timeout: 5 })
  try {
    const db = (s) => ({ query: async (text, params = []) => s.unsafe(text, params) })
    const report = await sql.begin('read only', (t) => buildReport(db(t), p))
    console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : formatReport(report))
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`Ошибка: ${e?.code ? `${e.code} ` : ''}${e?.message ?? e}`)
    process.exit(1)
  })
}
