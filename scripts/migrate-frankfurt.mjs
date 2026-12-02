#!/usr/bin/env node
/// Перенос заказов #1000+ (с их строками выдачи и использованиями промокодов) и промокодов из базы Франкфурта
/// (Neon wise-store, прод 28.10–21.11.2026) в прод-базу Огайо (Neon Wise). Инцидент 2026-11-19, MC-023 этап 0.
///
/// ПО УМОЛЧАНИЮ — DRY-RUN: обе базы только читаются (транзакции READ ONLY), печатается план, конфликты и то,
/// что требует решения владельца (оплачено, но не выдано; висящие неоплаченные счета). Запись — только с --apply,
/// одной транзакцией в базе назначения; при любом конфликте (найден заново внутри транзакции) — откат целиком.
/// Источник не меняется никогда.
///
///   SOURCE_DATABASE_URL=<Франкфурт> TARGET_DATABASE_URL=<Огайо> node scripts/migrate-frankfurt.mjs [--min-inv 1000]
///       [--apply] [--refund 1001,1005] [--deliver 1003]
///
/// Решение владельца по оплаченным, но НЕ выданным заказам обязательно: --apply без него отклоняется со списком.
///   --deliver <номера> — строки переносятся как есть (pending/claimed); сайт выдаст их, когда игрок зайдёт.
///   --refund <номера>  — деньги вернули: в назначении заказ пишется status='refunded', его строки pending/claimed —
///                        failed с error='refunded' (так же, как делает refundOrder сайта), в той же транзакции.
///                        Уже выданные (done) строки не трогаются. Использование промокода остаётся used (как в WEB-005).
/// Номер не может быть в обоих списках; номера, которых нет среди оплаченных заказов переноса, — ошибка.
///
/// Строки подключения — только через переменные окружения (в git и в вывод не попадают; печатается только хост).
///
/// Что считается конфликтом (перенос не выполняется):
///   • номер заказа уже есть в назначении или не меньше следующего номера его счётчика (столкнётся с новыми заказами);
///   • id строки выдачи уже есть в назначении;
///   • счёт Kaspi (provider, provider_ref) уже привязан к заказу в назначении;
///   • промокод с тем же кодом, но другими условиями (одинаковый — переиспользуется, id сопоставляется);
///   • колонка с данными есть в источнике, но нет в назначении (данные бы потерялись).
///
/// После --apply: сайт подхватит перенесённые невыданные строки (--deliver) при ближайшем полном чтении (раз в час или
/// при деплое — server/utils/openWork.ts) и выдаст их автоматически — поэтому без явного решения перенос невозможен.

import { pathToFileURL } from 'node:url'

const TABLES = ['orders', 'deliveries', 'promo_codes', 'promo_uses']
/// Условия промокода — по ним два кода с одним именем считаются одинаковыми.
const PROMO_TERMS = ['kind', 'value', 'scope', 'scope_type', 'scope_slugs', 'expires_at', 'max_uses', 'active']

/// items/result_raw в старых строках бывают JSON-строкой внутри jsonb — для отчёта разворачиваем.
function itemsOf(order) {
  let v = order.items
  if (typeof v === 'string') {
    try { v = JSON.parse(v) } catch { return [] }
  }
  return Array.isArray(v) ? v : []
}

