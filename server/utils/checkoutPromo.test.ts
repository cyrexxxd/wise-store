/// Сквозной сценарий WEB-005 без настоящего Kaspi и Neon: настоящие обработчики /api/promocodes/validate и
/// /api/checkout (глобалы Nitro подменены), PGlite вместо Postgres, мок Kaspi Pay вместо qrpay.kaspi.kz,
/// затем оплата через applyKaspiPosInvoice — тот же путь, что у фоновой сверки — и уведомление в Discord.
import { generateKeyPairSync } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FetchFn, KaspiPosConfig } from './kaspipos'
import { applyKaspiPosInvoice } from './kaspiposSync'
import { ensureSchema, type Db } from './orders'
import { createPromoCode, disablePromoCode } from './promoReservations'

const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const cfg: KaspiPosConfig = {
  deviceId: 'DEV', installId: 'INST', privateKey: key.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  tokenSn: 'TSN12345', secretHex: '0123456789abcdef0123456789abcdef', profileId: '1000001', appVersion: '26.0921', appBuild: '1115',
  baseUrl: 'https://kaspi.test',
}
const WEBHOOK = 'https://discord.com/api/webhooks/123456/abc-DEF_789'

function pgliteDb(pg: PGlite): Db {
  const wrap = (run: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>): Db => ({
    query: async <T>(text: string, params?: unknown[]) => (await run(text, params)).rows as T[],
    tx: <T>(fn: (q: Db) => Promise<T>) => pg.transaction((t) => fn(wrap((x, p) => t.query(x, p)))) as Promise<T>,
  })
  return wrap((x, p) => pg.query(x, p))
}

let db: Db
/// ответ мока Kaspi на создание QR; запросы записываются
let kaspiCreate: () => Promise<{ status: number; json: () => Promise<unknown> }>
let kaspiCalls: Array<{ path: string; body: Record<string, unknown> }>
let discordPosts: string[]
let ipNo = 0

const kaspiposFetch: FetchFn = async (url, init) => {
  const path = new URL(url).pathname
  kaspiCalls.push({ path, body: init.body ? JSON.parse(init.body) : {} })
  if (path === '/v01/qr-token/create') return kaspiCreate()
  return { status: 404, json: async () => ({}) }
}
const kaspiOk = (Data: unknown) => async () => ({ status: 200, json: async () => ({ StatusCode: 0, Message: 'OK', Data }) })

interface FakeEvent { method: string; headers: Record<string, string>; body: unknown }
// у каждого запроса свой адрес — лимиты частоты (10 заказов / 20 проверок в минуту) тест не задевают
const post = (body: unknown): FakeEvent => ({ method: 'POST', headers: { 'cf-connecting-ip': `10.9.0.${++ipNo}` }, body })

beforeAll(() => {
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('readBody', async (e: FakeEvent) => e.body)
  vi.stubGlobal('createError', (o: { statusCode: number; statusMessage?: string; data?: { message?: string } }) =>
    Object.assign(new Error(o.data?.message ?? o.statusMessage ?? 'error'), o))
  vi.stubGlobal('clientIp', (e: FakeEvent) => e.headers['cf-connecting-ip'])
  vi.stubGlobal('useRuntimeConfig', () => ({
    phoneHashSecret: 'test-phone-secret', kaspipos: { dailyLimit: '40' }, deliveryAllowTest: '', discordWebhookUrl: WEBHOOK,
  }))
  vi.stubGlobal('useRobokassa', () => null)
  vi.stubGlobal('useKaspiPos', () => cfg)
  vi.stubGlobal('kaspiPosDead', () => false)
  vi.stubGlobal('markKaspiPosAlive', () => {})
  vi.stubGlobal('markKaspiPosDead', () => {})
  vi.stubGlobal('kaspiposFetch', kaspiposFetch)
  vi.stubGlobal('useDb', async () => db)
  // вебхук Discord: notifyDiscord по умолчанию шлёт через глобальный fetch
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    discordPosts.push(JSON.parse(init.body).content)
    return { status: 204 }
  })
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(async () => {
  db = pgliteDb(new PGlite())
  await ensureSchema(db)
  kaspiCalls = []
  discordPosts = []
  kaspiCreate = kaspiOk({ QrOperationId: 555, QrToken: 'https://qr.kaspi.kz/555' })
  await createPromoCode(db, { code: 'ROLES15', kind: 'percent', value: 15, scope: 'type', scopeType: 'rank', scopeSlugs: null, expiresAt: null, maxUses: 1 })
})

const checkout = async (body: unknown) => (await import('../api/checkout.post')).default(post(body) as never) as Promise<{ pay?: string }>
const validate = async (body: unknown) => (await import('../api/promocodes/validate.post')).default(post(body) as never) as Promise<Record<string, unknown>>
// роль CAT 1599 + 100 Когтей 500: 15% только с роли = 239.85 → 240, к оплате 1859
const cart = [{ slug: 'role-cat', qty: 1 }, { slug: 'claws-100', qty: 1 }]
const kaspiBody = (promo?: string) => ({ nick: 'Notch', items: cart, method: 'kaspi', promo })
const promoState = async () => (await db.query<{ state: string }>('SELECT state FROM promo_uses'))[0]?.state

