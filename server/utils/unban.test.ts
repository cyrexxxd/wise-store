/// Сквозной сценарий разбана без настоящих Kaspi, Neon и прокси: настоящие обработчики /api/mc/bans,
/// /api/checkout, /api/mc/unbans/pending, /api/mc/unbans/{id}/confirm и /api/mc/deliveries/pending (глобалы Nitro
/// подменены), PGlite вместо Postgres, мок Kaspi Pay, оплата через applyKaspiPosInvoice (тот же путь, что у сверки).
import { generateKeyPairSync } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetBanList } from './banList'
import type { FetchFn, KaspiPosConfig } from './kaspipos'
import { applyKaspiPosInvoice } from './kaspiposSync'
import { confirmDelivery, ensureSchema, hasOpenProxyRows, refundOrder, type Db } from './orders'
import { requireServerToken } from './serverToken'
import { proxyQueueMaybeOpen, resetProxyQueue } from './unbanQueue'

const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const cfg: KaspiPosConfig = {
  deviceId: 'DEV', installId: 'INST', privateKey: key.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  tokenSn: 'TSN12345', secretHex: '0123456789abcdef0123456789abcdef', profileId: '1000001', appVersion: '26.0921', appBuild: '1115',
  baseUrl: 'https://kaspi.test',
}
const WEBHOOK = 'https://discord.com/api/webhooks/123456/abc-DEF_789'
const TOKEN = 't'.repeat(40)

function pgliteDb(pg: PGlite): Db {
  const wrap = (run: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>): Db => ({
    query: async <T>(text: string, params?: unknown[]) => (await run(text, params)).rows as T[],
    tx: <T>(fn: (q: Db) => Promise<T>) => pg.transaction((t) => fn(wrap((x, p) => t.query(x, p)))) as Promise<T>,
  })
  return wrap((x, p) => pg.query(x, p))
}

let db: Db
let useDbCalls: number
let kaspiCalls: string[]
let discordPosts: string[]
let invoiceNo = 700
let ipNo = 0

const kaspiposFetch: FetchFn = async (url) => {
  const path = new URL(url).pathname
  kaspiCalls.push(path)
  if (path === '/v01/qr-token/create') { ++invoiceNo; return { status: 200, json: async () => ({ StatusCode: 0, Message: 'OK', Data: { QrOperationId: invoiceNo, QrToken: `https://qr.kaspi.kz/${invoiceNo}` } }) } }
  return { status: 404, json: async () => ({}) }
}

interface FakeEvent { method: string; headers: Record<string, string>; body?: unknown; query?: Record<string, string>; params?: Record<string, string>; status?: number }
const ev = (over: Partial<FakeEvent> = {}): FakeEvent => ({ method: 'POST', headers: { 'cf-connecting-ip': `10.8.0.${++ipNo}`, 'x-server-token': TOKEN }, ...over })

beforeAll(() => {
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('readBody', async (e: FakeEvent) => e.body)
  vi.stubGlobal('getQuery', (e: FakeEvent) => e.query ?? {})
  vi.stubGlobal('getRouterParam', (e: FakeEvent, name: string) => e.params?.[name])
  vi.stubGlobal('getHeader', (e: FakeEvent, name: string) => e.headers[name.toLowerCase()])
  vi.stubGlobal('setResponseStatus', (e: FakeEvent, code: number) => { e.status = code })
  vi.stubGlobal('createError', (o: { statusCode: number; statusMessage?: string; data?: { message?: string } }) =>
    Object.assign(new Error(o.data?.message ?? o.statusMessage ?? 'error'), o))
  vi.stubGlobal('clientIp', (e: FakeEvent) => e.headers['cf-connecting-ip'])
  vi.stubGlobal('useRuntimeConfig', () => ({
    phoneHashSecret: 'test-phone-secret', kaspipos: { dailyLimit: '40' }, deliveryAllowTest: '', discordWebhookUrl: WEBHOOK,
    deliveryServerToken: TOKEN,
  }))
  vi.stubGlobal('requireServerToken', requireServerToken)
  vi.stubGlobal('useRobokassa', () => null)
  vi.stubGlobal('useKaspiPos', () => cfg)
  vi.stubGlobal('kaspiPosDead', () => false)
  vi.stubGlobal('markKaspiPosAlive', () => {})
  vi.stubGlobal('markKaspiPosDead', () => {})
  vi.stubGlobal('kaspiposFetch', kaspiposFetch)
  vi.stubGlobal('useDb', async () => {
    useDbCalls++
    return db
  })
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    discordPosts.push(JSON.parse(init.body).content)
    return { status: 204 }
  })
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(async () => {
  db = pgliteDb(new PGlite())
  await ensureSchema(db)
  resetBanList()
  resetProxyQueue()
  useDbCalls = 0
  kaspiCalls = []
  discordPosts = []
})