async function columns(db, table) {
  const rows = await db.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`, [table])
  return rows.map((r) => r.column_name)
}

/// Следующий номер заказа в назначении (identity inv_id).
async function nextInvId(db) {
  const [{ seq }] = await db.query(`SELECT pg_get_serial_sequence('orders', 'inv_id') AS seq`)
  if (!seq) throw new Error('у orders.inv_id нет счётчика — схема не та')
  const [s] = await db.query(`SELECT last_value::text AS last_value, is_called FROM ${seq.split('.').map((p) => `"${p.replace(/"/g, '')}"`).join('.')}`)
  return s.is_called ? Number(s.last_value) + 1 : Number(s.last_value)
}

/// Чтение источника: заказы с номера minInv, их выдачи и использования кодов, все промокоды. Строки — целиком (to_jsonb).
export async function readSource(src, minInv) {
  const pick = async (sql, params) => (await src.query(sql, params)).map((r) => (typeof r.r === 'string' ? JSON.parse(r.r) : r.r))
  return {
    orders: await pick('SELECT to_jsonb(o) AS r FROM orders o WHERE o.inv_id >= $1 ORDER BY o.inv_id', [minInv]),
    deliveries: await pick('SELECT to_jsonb(d) AS r FROM deliveries d WHERE d.inv_id >= $1 ORDER BY d.inv_id, d.line_no', [minInv]),
    promoCodes: await pick('SELECT to_jsonb(p) AS r FROM promo_codes p ORDER BY p.id', []),
    promoUses: await pick('SELECT to_jsonb(u) AS r FROM promo_uses u WHERE u.inv_id >= $1 ORDER BY u.id', [minInv]),
    columns: Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, await columns(src, t)]))),
  }
}

/// Сравнение источника с назначением: что переносится, конфликты, что решать владельцу. Ничего не пишет.
export async function planMigration(source, dst) {
  const conflicts = []
  const warnings = []
  const dstColumns = Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, await columns(dst, t)])))

  // колонки: источник → назначение
  const rowsByTable = { orders: source.orders, deliveries: source.deliveries, promo_codes: source.promoCodes, promo_uses: source.promoUses }
  for (const t of TABLES) {
    if (!dstColumns[t].length) { conflicts.push(`таблицы ${t} нет в назначении`); continue }
    for (const c of source.columns[t] ?? []) {
      if (dstColumns[t].includes(c)) continue
      const used = rowsByTable[t].filter((r) => r[c] !== null && r[c] !== undefined).length
      if (used) conflicts.push(`колонки ${t}.${c} нет в назначении, а в ${used} строках источника она заполнена`)
    }
  }

  // номера заказов
  const ids = source.orders.map((o) => o.inv_id)
  if (ids.length) {
    const taken = await dst.query('SELECT inv_id FROM orders WHERE inv_id = ANY($1::int[]) ORDER BY inv_id', [ids])
    if (taken.length) conflicts.push(`номера заказов уже заняты в назначении: ${taken.map((r) => r.inv_id).join(', ')}`)
    const next = await nextInvId(dst)
    const ahead = ids.filter((id) => id >= next)
    if (ahead.length) conflicts.push(`номера ${ahead.join(', ')} не меньше следующего номера назначения (#${next}) — столкнутся с новыми заказами`)
  }

  // строки выдачи
  const deliveryIds = source.deliveries.map((d) => d.id)
  if (deliveryIds.length) {
    const taken = await dst.query('SELECT id::text AS id FROM deliveries WHERE id = ANY($1::uuid[])', [deliveryIds])
    if (taken.length) conflicts.push(`строки выдачи уже есть в назначении: ${taken.map((r) => r.id).join(', ')}`)
  }
  const orderIds = new Set(ids)
  const orphans = source.deliveries.filter((d) => !orderIds.has(d.inv_id))
  if (orphans.length) conflicts.push(`строки выдачи без заказа в переносе: ${orphans.map((d) => d.id).join(', ')}`)

  // счета Kaspi
  for (const o of source.orders.filter((x) => x.provider_ref)) {
    const hit = await dst.query('SELECT inv_id FROM orders WHERE provider = $1 AND provider_ref = $2', [o.provider, o.provider_ref])
    if (hit.length) conflicts.push(`счёт ${o.provider} ${o.provider_ref} заказа #${o.inv_id} уже привязан к заказу #${hit[0].inv_id} в назначении`)
  }

  // промокоды: тот же код с теми же условиями — переиспользуем, иначе конфликт
  const promoMap = {}
  const promoInsert = []
  for (const p of source.promoCodes) {
    const [same] = await dst.query('SELECT to_jsonb(p) AS r FROM promo_codes p WHERE code = $1', [p.code])
    const existing = same ? (typeof same.r === 'string' ? JSON.parse(same.r) : same.r) : null
    if (!existing) { promoInsert.push(p); continue }
    const differs = PROMO_TERMS.filter((k) => JSON.stringify(existing[k] ?? null) !== JSON.stringify(p[k] ?? null))
    if (differs.length) conflicts.push(`промокод ${p.code} уже есть в назначении с другими условиями (${differs.join(', ')})`)
    else { promoMap[p.id] = existing.id; warnings.push(`промокод ${p.code} уже есть в назначении с теми же условиями — будет использован он (id ${existing.id})`) }
  }
  for (const u of source.promoUses) {
    if (!source.promoCodes.some((p) => p.id === u.promo_id)) conflicts.push(`использование промокода ${u.promo_id} заказа #${u.inv_id}: кода нет в источнике`)
  }
  for (const o of source.orders.filter((x) => x.promo_id !== null && x.promo_id !== undefined)) {
    if (!source.promoCodes.some((p) => p.id === o.promo_id)) conflicts.push(`заказ #${o.inv_id} ссылается на промокод ${o.promo_id}, которого нет в источнике`)
  }

  return { conflicts, warnings, review: review(source), promoInsert, promoMap, dstColumns }
}

