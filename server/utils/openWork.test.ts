import { generateKeyPairSync } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { validateCheckout } from './catalog'
import type { FetchFn, KaspiInvoice, KaspiPosConfig } from './kaspipos'
import { applyIfChanged, invoiceSignature, syncWatchedOrder } from './kaspiposSync'
import {
  BOOT_RESYNCS_MS, SYNC_EVERY_MS, gameQueueMayMatch, invoiceUnchanged, markOpenWorkDirty, noteGameDelivery, openWorkSyncDue,
  pollGameDeliveries, rememberInvoice, resetOpenWork, syncOpenWork, watchedPaidOpen, watchedUnpaid, type OpenWorkSnapshot, type WatchedOrder,
} from './openWork'
import {
  claimPending, confirmDelivery, createOrder, ensureSchema, kaspiOrdersToSync, kaspiposPaidUndelivered, markPaid, openGameNicks,
  setProviderRef, type Db, type PendingDelivery,
} from './orders'

const fakeDb = {} as Db
const empty: OpenWorkSnapshot = { gameNicks: [], unpaid: [], paidOpen: [] }
const line: PendingDelivery = { id: '00000000-0000-4000-8000-000000000001', nick: 'Notch', command: 'x' }

beforeEach(() => resetOpenWork())

describe('game delivery poll right after a start (deploy overlap)', () => {
  const T0 = 1_800_000_000_000
  const WINDOW = BOOT_RESYNCS_MS[BOOT_RESYNCS_MS.length - 1]!

  it('reads the DB on every poll during the overlap window, then relies on the set', async () => {
    const getDb = vi.fn(async () => fakeDb)
    const claim = vi.fn(async () => [])
    const list = vi.fn(async () => [])
    // старый процесс ещё может принимать оплаты, о которых этот не узнает
    for (let i = 0; i < 3; i++) await pollGameDeliveries(getDb, claim, list, 20, ['Notch'], T0 + i * 5_000)
    expect(getDb).toHaveBeenCalledTimes(3)
    await pollGameDeliveries(getDb, claim, list, 20, ['Notch'], T0 + WINDOW - 1)
    expect(getDb).toHaveBeenCalledTimes(4)
    await pollGameDeliveries(getDb, claim, list, 20, ['Notch'], T0 + WINDOW)
    expect(getDb).toHaveBeenCalledTimes(4)
  })
})

