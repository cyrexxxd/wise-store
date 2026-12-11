/// MC-023 в заказах (PGlite — настоящий Postgres): бонус первой покупки (только первый оплаченный заказ ника, без
/// учёта регистра, тестовые не считаются, два одновременных первых заказа — бонус один раз), сведения о заказе в
/// выдаче для объявления WiseDelivery, сквозной checkout с источником и подарком (настоящий обработчик).
import { generateKeyPairSync } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FLAGS, validateCheckout } from './catalog'
import { deliveryDto } from './deliveryDto'
import { formatPaid } from './discord'
import type { FetchFn, KaspiPosConfig } from './kaspipos'
import { applyKaspiPosInvoice } from './kaspiposSync'
import { claimPending, confirmDelivery, createOrder, ensureSchema, markPaid, nickHasPaidOrder, type Db } from './orders'

function pgliteDb(pg: PGlite): Db {
  const wrap = (run: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>): Db => ({
    query: async <T>(text: string, params?: unknown[]) => (await run(text, params)).rows as T[],
    tx: <T>(fn: (q: Db) => Promise<T>) => pg.transaction((t) => fn(wrap((x, p) => t.query(x, p)))) as Promise<T>,
  })
  return wrap((x, p) => pg.query(x, p))
}

const ON = { packsEnabled: true, firstPurchaseBonus: true }
let db: Db
beforeEach(async () => {
  db = pgliteDb(new PGlite())
  await ensureSchema(db)
})

/// Заказ как его создаёт checkout: бонус обещан, если у ника ещё не было оплаченных заказов.
async function order(nick: string, items: Array<{ slug: string; qty: number }>, opts: { isTest?: boolean; gift?: string; source?: string } = {}) {
  const v = validateCheckout(nick, items, { flags: ON, gift: opts.gift })
  if (!v.ok) throw new Error(v.message)
  const firstBonusClaws = v.bonusClaws && !(await nickHasPaidOrder(db, v.nick)) ? v.bonusClaws : null
  const { invId } = await createOrder(db, v.nick, v.lines, v.total, opts.isTest ?? false, 'kaspipos', null, null,
    { firstBonusClaws, giftFrom: v.gift ?? null, source: opts.source ?? null })
  return { invId, total: v.total }
}
const pay = (o: { invId: number; total: number }) => markPaid(db, o.invId, `${o.total}.00`, {}, { provider: 'kaspipos' })
const commands = async (invId: number) =>
  (await db.query<{ command: string }>('SELECT command FROM deliveries WHERE inv_id = $1 ORDER BY line_no', [invId])).map((r) => r.command)
const bonusOf = async (invId: number) =>
  (await db.query<{ b: number | null }>('SELECT first_bonus_claws AS b FROM orders WHERE inv_id = $1', [invId]))[0]!.b

