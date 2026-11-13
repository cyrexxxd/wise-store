import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db, PendingUnban } from './orders'
import { markProxyOpen, pollUnbans, proxyQueueMaybeOpen, resetProxyQueue } from './unbanQueue'

const fakeDb = {} as Db
const row: PendingUnban = { id: '00000000-0000-4000-8000-000000000001', nick: 'Griefer' }

beforeEach(() => resetProxyQueue())

describe('unban poll flag (no DB while nothing is open)', () => {
  it('after a start the first poll asks the DB once; an empty answer stops further DB calls', async () => {
    const getDb = vi.fn(async () => fakeDb)
    const claim = vi.fn(async () => ({ rows: [], open: false }))
    expect(proxyQueueMaybeOpen()).toBe(true)
    expect(await pollUnbans(getDb, claim, 10)).toEqual([])
    expect(getDb).toHaveBeenCalledTimes(1)
    expect(claim).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 5; i++) expect(await pollUnbans(getDb, claim, 10)).toEqual([])
    expect(getDb).toHaveBeenCalledTimes(1)
    expect(claim).toHaveBeenCalledTimes(1)
  })

  it('markPaid with a proxy line re-opens the queue; it closes again once drained', async () => {
    const getDb = vi.fn(async () => fakeDb)
    const answers = [{ rows: [], open: false }, { rows: [row], open: true }, { rows: [], open: true }, { rows: [], open: false }]
    const claim = vi.fn(async () => answers.shift()!)
    await pollUnbans(getDb, claim, 10)                 // старт → пусто → закрыто
    expect(proxyQueueMaybeOpen()).toBe(false)
    markProxyOpen()
    expect(await pollUnbans(getDb, claim, 10)).toEqual([row])
    // строка у прокси (claimed, ждёт confirm) — очередь ещё открыта
    expect(await pollUnbans(getDb, claim, 10)).toEqual([])
    expect(proxyQueueMaybeOpen()).toBe(true)
    // подтверждена — пусто, закрыто; дальше без базы
    await pollUnbans(getDb, claim, 10)
    expect(proxyQueueMaybeOpen()).toBe(false)
    await pollUnbans(getDb, claim, 10)
    expect(claim).toHaveBeenCalledTimes(4)
  })

  it('a payment committed while a poll is running does not get lost (no reset over a newer markProxyOpen)', async () => {
    const getDb = vi.fn(async () => fakeDb)
    // опрос уже прочитал «пусто», а в это время markPaid закоммитил строку и поставил флаг
    const claim = vi.fn(async () => {
      markProxyOpen()
      return { rows: [], open: false }
    })
    await pollUnbans(getDb, claim, 10)
    expect(proxyQueueMaybeOpen()).toBe(true)
  })

  it('a DB error keeps the flag as it was (next poll retries)', async () => {
    markProxyOpen()
    const claim = vi.fn(async () => { throw new Error('db down') })
    await expect(pollUnbans(async () => fakeDb, claim, 10)).rejects.toThrow('db down')
    expect(proxyQueueMaybeOpen()).toBe(true)
  })
})