/// Решения владельца по оплаченным невыданным заказам: что не решено и что решено неверно. Баз не читает.
export function checkDecisions(rev, decisions = {}) {
  const refund = new Set(decisions.refund ?? [])
  const deliver = new Set(decisions.deliver ?? [])
  const problems = []
  const both = [...refund].filter((id) => deliver.has(id))
  if (both.length) problems.push(`номера одновременно в --refund и --deliver: ${both.join(', ')}`)
  const paidIds = new Set(rev.paidIds)
  const unknown = [...new Set([...refund, ...deliver])].filter((id) => !paidIds.has(id))
  if (unknown.length) problems.push(`номера не из оплаченных заказов переноса: ${unknown.join(', ')}`)
  const undecided = rev.paidUndelivered.filter((o) => !refund.has(o.invId) && !deliver.has(o.invId))
  if (undecided.length) {
    problems.push(`нет решения по оплаченным невыданным заказам (нужно --deliver или --refund): ${undecided.map((o) => `#${o.invId} ${o.nick} (${o.what}, ${o.amount} ₸)`).join('; ')}`)
  }
  return { problems, undecided }
}

/// Что требует решения владельца: оплачено, но не выдано; неоплаченные счета; возвраты.
export function review(source) {
  const byOrder = new Map()
  for (const d of source.deliveries) {
    const list = byOrder.get(d.inv_id) ?? []
    list.push(d)
    byOrder.set(d.inv_id, list)
  }
  const paidUndelivered = []
  const paidNoLines = []
  const unpaid = []
  const refunded = []
  for (const o of source.orders) {
    const lines = byOrder.get(o.inv_id) ?? []
    const what = itemsOf(o).map((l) => `${l.slug}×${l.qty}`).join(', ')
    if (o.status === 'paid' && !o.is_test) {
      const open = lines.filter((d) => d.status !== 'done')
      if (open.length) paidUndelivered.push({ invId: o.inv_id, nick: o.nick, what, amount: Number(o.amount_kzt), open: open.map((d) => `${d.line_no}:${d.status}${d.error ? `(${d.error})` : ''}`) })
      if (!lines.length) paidNoLines.push({ invId: o.inv_id, nick: o.nick, what, amount: Number(o.amount_kzt) })
    }
    if (o.status === 'pending') unpaid.push({ invId: o.inv_id, nick: o.nick, what, amount: Number(o.amount_kzt), provider: o.provider, providerStatus: o.provider_status, hasInvoice: Boolean(o.provider_ref), createdAt: o.created_at })
    if (o.status === 'refunded') refunded.push({ invId: o.inv_id, nick: o.nick, amount: Number(o.amount_kzt) })
  }
  const paid = source.orders.filter((o) => o.status === 'paid' && !o.is_test)
  return {
    orders: source.orders.length,
    paid: paid.length,
    paidKzt: paid.reduce((s, o) => s + Number(o.amount_kzt), 0),
    deliveries: source.deliveries.length,
    deliveriesDone: source.deliveries.filter((d) => d.status === 'done').length,
    paidIds: paid.map((o) => o.inv_id),
    paidUndelivered, paidNoLines, unpaid, refunded,
  }
}

/// Запись в назначение одной транзакцией. План пересчитывается внутри транзакции: конфликт — откат.
/// decisions: { refund: [номера], deliver: [номера] } — обязательны для каждого оплаченного невыданного заказа.
export async function applyMigration(dst, source, decisions = {}) {
  const decided = checkDecisions(review(source), decisions)
  if (decided.problems.length) throw new Error(`решения владельца не полные, перенос отменён:\n  - ${decided.problems.join('\n  - ')}`)
  const refund = new Set(decisions.refund ?? [])
  return dst.tx(async (q) => {
    const plan = await planMigration(source, q)
    if (plan.conflicts.length) throw new Error(`конфликты, перенос отменён:\n  - ${plan.conflicts.join('\n  - ')}`)
    const insert = async (table, row, { drop = [], overriding = false } = {}) => {
      const cols = plan.dstColumns[table].filter((c) => !drop.includes(c) && Object.prototype.hasOwnProperty.call(row, c))
      const list = cols.map((c) => `"${c}"`).join(', ')
      const rows = await q.query(
        `INSERT INTO ${table} (${list}) ${overriding ? 'OVERRIDING SYSTEM VALUE ' : ''}SELECT ${list} FROM jsonb_populate_record(NULL::${table}, $1::text::jsonb) RETURNING *`,
        // ::text::jsonb — параметр уходит строкой: с типом jsonb драйвер postgres.js кодирует строку ещё раз,
        // в базу приходит jsonb-скаляр и populate_record падает (22023). PGlite этого не делает — тесты не ловили.
        [JSON.stringify(row)])
      return rows[0]
    }
    const promoMap = { ...plan.promoMap }
    for (const p of plan.promoInsert) promoMap[p.id] = (await insert('promo_codes', p, { drop: ['id'] })).id
    for (const o of source.orders) {
      await insert('orders', {
        ...o,
        promo_id: o.promo_id === null || o.promo_id === undefined ? null : promoMap[o.promo_id],
        ...(refund.has(o.inv_id) ? { status: 'refunded' } : {}),
      }, { overriding: true })
    }
    let cancelled = 0
    for (const d of source.deliveries) {
      // возврат: невыданное не выдавать (как refundOrder сайта); выданное (done) остаётся как было
      const cancel = refund.has(d.inv_id) && (d.status === 'pending' || d.status === 'claimed')
      if (cancel) cancelled++
      await insert('deliveries', cancel ? { ...d, status: 'failed', error: 'refunded', claimed_at: null } : d)
    }
    for (const u of source.promoUses) await insert('promo_uses', { ...u, promo_id: promoMap[u.promo_id] }, { drop: ['id'] })
    return { orders: source.orders.length, deliveries: source.deliveries.length, promoCodes: plan.promoInsert.length, promoUses: source.promoUses.length,
      refunded: refund.size, cancelledLines: cancelled, promoMap }
  })
}

export function formatPlan(plan, hosts = {}, decisions = {}) {
  const r = plan.review
  const refund = new Set(decisions.refund ?? [])
  const deliver = new Set(decisions.deliver ?? [])
  const decided = checkDecisions(r, decisions)
  const out = []
  out.push(`Источник: ${hosts.src ?? '?'} → назначение: ${hosts.dst ?? '?'}`)
  out.push(`Заказов к переносу: ${r.orders} (оплачено ${r.paid} на ${r.paidKzt} ₸), строк выдачи: ${r.deliveries} (выдано ${r.deliveriesDone}), ` +
    `промокодов новых: ${plan.promoInsert.length}, сопоставленных: ${Object.keys(plan.promoMap).length}`)
  out.push('')
  out.push(`Конфликты: ${plan.conflicts.length ? '' : 'нет'}`)
  for (const c of plan.conflicts) out.push(`  - ${c}`)
  for (const w of plan.warnings) out.push(`  * ${w}`)
  out.push('')
  out.push(`Оплачено, но не выдано (решение владельца: --deliver или --refund): ${r.paidUndelivered.length ? '' : 'нет'}`)
  for (const o of r.paidUndelivered) {
    const d = refund.has(o.invId) ? 'ВЕРНУТЬ (--refund)' : deliver.has(o.invId) ? 'ВЫДАТЬ (--deliver)' : 'НЕТ РЕШЕНИЯ'
    out.push(`  - #${o.invId} ${o.nick}: ${o.what}, ${o.amount} ₸, открытые строки ${o.open.join(' ')} → ${d}`)
  }
  if (refund.size) out.push(`  --refund: ${[...refund].join(', ')} — заказ refunded, невыданные строки failed/refunded`)
  if (deliver.size) out.push(`  --deliver: ${[...deliver].join(', ')} — строки переносятся как есть и будут выданы`)
  for (const pr of decided.problems) out.push(`  ! ${pr}`)
  out.push(`Оплачено без строк выдачи: ${r.paidNoLines.length ? '' : 'нет'}`)
  for (const o of r.paidNoLines) out.push(`  - #${o.invId} ${o.nick}: ${o.what}, ${o.amount} ₸`)
  out.push(`Неоплаченные заказы (счёт Kaspi живёт 24 ч — проверить в Kaspi Pay, не оплачен ли): ${r.unpaid.length ? '' : 'нет'}`)
  for (const o of r.unpaid) out.push(`  - #${o.invId} ${o.nick}: ${o.what}, ${o.amount} ₸, ${o.provider}/${o.providerStatus ?? '—'}, счёт ${o.hasInvoice ? 'есть' : 'нет'}, создан ${o.createdAt}`)
  out.push(`Возвраты: ${r.refunded.length ? r.refunded.map((o) => `#${o.invId}`).join(', ') : 'нет'}`)
  return out.join('\n')
}

// ── запуск из командной строки ──

function arg(name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : fallback
}

/// «1001,1005» → [1001, 1005]; мусор — ошибка (номер заказа — целое ≥ 1).
export function parseIds(raw, name) {
  if (raw === undefined) return []
  const ids = String(raw).split(',').map((x) => x.trim()).filter(Boolean).map(Number)
  if (!ids.length || ids.some((n) => !Number.isInteger(n) || n < 1)) throw new Error(`${name}: номера заказов через запятую, например 1001,1005`)
  return [...new Set(ids)]
}

async function connect(url, readOnly) {
  const { default: postgres } = await import('postgres')
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 30, idle_timeout: 5 })
  // READ ONLY на уровне каждой транзакции: даже ошибка в коде не запишет в источник
  const wrap = (s) => ({
    query: async (text, params = []) => s.unsafe(text, params),
    tx: (fn) => (readOnly ? s.begin('read only', (t) => fn(wrap(t))) : s.begin((t) => fn(wrap(t)))),
  })
  return { db: wrap(sql), end: () => sql.end({ timeout: 5 }), host: new URL(url).hostname }
}