describe('game delivery poll (no DB while nobody online has open lines)', () => {
  // окно перекрытия процессов уже прошло
  beforeEach(() => { openWorkSyncDue(0) })

  it('a late answer of an older read does not overwrite a newer one', async () => {
    const getDb = vi.fn(async () => fakeDb)
    let releaseOld!: (nicks: string[]) => void
    const oldRead = new Promise<string[]>((resolve) => { releaseOld = resolve })
    // опрос A прочитал «пусто», но его ответ задержался
    const a = pollGameDeliveries(getDb, async () => [], () => oldRead, 20, ['Alex'])
    await new Promise((r) => setTimeout(r, 0))
    // тем временем заказ Notch оплачен в обход этого процесса, и опрос B уже видит его
    await pollGameDeliveries(getDb, async () => [], async () => ['notch'], 20, ['Alex'])
    expect(gameQueueMayMatch(['Notch'])).toBe(true)
    releaseOld([])
    await a
    expect(gameQueueMayMatch(['Notch'])).toBe(true)
  })

  it('claimed lines reach the plugin even if re-reading the set fails', async () => {
    noteGameDelivery('Notch')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rows = await pollGameDeliveries(async () => fakeDb, async () => [line], async () => { throw new Error('db hiccup') }, 20, ['Notch'])
    expect(rows).toEqual([line])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    // множество не тронуто — следующий опрос снова пойдёт в базу
    expect(gameQueueMayMatch(['Notch'])).toBe(true)
  })

  it('after a start the first poll reads the DB; with no open lines later polls do not', async () => {
    const getDb = vi.fn(async () => fakeDb)
    const claim = vi.fn(async () => [])
    const list = vi.fn(async () => [])
    expect(await pollGameDeliveries(getDb, claim, list, 20, ['Notch', 'Alex'])).toEqual([])
    expect(getDb).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 5; i++) expect(await pollGameDeliveries(getDb, claim, list, 20, ['Notch', 'Alex'])).toEqual([])
    expect(getDb).toHaveBeenCalledTimes(1)
    expect(claim).toHaveBeenCalledTimes(1)
  })

  it('an empty online list never reads the DB, even right after a start', async () => {
    const getDb = vi.fn(async () => fakeDb)
    expect(await pollGameDeliveries(getDb, vi.fn(), vi.fn(), 20, [])).toEqual([])
    expect(getDb).not.toHaveBeenCalled()
  })

  it('a paid nick is polled only while that player is online (any letter case), until the line is closed', async () => {
    const getDb = vi.fn(async () => fakeDb)
    let open: string[] = []
    const claim = vi.fn(async () => (open.length ? [line] : []))
    const list = vi.fn(async () => open)
    await pollGameDeliveries(getDb, claim, list, 20, ['Alex'])            // старт → пусто
    noteGameDelivery('Notch')
    open = ['notch']
    // покупатель не в сети — база не нужна
    expect(await pollGameDeliveries(getDb, claim, list, 20, ['Alex', 'Steve'])).toEqual([])
    expect(getDb).toHaveBeenCalledTimes(1)
    // зашёл — строка выдана; пока она claimed, опрос продолжает ходить в базу
    expect(await pollGameDeliveries(getDb, claim, list, 20, ['Alex', 'NOTCH'])).toEqual([line])
    expect(getDb).toHaveBeenCalledTimes(2)
    // подтверждена — ник ушёл из множества на следующем опросе, дальше тишина
    open = []
    await pollGameDeliveries(getDb, claim, list, 20, ['Alex', 'NOTCH'])
    expect(gameQueueMayMatch(['NOTCH'])).toBe(false)
    await pollGameDeliveries(getDb, claim, list, 20, ['Alex', 'NOTCH'])
    expect(getDb).toHaveBeenCalledTimes(3)
  })

  it('a payment committed while a poll is reading does not get lost', async () => {
    const getDb = vi.fn(async () => fakeDb)
    await pollGameDeliveries(getDb, async () => [], async () => [], 20, ['Alex'])
    // опрос Alex-а уже прочитал «открытых ников нет», а в это время оплатился заказ Notch
    noteGameDelivery('Alex')
    await pollGameDeliveries(getDb, async () => [], async () => { noteGameDelivery('Notch'); return [] }, 20, ['Alex'])
    expect(gameQueueMayMatch(['Notch'])).toBe(true)
  })

  it('a DB error keeps the set as it was (next poll retries)', async () => {
    await pollGameDeliveries(async () => fakeDb, async () => [], async () => [], 20, ['Alex'])
    noteGameDelivery('Notch')
    const claim = vi.fn(async () => { throw new Error('db down') })
    await expect(pollGameDeliveries(async () => fakeDb, claim, async () => [], 20, ['Notch'])).rejects.toThrow('db down')
    expect(gameQueueMayMatch(['Notch'])).toBe(true)
  })
})