describe('checkout with a promo code (PGlite + mocked Kaspi)', () => {
  it('preview, invoice for the discounted sum, payment, used reservation, Discord message', async () => {
    expect(await validate({ code: ' roles15 ', items: cart })).toEqual({ code: 'ROLES15', subtotal: 2099, discount: 240, total: 1859 })
    expect(await db.query('SELECT 1 FROM promo_uses')).toEqual([])           // превью ничего не резервирует

    const res = await checkout(kaspiBody('roles15'))
    expect(res.pay).toMatch(/^\/pay\/1\?t=[0-9a-f-]{36}$/)
    // QR Kaspi — на сумму со скидкой; номера телефона в запросе нет
    const create = kaspiCalls.find((c) => c.path === '/v01/qr-token/create')!
    expect(create.body).toMatchObject({ PaymentAmount: 1859 })
    expect(create.body).not.toHaveProperty('PhoneNumber')
    const [order] = await db.query<Record<string, unknown>>(
      `SELECT amount_kzt::int AS amount, subtotal_kzt::int AS subtotal, discount_kzt::int AS discount, promo_code, provider_ref FROM orders`)
    expect(order).toEqual({ amount: 1859, subtotal: 2099, discount: 240, promo_code: 'ROLES15', provider_ref: 'qr:555' })
    expect(await promoState()).toBe('reserved')

    // лимит 1: второй покупатель с тем же кодом уже не оформит — ни заказа, ни счёта
    kaspiCalls = []
    await expect(checkout(kaspiBody('ROLES15'))).rejects.toMatchObject({ statusCode: 409, data: { promo: true } })
    expect(kaspiCalls).toEqual([])

    // Kaspi: счёт оплачен на 1859 ₸ → заказ оплачен, резерв засчитан, выдача как без кода
    const inv = { id: 555, ref: 'qr:555', rawStatus: 'Processed', status: 'paid' as const, amountKzt: 1859, returnedKzt: 0 }
    expect(await applyKaspiPosInvoice(db, inv, { allowTestDelivery: false })).toBe('paid')
    expect(await promoState()).toBe('used')
    expect((await db.query('SELECT 1 FROM deliveries')).length).toBe(4)
    await vi.waitFor(() => expect(discordPosts).toHaveLength(1))
    expect(discordPosts[0]).toBe('💰 **#1** · `Notch` · Роль CAT, 100 Когтей · **1 859 ₸** · 🏷️ `ROLES15` −240 ₸ · Kaspi')
  })

  it('a code that stopped working after the preview is a 409 — no order, no invoice at full price', async () => {
    expect(await validate({ code: 'ROLES15', items: cart })).toMatchObject({ total: 1859 })
    await disablePromoCode(db, 1)
    await expect(checkout(kaspiBody('ROLES15'))).rejects.toMatchObject({
      statusCode: 409, message: 'Промокод не найден или больше не действует.', data: { promo: true },
    })
    expect(kaspiCalls).toEqual([])
    expect(await db.query('SELECT 1 FROM orders')).toEqual([])
    // без кода покупатель оформляет заказ по полной цене — сам, отдельным запросом
    await checkout(kaspiBody())
    expect(kaspiCalls.find((c) => c.path === '/v01/qr-token/create')!.body).toMatchObject({ PaymentAmount: 2099 })
  })

  it('a code for other products and garbage codes are refused the same neutral way', async () => {
    await expect(validate({ code: 'ROLES15', items: [{ slug: 'claws-100', qty: 1 }] }))
      .rejects.toMatchObject({ statusCode: 409, message: 'Промокод не действует на товары в корзине.' })
    for (const code of ['NOPE', 'плохой код', '']) {
      await expect(validate({ code, items: cart })).rejects.toMatchObject({ statusCode: 409, message: 'Промокод не найден или больше не действует.' })
    }
    await expect(checkout(kaspiBody('плохой код'))).rejects.toMatchObject({ statusCode: 409, data: { promo: true } })
    expect(kaspiCalls).toEqual([])
  })

  it('Kaspi refuses the QR → order marked error and the reservation released', async () => {
    kaspiCreate = async () => ({ status: 200, json: async () => ({ StatusCode: -1, Message: 'Клиент не найден' }) })
    await expect(checkout(kaspiBody('ROLES15'))).rejects.toMatchObject({ statusCode: 502 })
    expect((await db.query<{ provider_status: string }>('SELECT provider_status FROM orders'))[0]!.provider_status).toBe('error')
    expect(await promoState()).toBe('released')
    // место в лимите свободно — следующий заказ с кодом проходит
    kaspiCreate = kaspiOk({ QrOperationId: 556, QrToken: 'https://qr.kaspi.kz/556' })
    await expect(checkout(kaspiBody('ROLES15'))).resolves.toMatchObject({ pay: expect.any(String) })
  })

  it('network failure while creating the QR closes the order: nobody saw the QR, so nobody can pay it', async () => {
    kaspiCreate = async () => { throw new Error('socket hang up') }
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(checkout(kaspiBody('ROLES15'))).rejects.toMatchObject({ statusCode: 502 })
    } finally {
      err.mockRestore()
    }
    expect((await db.query<{ provider_status: string }>('SELECT provider_status FROM orders'))[0]!.provider_status).toBe('error')
    expect(await promoState()).toBe('released')
  })
})