describe('бонус первой покупки', () => {
  it('первый оплаченный заказ с Когтями получает +50% отдельной строкой и сообщением; второй — нет', async () => {
    const first = await order('Notch', [{ slug: 'claws-500', qty: 1 }])
    expect(await bonusOf(first.invId)).toBe(250)
    expect(await pay(first)).toBe('paid')
    expect(await commands(first.invId)).toEqual([
      'claws deliver {nick} 500 wise-{delivery}',
      'claws deliver {nick} 250 wise-{delivery}',
      expect.stringContaining('+250 Когтей за первую покупку'),
    ])
    expect(await bonusOf(first.invId)).toBe(250)

    const second = await order('NOTCH', [{ slug: 'claws-500', qty: 1 }]) // регистр ника не важен
    expect(await bonusOf(second.invId)).toBeNull()
    await pay(second)
    expect(await commands(second.invId)).toEqual(['claws deliver {nick} 500 wise-{delivery}'])
  })

  it('два неоплаченных «первых» заказа одного ника: бонус получает только тот, что оплачен первым', async () => {
    const a = await order('Steve', [{ slug: 'claws-100', qty: 1 }])
    const b = await order('steve', [{ slug: 'claws-250', qty: 1 }])
    expect(await bonusOf(a.invId)).toBe(50)
    expect(await bonusOf(b.invId)).toBe(125)
    await pay(b)
    await pay(a)
    expect(await bonusOf(b.invId)).toBe(125)
    expect(await bonusOf(a.invId)).toBe(0)
    expect(await commands(a.invId)).toEqual(['claws deliver {nick} 100 wise-{delivery}'])
    const bonusLines = await db.query("SELECT 1 FROM deliveries WHERE command LIKE '%за первую покупку%'")
    expect(bonusLines).toHaveLength(1)
  })

  it('одновременные оплаты двух первых заказов (параллельные markPaid) — бонус ровно один', async () => {
    const a = await order('Alex', [{ slug: 'claws-100', qty: 1 }])
    const b = await order('ALEX', [{ slug: 'claws-100', qty: 1 }])
    await Promise.all([pay(a), pay(b)])
    const granted = [await bonusOf(a.invId), await bonusOf(b.invId)].filter((x) => (x ?? 0) > 0)
    expect(granted).toHaveLength(1)
    expect(await db.query("SELECT 1 FROM deliveries WHERE command LIKE '%за первую покупку%'")).toHaveLength(1)
  })

  it('тестовые заказы не считаются и бонус не получают', async () => {
    const test = await order('Tester', [{ slug: 'claws-100', qty: 1 }], { isTest: true })
    expect(await markPaid(db, test.invId, `${test.total}.00`, {})).toBe('paid_test')
    expect(await bonusOf(test.invId)).toBe(0)
    expect(await nickHasPaidOrder(db, 'tester')).toBe(false)
    const real = await order('Tester', [{ slug: 'claws-100', qty: 1 }])
    expect(await bonusOf(real.invId)).toBe(50)
    await pay(real)
    expect(await commands(real.invId)).toHaveLength(3)
  })

  it('возвращённый заказ тоже считается покупкой — повторный «первый» бонус не даёт', async () => {
    const o = await order('Refunder', [{ slug: 'role-cat', qty: 1 }])
    await pay(o)
    await db.query("UPDATE orders SET status = 'refunded' WHERE inv_id = $1", [o.invId])
    expect(await nickHasPaidOrder(db, 'REFUNDER')).toBe(true)
    const next = await order('Refunder', [{ slug: 'claws-100', qty: 1 }])
    expect(await bonusOf(next.invId)).toBeNull()
  })

  it('первый заказ без Когтей использует «первую покупку»: следующий с Когтями бонуса не получает', async () => {
    await pay(await order('RoleFirst', [{ slug: 'role-cat', qty: 1 }]))
    const claws = await order('RoleFirst', [{ slug: 'claws-100', qty: 1 }])
    expect(await bonusOf(claws.invId)).toBeNull()
  })

  it('флаг выключен — бонус не обещается вовсе', async () => {
    const v = validateCheckout('Plain', [{ slug: 'claws-100', qty: 1 }])
    expect(v.ok && v).not.toHaveProperty('bonusClaws')
  })
})