type Handler = (e: never) => Promise<unknown>
const handler = async (path: string) => (await import(path)).default as Handler
const postBans = async (names: unknown, headers?: Record<string, string>) =>
  (await handler('../api/mc/bans.post'))(ev({ body: { names }, ...(headers ? { headers } : {}) }) as never)
const checkout = async (nick: string, items: unknown = [{ slug: 'unban', qty: 1 }]) =>
  (await handler('../api/checkout.post'))(ev({ body: { nick, items, method: 'kaspi', phone: '+7 747 131 14 61' } }) as never) as Promise<{ pay?: string }>
const pendingUnbans = async () =>
  (await handler('../api/mc/unbans/pending.get'))(ev({ method: 'GET', query: { limit: '10' } }) as never) as Promise<Array<{ id: string; nick: string }>>
const confirmUnban = async (id: string, body: unknown) => {
  const e = ev({ body, params: { id } })
  await (await handler('../api/mc/unbans/[id]/confirm.post'))(e as never)
  return e.status
}
const pendingDeliveries = async (online: string) =>
  (await handler('../api/mc/deliveries/pending.get'))(ev({ method: 'GET', query: { limit: '20', online } }) as never) as Promise<Array<{ id: string; nick: string }>>
async function pay(invId: number) {
  const [o] = await db.query<{ provider_ref: string; amount: number }>('SELECT provider_ref, amount_kzt::int AS amount FROM orders WHERE inv_id = $1', [invId])
  return applyKaspiPosInvoice(db, { id: Number(o!.provider_ref.slice(3)), ref: o!.provider_ref, rawStatus: 'Processed', status: 'paid', amountKzt: o!.amount, returnedKzt: 0 }, { allowTestDelivery: false })
}
const invIdOf = (pay: string | undefined) => Number(/\/pay\/(\d+)/.exec(pay ?? '')![1])

describe('POST /api/mc/bans', () => {
  it('needs the server token, replaces the list in memory and never touches the DB', async () => {
    await expect(postBans(['Griefer'], { 'x-server-token': 'wrong' })).rejects.toMatchObject({ statusCode: 401 })
    expect(await postBans(['Griefer', '.BedrockGuy', 42, 'Cheater_2'])).toEqual({ accepted: 2, skipped: 2 })
    await expect(postBans('Griefer')).rejects.toMatchObject({ statusCode: 400 })
    await expect(postBans(Array.from({ length: 20_001 }, () => 'Griefer'))).rejects.toMatchObject({ statusCode: 413 })
    expect(useDbCalls).toBe(0)
  })
})

describe('checkout of an unban', () => {
  it('without a fresh ban list — 503, no order and no invoice', async () => {
    await expect(checkout('Griefer')).rejects.toMatchObject({ statusCode: 503, message: 'Проверка банов временно недоступна, попробуйте через пару минут.' })
    expect(kaspiCalls).toEqual([])
    expect(useDbCalls).toBe(0)
  })

  it('a nick that is not banned — 400 with the owner message, no order and no invoice', async () => {
    await postBans(['Griefer'])
    await expect(checkout('Notch')).rejects.toMatchObject({ statusCode: 400, message: 'Этот ник не забанен — разбан не нужен.' })
    expect(kaspiCalls).toEqual([])
    expect(useDbCalls).toBe(0)
  })

  it('two unbans in one order are rejected before anything else', async () => {
    await postBans(['Griefer'])
    await expect(checkout('Griefer', [{ slug: 'unban', qty: 1 }, { slug: 'unban', qty: 1 }])).rejects.toMatchObject({ statusCode: 400 })
    expect(kaspiCalls).toEqual([])
  })

  it('unban together with other products — 400, a separate order only; no order and no invoice', async () => {
    await postBans(['Griefer'])
    await expect(checkout('Griefer', [{ slug: 'unban', qty: 1 }, { slug: 'claws-100', qty: 1 }])).rejects.toMatchObject({
      statusCode: 400, message: 'Разбан оформляется отдельным заказом — уберите другие товары из корзины.',
    })
    expect(kaspiCalls).toEqual([])
    expect(useDbCalls).toBe(0)
  })

  it('other products do not need the ban list at all', async () => {
    const res = await checkout('Notch', [{ slug: 'claws-100', qty: 1 }])
    expect(res.pay).toMatch(/^\/pay\/\d+\?t=/)
  })
})