describe('full sync schedule', () => {
  const T0 = 1_800_000_000_000

  it('is due at start, then only when dirty, hourly, and twice after boot', async () => {
    expect(openWorkSyncDue(T0)).toBe(true)
    await syncOpenWork(T0, async () => empty)
    expect(openWorkSyncDue(T0 + 30_000)).toBe(false)
    // перекрытие процессов при деплое: два повторных чтения
    expect(openWorkSyncDue(T0 + BOOT_RESYNCS_MS[0]!)).toBe(true)
    await syncOpenWork(T0 + BOOT_RESYNCS_MS[0]!, async () => empty)
    expect(openWorkSyncDue(T0 + BOOT_RESYNCS_MS[0]! + 30_000)).toBe(false)
    expect(openWorkSyncDue(T0 + BOOT_RESYNCS_MS[1]!)).toBe(true)
    await syncOpenWork(T0 + BOOT_RESYNCS_MS[1]!, async () => empty)
    // дальше — тишина до часа
    const last = T0 + BOOT_RESYNCS_MS[1]!
    expect(openWorkSyncDue(last + SYNC_EVERY_MS - 1)).toBe(false)
    expect(openWorkSyncDue(last + SYNC_EVERY_MS)).toBe(true)
    await syncOpenWork(last + SYNC_EVERY_MS, async () => empty)
    expect(openWorkSyncDue(last + SYNC_EVERY_MS + 30_000)).toBe(false)
    markOpenWorkDirty()
    expect(openWorkSyncDue(last + SYNC_EVERY_MS + 30_000)).toBe(true)
  })

  it('a change made while the snapshot is being read triggers one more sync', async () => {
    await syncOpenWork(T0, async () => { markOpenWorkDirty(); return empty })
    expect(openWorkSyncDue(T0 + 1)).toBe(true)
    await syncOpenWork(T0 + 1, async () => empty)
    expect(openWorkSyncDue(T0 + 2)).toBe(false)
  })

  it('a failed read changes nothing and stays due', async () => {
    const o: WatchedOrder = { invId: 5, providerRef: '1', providerStatus: 'pending', createdAtMs: T0, qrExpiresAtMs: null }
    await syncOpenWork(T0, async () => ({ gameNicks: ['notch'], unpaid: [o], paidOpen: [] }))
    markOpenWorkDirty()
    await expect(syncOpenWork(T0 + 1, async () => { throw new Error('db down') })).rejects.toThrow('db down')
    expect(watchedUnpaid()).toEqual([o])
    expect(gameQueueMayMatch(['Notch'])).toBe(true)
    expect(openWorkSyncDue(T0 + 2)).toBe(true)
  })

  it('keeps applied signatures of orders still on the lists and forgets the rest', async () => {
    const o: WatchedOrder = { invId: 5, providerRef: '1', providerStatus: 'pending', createdAtMs: T0, qrExpiresAtMs: null }
    await syncOpenWork(T0, async () => ({ gameNicks: [], unpaid: [o], paidOpen: [] }))
    rememberInvoice(5, '1|paid|Processed|500|0')
    // заказ оплачен: ушёл из неоплаченных в «оплачен, не выдан» — подпись та же, в базу идти не нужно
    await syncOpenWork(T0 + 1, async () => ({ gameNicks: ['notch'], unpaid: [], paidOpen: [{ invId: 5, providerRef: '1' }] }))
    expect(invoiceUnchanged(5, '1|paid|Processed|500|0')).toBe(true)
    expect(watchedPaidOpen()).toEqual([{ invId: 5, providerRef: '1' }])
    await syncOpenWork(T0 + 2, async () => empty)
    expect(invoiceUnchanged(5, '1|paid|Processed|500|0')).toBe(false)
  })
})

// ─── на настоящем Postgres (PGlite) ───

function pgliteDb(pg: PGlite): Db {
  const wrap = (run: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>): Db => ({
    query: async <T>(text: string, params?: unknown[]) => (await run(text, params)).rows as T[],
    tx: <T>(fn: (q: Db) => Promise<T>) => pg.transaction((t) => fn(wrap((x, p) => t.query(x, p)))) as Promise<T>,
  })
  return wrap((x, p) => pg.query(x, p))
}

const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const cfg: KaspiPosConfig = {
  deviceId: 'DEV', installId: 'INST', privateKey: key.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  tokenSn: 'TSN12345', secretHex: '0123456789abcdef0123456789abcdef', profileId: '1000001', appVersion: '26.0921', appBuild: '1115',
  baseUrl: 'https://kaspi.test',
}
const opts = { allowTestDelivery: false }
const invoice = (over: Partial<KaspiInvoice> = {}): KaspiInvoice => ({ id: 777, ref: '777', rawStatus: 'Processed', status: 'paid', amountKzt: 500, returnedKzt: 0, ...over })