describe('сведения о заказе в выдаче (объявление WiseDelivery)', () => {
  it('у каждой строки — номер заказа, товары и признак подарка (без ника дарителя); announce — только у последней', async () => {
    const o = await order('Friend', [{ slug: 'role-wise', qty: 1 }, { slug: 'claws-100', qty: 2 }], { gift: 'Giver' })
    await pay(o)
    const rows = await claimPending(db, 20, ['friend'])
    // роль (3 строки) + 2 пакета по 2 строки (зачисление + «Тебе подарил») + бонус первой покупки (2 строки)
    expect(rows).toHaveLength(9)
    // все строки заказа в одной партии — последняя объявляется (остальные выдаются этой же партией)
    expect(rows.map((r) => r.order?.announce)).toEqual([false, false, false, false, false, false, false, false, true])
    expect(JSON.stringify(rows.map((r) => r.order))).not.toContain('Giver')
    expect(rows[0]!.order).toEqual({
      invId: o.invId, announce: false, gift: true,
      products: [{ slug: 'role-wise', name: 'Роль Wise', qty: 1 }, { slug: 'claws-100', name: '100 Когтей', qty: 2 }],
    })
  })

  it('DTO: старые поля прежние (старый плагин не замечает нового), order — дополнительно', async () => {
    const o = await order('Solo', [{ slug: 'claws-100', qty: 1 }])
    await pay(o)
    const [row] = await claimPending(db, 20, ['Solo'])
    const dto = deliveryDto(row!)
    expect(Object.keys(dto)).toEqual(['id', 'nick', 'uuid', 'actionKind', 'payload', 'order'])
    expect(dto).toMatchObject({ nick: 'Solo', uuid: null, actionKind: 'command' })
    expect(JSON.parse(dto.payload)).toEqual({ template: 'claws deliver {nick} 100 wise-{delivery}' })
    expect(dto.order).toEqual({ id: o.invId, announce: false, gift: false, products: [{ slug: 'claws-100', name: '100 Когтей', qty: 1 }] })
    // без сведений о заказе (моки, старый путь) — ровно прежний формат
    expect(deliveryDto({ id: 'x', nick: 'n', command: 'c' })).toEqual({ id: 'x', nick: 'n', uuid: null, actionKind: 'command', payload: '{"template":"c"}' })
  })

  it('announce, если остальные строки выданы раньше (другой партией)', async () => {
    const o = await order('Later', [{ slug: 'role-cat', qty: 1 }])
    await db.query("UPDATE orders SET first_bonus_claws = NULL WHERE inv_id = $1", [o.invId])
    await pay(o)
    const firstTwo = await claimPending(db, 2, ['Later'])
    expect(firstTwo.map((r) => r.order?.announce)).toEqual([false, false])
    for (const r of firstTwo) await confirmDelivery(db, r.id, true, null)
    const rest = await claimPending(db, 20, ['Later'])
    expect(rest.map((r) => r.order?.announce)).toEqual([true])
  })

  it('упавшая строка заказа (givepack не выполнился) — последняя строка НЕ объявляется', async () => {
    const o = await order('Broken', [{ slug: 'pack-samruk', qty: 1 }], { gift: 'Giver' })
    await pay(o)
    // [givepack, «Тебе подарил»]: givepack упал, tellraw ещё впереди
    const [givepack] = await claimPending(db, 1, ['Broken'])
    expect(givepack!.command).toBe('cosmetics givepack {nick} samruk')
    await confirmDelivery(db, givepack!.id, false, 'command was not handled')
    const [tellraw] = await claimPending(db, 20, ['Broken'])
    expect(tellraw!.command).toMatch(/^tellraw/)
    expect(tellraw!.order?.announce).toBe(false)
  })

  it('строка заказа, ещё не подтверждённая из прошлой партии (claimed), тоже блокирует объявление', async () => {
    const o = await order('Slow', [{ slug: 'role-cat', qty: 1 }])
    await db.query("UPDATE orders SET first_bonus_claws = NULL WHERE inv_id = $1", [o.invId])
    await pay(o)
    await claimPending(db, 2, ['Slow'])                        // две строки захвачены и не подтверждены
    const [last] = await claimPending(db, 20, ['Slow'])
    expect(last!.order?.announce).toBe(false)
  })
})

describe('Discord: подарок, бонус, источник', () => {
  const base = { invId: 7, nick: 'Friend', items: [{ slug: 'claws-100', qty: 1, name: '100 Когтей', price: 500, deliver: [] }], amountKzt: 500, provider: 'kaspipos', isTest: false }
  it('всё в конце строки и только если есть', () => {
    expect(formatPaid({ ...base, giftFrom: 'Giver', firstBonus: 50, source: 'mc' }))
      .toBe('💰 **#7** · `Friend` · 100 Когтей · **500 ₸** · Kaspi · 🎁 от `Giver` · ⭐ +50 Когтей за первую покупку · 📍 mc')
    expect(formatPaid({ ...base, giftFrom: null, firstBonus: 0, source: null })).toBe('💰 **#7** · `Friend` · 100 Когтей · **500 ₸** · Kaspi')
  })
})

// ── сквозной checkout: настоящий обработчик, PGlite, мок Kaspi ──
const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const cfg: KaspiPosConfig = {
  deviceId: 'DEV', installId: 'INST', privateKey: key.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  tokenSn: 'TSN12345', secretHex: '0123456789abcdef0123456789abcdef', profileId: '1000001', appVersion: '26.0921', appBuild: '1115',
  baseUrl: 'https://kaspi.test',
}
let invoiceNo = 900
const kaspiposFetch: FetchFn = async (url) => {
  if (new URL(url).pathname === '/v01/qr-token/create') { ++invoiceNo; return { status: 200, json: async () => ({ StatusCode: 0, Message: 'OK', Data: { QrOperationId: invoiceNo, QrToken: `https://qr.kaspi.kz/${invoiceNo}` } }) } }
  return { status: 404, json: async () => ({}) }
}
let ipNo = 0
interface FakeEvent { method: string; headers: Record<string, string>; body: unknown }
const post = (body: unknown): FakeEvent => ({ method: 'POST', headers: { 'cf-connecting-ip': `10.8.0.${++ipNo}` }, body })
const checkout = async (body: unknown) => (await import('../api/checkout.post')).default(post(body) as never) as Promise<{ pay?: string }>