async function main() {
  const srcUrl = process.env.SOURCE_DATABASE_URL
  const dstUrl = process.env.TARGET_DATABASE_URL
  if (!srcUrl || !dstUrl) {
    console.error('Нужны SOURCE_DATABASE_URL (Франкфурт) и TARGET_DATABASE_URL (Огайо).')
    process.exit(2)
  }
  if (srcUrl === dstUrl) {
    console.error('Источник и назначение совпадают — отказ.')
    process.exit(2)
  }
  const apply = process.argv.includes('--apply')
  const minInv = Number(arg('--min-inv', '1000'))
  if (!Number.isInteger(minInv) || minInv < 1) {
    console.error('--min-inv: целое число ≥ 1')
    process.exit(2)
  }
  let decisions
  try {
    decisions = { refund: parseIds(arg('--refund'), '--refund'), deliver: parseIds(arg('--deliver'), '--deliver') }
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  const src = await connect(srcUrl, true)
  const dst = await connect(dstUrl, !apply)
  try {
    const source = await src.db.tx((q) => readSource(q, minInv))
    const plan = await dst.db.tx((q) => planMigration(source, q))
    console.log(formatPlan(plan, { src: src.host, dst: dst.host }, decisions))
    const decided = checkDecisions(plan.review, decisions)
    if (!apply) {
      console.log('\nDRY-RUN: ничего не записано. Перенос — с флагом --apply (после решения владельца по списку выше).')
      process.exit(plan.conflicts.length || decided.problems.length ? 1 : 0)
    }
    if (plan.conflicts.length || decided.problems.length) {
      console.error('\nЕсть конфликты или нет решения по невыданным заказам — --apply не выполняется.')
      process.exit(1)
    }
    const done = await applyMigration(dst.db, source, decisions)
    console.log(`\nПЕРЕНЕСЕНО: заказов ${done.orders}, строк выдачи ${done.deliveries}, промокодов ${done.promoCodes}, использований ${done.promoUses}; ` +
      `возвратов ${done.refunded} (снято строк ${done.cancelledLines}).`)
    console.log('Сайт подхватит невыданные строки при ближайшем полном чтении (до часа) или после деплоя.')
  } finally {
    await src.end()
    await dst.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`Ошибка: ${e?.code ? `${e.code} ` : ''}${e?.message ?? e}`)
    process.exit(1)
  })
}