describe('unban delivery through the proxy queue', () => {
  it('banned nick (any case) → order → paid → only the proxy gets the line → confirm done', async () => {
    await postBans(['griefer'])
    // разбан — отдельным заказом (proxy); Когти тому же нику — своим заказом (WiseDelivery, game)
    const res = await checkout('Griefer')
    const invId = invIdOf(res.pay)
    const clawsInv = invIdOf((await checkout('Griefer', [{ slug: 'claws-100', qty: 1 }])).pay)

    // до оплаты: первый опрос после старта сходил в базу, очередь пуста → дальше без базы
    expect(await pendingUnbans()).toEqual([])
    const calls = useDbCalls
    expect(await pendingUnbans()).toEqual([])
    expect(useDbCalls).toBe(calls)
    expect(proxyQueueMaybeOpen()).toBe(false)

    expect(await pay(clawsInv)).toBe('paid')
    // заказ без разбана очередь прокси не открывает
    expect(proxyQueueMaybeOpen()).toBe(false)
    expect(await pay(invId)).toBe('paid')
    const lines = await db.query<{ inv_id: number; command: string; target: string }>('SELECT inv_id, command, target FROM deliveries ORDER BY inv_id, line_no')
    expect(lines).toEqual([
      { inv_id: invId, command: 'unban {nick}', target: 'proxy' },
      { inv_id: clawsInv, command: 'claws deliver {nick} 100 wise-{delivery}', target: 'game' },
    ])

    // WiseDelivery строку разбана не видит, даже если «игрок в сети»
    const game = await pendingDeliveries('Griefer')
    expect(game.map((d) => d.nick)).toEqual(['Griefer'])
    expect(game).toHaveLength(1)
    // и подтвердить её не может
    const [proxyRow] = await db.query<{ id: string }>(`SELECT id::text AS id FROM deliveries WHERE target = 'proxy'`)
    expect(await confirmDelivery(db, proxyRow!.id, true, null)).toBe(false)

    // markPaid открыл очередь → прокси получает разбан
    const batch = await pendingUnbans()
    expect(batch).toEqual([{ id: proxyRow!.id, nick: 'Griefer' }])
    // повторный опрос — строка уже claimed, второй раз не отдаётся
    expect(await pendingUnbans()).toEqual([])
    expect(await confirmUnban(batch[0]!.id, { success: true })).toBe(204)
    const [row] = await db.query<{ status: string; error: string | null }>('SELECT status, error FROM deliveries WHERE id = $1::uuid', [batch[0]!.id])
    expect(row).toEqual({ status: 'done', error: null })
    // повтор confirm безопасен
    expect(await confirmUnban(batch[0]!.id, { success: true })).toBe(204)
    expect(discordPosts.filter((p) => p.includes('Разбан не выдан'))).toEqual([])
    // очередь опустела → опрос снова без базы
    expect(await pendingUnbans()).toEqual([])
    const after = useDbCalls
    expect(await pendingUnbans()).toEqual([])
    expect(useDbCalls).toBe(after)
  })

  it('ban already gone at delivery: failed + ONE Discord alert, repeated confirms do not duplicate it', async () => {
    await postBans(['Griefer'])
    const invId = invIdOf((await checkout('Griefer')).pay)
    expect(await pay(invId)).toBe('paid')
    const [batch] = [await pendingUnbans()]
    expect(batch).toHaveLength(1)
    const id = batch[0]!.id
    expect(await confirmUnban(id, { success: false, error: 'not banned' })).toBe(204)
    expect(await confirmUnban(id, { success: false, error: 'not banned' })).toBe(204)
    expect(await confirmUnban(id, { success: false, error: 'not banned' })).toBe(204)
    const [row] = await db.query<{ status: string; error: string }>('SELECT status, error FROM deliveries WHERE id = $1::uuid', [id])
    expect(row).toEqual({ status: 'failed', error: 'not banned' })
    await vi.waitFor(() => expect(discordPosts.filter((p) => p.includes('Разбан не выдан'))).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(discordPosts.filter((p) => p.includes('Разбан не выдан'))).toEqual([
      `⚠️ Разбан не выдан — вернуть деньги, заказ №${invId} (ник Griefer): активного бана нет`,
    ])
  })

  it('confirm validates input and only knows proxy lines', async () => {
    await expect(confirmUnban('not-a-uuid', { success: true })).rejects.toMatchObject({ statusCode: 400 })
    await expect(confirmUnban('00000000-0000-4000-8000-000000000000', {})).rejects.toMatchObject({ statusCode: 400 })
    await expect(confirmUnban('00000000-0000-4000-8000-000000000000', { success: true })).rejects.toMatchObject({ statusCode: 404 })
    // строка WiseDelivery через API разбанов не подтверждается
    const invId = invIdOf((await checkout('Notch', [{ slug: 'claws-100', qty: 1 }])).pay)
    await pay(invId)
    const [game] = await db.query<{ id: string }>('SELECT id::text AS id FROM deliveries')
    await expect(confirmUnban(game!.id, { success: true })).rejects.toMatchObject({ statusCode: 404 })
  })

  it('refund before delivery cancels the proxy line: the proxy never gets it, no alert', async () => {
    await postBans(['Griefer'])
    const invId = invIdOf((await checkout('Griefer')).pay)
    await pay(invId)
    expect(await refundOrder(db, invId)).toEqual({ undelivered: 1, delivered: 0 })
    expect(await pendingUnbans()).toEqual([])
    expect(proxyQueueMaybeOpen()).toBe(false)
    expect(discordPosts.filter((p) => p.includes('Разбан не выдан'))).toEqual([])
  })

  it('a claimed line that the proxy never confirmed comes back after the claim timeout', async () => {
    await postBans(['Griefer'])
    const invId = invIdOf((await checkout('Griefer')).pay)
    await pay(invId)
    const [first] = await pendingUnbans()
    await db.query(`UPDATE deliveries SET claimed_at = now() - interval '10 minutes' WHERE id = $1::uuid`, [first!.id])
    const again = await pendingUnbans()
    expect(again.map((r) => r.id)).toEqual([first!.id])
    const [row] = await db.query<{ attempts: number }>('SELECT attempts FROM deliveries WHERE id = $1::uuid', [first!.id])
    expect(row!.attempts).toBe(2)
  })
})

describe('stuck unban lines and the queue safety check', () => {
  it('after 20 claims without a confirm the line becomes failed/stuck with ONE alert and is not handed out again', async () => {
    await postBans(['Griefer'])
    const invId = invIdOf((await checkout('Griefer')).pay)
    await pay(invId)
    // 19 выдач уже было, 20-я — сейчас
    await db.query(`UPDATE deliveries SET attempts = 19`)
    const [row] = await pendingUnbans()
    expect(row).toBeDefined()
    // прокси так и не подтвердил: таймаут → строка вернулась бы в очередь, но лимит исчерпан
    await db.query(`UPDATE deliveries SET claimed_at = now() - interval '10 minutes'`)
    expect(await pendingUnbans()).toEqual([])
    const [after] = await db.query<{ status: string; error: string; attempts: number }>('SELECT status, error, attempts FROM deliveries')
    expect(after).toEqual({ status: 'failed', error: 'stuck', attempts: 20 })
    // очередь пуста — дальше опрос без базы и без повторной тревоги
    expect(proxyQueueMaybeOpen()).toBe(false)
    expect(await pendingUnbans()).toEqual([])
    await vi.waitFor(() => expect(discordPosts.filter((p) => p.includes('Разбан завис'))).toHaveLength(1))
    expect(discordPosts.filter((p) => p.startsWith('⚠️'))).toEqual([`⚠️ Разбан завис, заказ №${invId} (ник Griefer) — проверить вручную`])
    // поздний confirm от прокси уже ничего не ломает и тревогу не дублирует
    expect(await confirmUnban(row!.id, { success: false, error: 'not banned' })).toBe(204)
    await new Promise((r) => setTimeout(r, 20))
    expect(discordPosts.filter((p) => p.startsWith('⚠️'))).toHaveLength(1)
    expect((await db.query<{ error: string }>('SELECT error FROM deliveries'))[0]!.error).toBe('stuck')
  })

  it('hasOpenProxyRows sees pending and claimed unban lines only', async () => {
    expect(await hasOpenProxyRows(db)).toBe(false)
    await postBans(['Griefer'])
    const clawsInv = invIdOf((await checkout('Griefer', [{ slug: 'claws-100', qty: 1 }])).pay)
    await pay(clawsInv)
    expect(await hasOpenProxyRows(db)).toBe(false)           // строка game не в счёт
    const invId = invIdOf((await checkout('Griefer')).pay)
    await pay(invId)
    expect(await hasOpenProxyRows(db)).toBe(true)            // pending
    const [row] = await pendingUnbans()
    expect(await hasOpenProxyRows(db)).toBe(true)            // claimed
    await confirmUnban(row!.id, { success: true })
    expect(await hasOpenProxyRows(db)).toBe(false)           // done
  })
})