describe('checkout: источник, подарок, бонус', () => {
  beforeAll(() => {
    vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
    vi.stubGlobal('readBody', async (e: FakeEvent) => e.body)
    vi.stubGlobal('createError', (o: { statusCode: number; statusMessage?: string; data?: { message?: string } }) =>
      Object.assign(new Error(o.data?.message ?? o.statusMessage ?? 'error'), o))
    vi.stubGlobal('clientIp', (e: FakeEvent) => e.headers['cf-connecting-ip'])
    vi.stubGlobal('useRuntimeConfig', () => ({ phoneHashSecret: 'test-phone-secret', kaspipos: { dailyLimit: '40' }, deliveryAllowTest: '', discordWebhookUrl: '' }))
    vi.stubGlobal('useRobokassa', () => null)
    vi.stubGlobal('useKaspiPos', () => cfg)
    vi.stubGlobal('kaspiPosDead', () => false)
    vi.stubGlobal('markKaspiPosAlive', () => {})
    vi.stubGlobal('markKaspiPosDead', () => {})
    vi.stubGlobal('kaspiposFetch', kaspiposFetch)
    vi.stubGlobal('useDb', async () => db)
  })
  afterAll(() => vi.unstubAllGlobals())
  afterEach(() => { FLAGS.firstPurchaseBonus = false })

  const body = (extra: Record<string, unknown>) => ({ nick: 'Buyer', items: [{ slug: 'claws-250', qty: 1 }], method: 'kaspi', phone: '+77011234567', ...extra })
  const lastOrder = async () => (await db.query<{ inv_id: number; source: string | null; gift_from: string | null; first_bonus_claws: number | null; items: unknown }>(
    'SELECT inv_id, source, gift_from, first_bonus_claws, items FROM orders ORDER BY inv_id DESC LIMIT 1'))[0]!

  it('источник из белого списка пишется в orders.source, мусор — NULL', async () => {
    await checkout(body({ source: 'mc' }))
    expect((await lastOrder()).source).toBe('mc')
    await checkout(body({ nick: 'Buyer2', phone: '+77011234568', source: '<script>' }))
    expect((await lastOrder()).source).toBeNull()
  })

  it('подарок: ник дарителя в заказе, текст «Тебе подарил» в снимке; неверный даритель — 400 без заказа', async () => {
    await checkout(body({ gift: 'Giver' }))
    const o = await lastOrder()
    expect(o.gift_from).toBe('Giver')
    expect(JSON.stringify(o.items)).toContain('Тебе подарил')
    const before = (await db.query('SELECT 1 FROM orders')).length
    await expect(checkout(body({ nick: 'Buyer3', phone: '+77011234569', gift: 'bad"nick' }))).rejects.toMatchObject({ statusCode: 400 })
    expect((await db.query('SELECT 1 FROM orders')).length).toBe(before)
  })

  it('бонус: при включённом флаге обещан первому заказу ника и выдаётся после оплаты Kaspi; без флага — нет', async () => {
    await checkout(body({ nick: 'NoFlag', phone: '+77011234570' }))
    expect((await lastOrder()).first_bonus_claws).toBeNull()

    FLAGS.firstPurchaseBonus = true
    await checkout(body({ nick: 'Newbie', phone: '+77011234571' }))
    const o = await lastOrder()
    expect(o.first_bonus_claws).toBe(125)
    const ref = (await db.query<{ provider_ref: string }>('SELECT provider_ref FROM orders WHERE inv_id = $1', [o.inv_id]))[0]!.provider_ref
    expect(await applyKaspiPosInvoice(db, { id: Number(ref.slice(3)), ref, status: 'paid', rawStatus: 'Processed', amountKzt: 1250, returnedKzt: 0 }, { allowTestDelivery: false })).toBe('paid')
    expect(await commands(o.inv_id)).toEqual(['claws deliver {nick} 250 wise-{delivery}', 'claws deliver {nick} 125 wise-{delivery}', expect.stringContaining('+125 Когтей')])

    // у Newbie уже есть оплаченный заказ — следующий бонуса не обещает
    await checkout(body({ nick: 'newbie', phone: '+77011234572' }))
    expect((await lastOrder()).first_bonus_claws).toBeNull()
  })
})