describe('with a real database', () => {
  let db: Db
  let getDb: ReturnType<typeof vi.fn<() => Promise<Db>>>
  beforeEach(async () => {
    db = pgliteDb(new PGlite())
    await ensureSchema(db)
    getDb = vi.fn(async () => db)
    openWorkSyncDue(0)                                                 // окно перекрытия процессов уже прошло
  })

  async function kaspiOrder(nick = 'Notch', ref: string | null = '777') {
    const v = validateCheckout(nick, [{ slug: 'claws-100', qty: 1 }])
    if (!v.ok) throw new Error(v.message)
    const o = await createOrder(db, v.nick, v.lines, v.total, false, 'kaspipos', 'h1')
    if (ref) await setProviderRef(db, o.invId, ref, 'pending')
    return { ...o, total: v.total }
  }
  const snapshot = async (): Promise<OpenWorkSnapshot> => ({
    gameNicks: await openGameNicks(db),
    unpaid: (await kaspiOrdersToSync(db)).map((o) => ({ invId: o.invId, providerRef: o.providerRef, providerStatus: o.providerStatus, createdAtMs: Date.now() - o.ageSeconds * 1000, qrExpiresAtMs: o.qrExpiresAtMs })),
    paidOpen: await kaspiposPaidUndelivered(db),
  })

  it('markPaid puts the nick on the poll set and asks for a re-read; a confirmed line leaves the set', async () => {
    await syncOpenWork(Date.now(), snapshot)
    const o = await kaspiOrder('Notch')
    expect(gameQueueMayMatch(['notch'])).toBe(false)
    expect(await markPaid(db, o.invId, String(o.total), {}, { provider: 'kaspipos' })).toBe('paid')
    expect(gameQueueMayMatch(['notch'])).toBe(true)
    expect(openWorkSyncDue(Date.now())).toBe(true)
    expect(await openGameNicks(db)).toEqual(['notch'])

    const [got] = await pollGameDeliveries(getDb, claimPending, openGameNicks, 20, ['NOTCH'])
    expect(got!.nick).toBe('Notch')
    await syncOpenWork(Date.now(), snapshot)
    expect(openWorkSyncDue(Date.now())).toBe(false)
    expect(await confirmDelivery(db, got!.id, true, null)).toBe(true)
    expect(openWorkSyncDue(Date.now())).toBe(true)                      // строка закрыта → перечитать
    await pollGameDeliveries(getDb, claimPending, openGameNicks, 20, ['NOTCH'])
    expect(gameQueueMayMatch(['notch'])).toBe(false)
    expect(await openGameNicks(db)).toEqual([])
  })

  it('a paid test order (no delivery) does not put the nick on the poll set', async () => {
    await syncOpenWork(Date.now(), snapshot)
    const o = await kaspiOrder('Notch')
    expect(await markPaid(db, o.invId, String(o.total), {}, { provider: 'kaspipos', isTest: true })).toBe('paid_test')
    expect(gameQueueMayMatch(['notch'])).toBe(false)
    expect(openWorkSyncDue(Date.now())).toBe(true)
  })

  it('an unchanged Kaspi answer never touches the DB; a changed one is applied once', async () => {
    const o = await kaspiOrder()
    // счёт ждёт оплату: первое наблюдение записывается, повторы — без базы
    const pending = invoice({ status: 'pending', rawStatus: 'RemotePaymentCreated', amountKzt: o.total })
    expect(await applyIfChanged(getDb, o.invId, pending, opts)).toBe('status_saved')
    expect(getDb).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 5; i++) expect(await applyIfChanged(getDb, o.invId, pending, opts)).toBe('unchanged')
    expect(getDb).toHaveBeenCalledTimes(1)
    // оплатили
    const paid = invoice({ amountKzt: o.total })
    expect(await applyIfChanged(getDb, o.invId, paid, opts)).toBe('paid')
    expect(await applyIfChanged(getDb, o.invId, paid, opts)).toBe('unchanged')
    expect(getDb).toHaveBeenCalledTimes(2)
    // владелец вернул деньги — подпись меняется (returnedKzt), невыданное снимается
    expect(await applyIfChanged(getDb, o.invId, invoice({ amountKzt: o.total, returnedKzt: o.total }), opts)).toBe('refunded')
    expect((await db.query<{ status: string }>('SELECT status FROM deliveries WHERE inv_id = $1', [o.invId]))[0]!.status).toBe('failed')
    expect(invoiceSignature(paid)).not.toBe(invoiceSignature(invoice({ amountKzt: o.total, returnedKzt: o.total })))
  })

  it('a DB failure while applying is retried on the next tick (signature not remembered)', async () => {
    const o = await kaspiOrder()
    const paid = invoice({ amountKzt: o.total })
    const down = vi.fn(async (): Promise<Db> => { throw new Error('db down') })
    await expect(applyIfChanged(down, o.invId, paid, opts)).rejects.toThrow('db down')
    expect(await applyIfChanged(getDb, o.invId, paid, opts)).toBe('paid')
  })

  it('background sync of a watched order: Kaspi is asked every time, the DB only on a change', async () => {
    const o = await kaspiOrder()
    await syncOpenWork(Date.now(), snapshot)
    const watched = watchedUnpaid()[0]!
    expect(watched).toMatchObject({ invId: o.invId, providerRef: '777', providerStatus: 'pending' })
    let status = 'RemotePaymentCreated'
    let asked = 0
    const fetchFn: FetchFn = async () => {
      asked++
      return { status: 200, json: async () => ({ StatusCode: 0, Message: 'OK', Data: { Id: 777, Status: status, Amount: `${o.total} ₸`, TotalReturnsAmount: '0 ₸' } }) }
    }
    for (let i = 0; i < 4; i++) await syncWatchedOrder(getDb, cfg, fetchFn, watched, Date.now(), opts)
    expect(asked).toBe(4)
    expect(getDb).toHaveBeenCalledTimes(1)
    status = 'Processed'
    expect(await syncWatchedOrder(getDb, cfg, fetchFn, watched, Date.now(), opts)).toBe('paid')
    expect(getDb).toHaveBeenCalledTimes(2)
    // оплата → списки перечитаны: заказ ушёл из неоплаченных в «оплачен, не выдан», проверка возврата — без базы
    await syncOpenWork(Date.now(), snapshot)
    expect(watchedUnpaid()).toEqual([])
    expect(watchedPaidOpen()).toEqual([{ invId: o.invId, providerRef: '777' }])
    expect(await applyIfChanged(getDb, o.invId, invoice({ amountKzt: o.total }), opts)).toBe('unchanged')
    expect(getDb).toHaveBeenCalledTimes(2)
  })

  it('an invoice that never appeared is marked lost once, not on every tick', async () => {
    const o = await kaspiOrder('Notch', null)
    await syncOpenWork(Date.now(), snapshot)
    const watched = watchedUnpaid()[0]!
    const fetchFn: FetchFn = async () => ({ status: 200, json: async () => ({ StatusCode: 0, Message: 'OK', Data: { Operations: [], DailySets: [] } }) })
    const later = Date.now() + 700_000
    for (let i = 0; i < 3; i++) expect(await syncWatchedOrder(getDb, cfg, fetchFn, watched, later, opts)).toBe('not_found')
    expect(getDb).toHaveBeenCalledTimes(1)
    expect((await db.query<{ provider_status: string }>('SELECT provider_status FROM orders WHERE inv_id = $1', [o.invId]))[0]!.provider_status).toBe('lost')
  })
})
