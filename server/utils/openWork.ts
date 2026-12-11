/// «Открытая работа» в памяти процесса — чтобы опросы и фоновая сверка не будили базу, когда делать нечего
/// (инциденты 2026-10-28 и 2026-11-19: Neon не засыпал ни на минуту и сжигал месячную квоту за две недели).
///
/// Что здесь лежит:
///   • ники с открытыми строками выдачи game — опрос WiseDelivery (каждые 5 с) идёт в базу, только если
///     кто-то из игроков в сети есть в этом множестве;
///   • неоплаченные заказы Kaspi и оплаченные с невыданными строками — сверка спрашивает Kaspi по этим спискам,
///     а в базу пишет, только когда ответ Kaspi изменился (подпись счёта).
///
/// База читается целиком (полная синхронизация), только когда: её ещё не читали; что-то изменилось в самом
/// процессе (markOpenWorkDirty — заказ создан, оплачен, строка подтверждена: база в этот момент и так не спит);
/// прошёл час (страховка от правок в обход процесса); через 2 и 10 минут после старта (при деплое Render
/// старый процесс ещё принимает оплаты, пока новый уже прочитал списки).
///
/// Счётчики поколений — против гонки «прочитали снимок, а пока читали, пришла оплата»: снимок не затирает то,
/// что отметили после начала чтения. Без Nuxt auto-imports — тестируется обычным vitest (openWork.test.ts).
/// Работает, пока процесс один (Render — один инстанс), как и unbanQueue.ts.
import type { Db, PendingDelivery } from './orders'

export interface WatchedOrder {
  invId: number
  providerRef: string | null
  providerStatus: string | null
  createdAtMs: number
  /** Срок QR (мс эпохи); у счетов по номеру null. */
  qrExpiresAtMs: number | null
}

export interface PaidOpenOrder {
  invId: number
  providerRef: string
}

export interface OpenWorkSnapshot {
  gameNicks: readonly string[]
  unpaid: WatchedOrder[]
  paidOpen: PaidOpenOrder[]
}

export const SYNC_EVERY_MS = 60 * 60_000
/// Повторные чтения после старта: старый процесс Render доживает секунды после запуска нового, второе чтение — запас.
export const BOOT_RESYNCS_MS: readonly number[] = [2 * 60_000, 10 * 60_000]

let gameNicks: Set<string> | undefined
let gameGen = 0
let gameReadSeq = 0
let gameAppliedSeq = 0
let unpaid: WatchedOrder[] = []
let paidOpen: PaidOpenOrder[] = []
const signatures = new Map<number, string>()
let dirtyGen = 0
let syncedGen = -1
let lastSyncMs: number | undefined
let bootMs: number | undefined
let bootResyncs = 0

/// В базе что-то изменилось руками этого процесса — списки перечитать на ближайшем тике сверки.
export function markOpenWorkDirty(): void {
  dirtyGen++
}

/// markPaid создал строки выдачи game для ника (вызывать ПОСЛЕ коммита).
export function noteGameDelivery(nick: string): void {
  gameGen++
  gameNicks?.add(nick.toLowerCase())
}

/// Может ли в базе быть выдача для кого-то из игроков в сети. Пока множество не прочитано — может.
export function gameQueueMayMatch(online: readonly string[]): boolean {
  if (!gameNicks) return true
  return online.some((n) => gameNicks!.has(n.toLowerCase()))
}

/// Окно после старта, пока мог жить старый процесс (деплой Render): его оплаты этот процесс не видит,
/// поэтому по множеству в памяти опрос в это время не отсекается.
function inBootWindow(nowMs: number): boolean {
  bootMs ??= nowMs
  return nowMs - bootMs < BOOT_RESYNCS_MS[BOOT_RESYNCS_MS.length - 1]!
}

/// Чтение множества ников началось: номер чтения и поколение оплат на этот момент.
function beginGameRead(): { seq: number; gen: number } {
  return { seq: ++gameReadSeq, gen: gameGen }
}

function applyGameNicks(nicks: readonly string[], read: { seq: number; gen: number }): void {
  // за время чтения пришла оплата — снимок мог её не увидеть: оставляем прежнее множество (ник в нём уже есть)
  if (read.gen !== gameGen) return
  // чтения идут параллельно (опросы каждые 5 с и синхронизация): запоздавший ответ не затирает более свежий
  if (read.seq < gameAppliedSeq) return
  gameAppliedSeq = read.seq
  gameNicks = new Set(nicks.map((n) => n.toLowerCase()))
}

type Claim = (db: Db, limit: number, online: readonly string[]) => Promise<PendingDelivery[]>

/// Партия выдачи для WiseDelivery. getDb вызывается, только если у кого-то из игроков в сети есть открытые строки;
/// после захвата тем же заходом перечитывается множество ников (строки подтверждены — ник из него уходит).
/// Сбой этого перечитывания ответ не роняет: строки уже захвачены (claimed) и должны дойти до плагина.
export async function pollGameDeliveries(getDb: () => Promise<Db>, claim: Claim, listNicks: (db: Db) => Promise<string[]>,
  limit: number, online: readonly string[], nowMs: number = Date.now()): Promise<PendingDelivery[]> {
  if (!online.length) return []
  if (!inBootWindow(nowMs) && !gameQueueMayMatch(online)) return []
  const db = await getDb()
  const rows = await claim(db, limit, online)
  // чтение множества начинается ПОСЛЕ захвата: оно видит и подтверждения, и оплаты, пришедшие за время захвата
  const read = beginGameRead()
  try {
    applyGameNicks(await listNicks(db), read)
  } catch (error) {
    console.warn('[delivery] множество ников с открытой выдачей не перечитано', error instanceof Error ? error.message : error)
  }
  return rows
}

/// Пора ли читать списки из базы.
export function openWorkSyncDue(nowMs: number): boolean {
  bootMs ??= nowMs
  if (lastSyncMs === undefined || syncedGen !== dirtyGen) return true
  if (nowMs - lastSyncMs >= SYNC_EVERY_MS) return true
  const next = BOOT_RESYNCS_MS[bootResyncs]
  return next !== undefined && nowMs - bootMs >= next
}

/// Полная синхронизация: load читает базу. Ошибка load оставляет всё как было — следующий тик повторит.
export async function syncOpenWork(nowMs: number, load: () => Promise<OpenWorkSnapshot>): Promise<void> {
  bootMs ??= nowMs
  const dirtyAtRead = dirtyGen
  const gameRead = beginGameRead()
  const snap = await load()
  unpaid = snap.unpaid
  paidOpen = snap.paidOpen
  const alive = new Set([...unpaid, ...paidOpen].map((o) => o.invId))
  for (const id of signatures.keys()) if (!alive.has(id)) signatures.delete(id)
  applyGameNicks(snap.gameNicks, gameRead)
  // отметку dirty, поставленную за время чтения, не снимаем — следующий тик перечитает
  syncedGen = dirtyAtRead
  lastSyncMs = nowMs
  while (BOOT_RESYNCS_MS[bootResyncs] !== undefined && nowMs - bootMs >= BOOT_RESYNCS_MS[bootResyncs]!) bootResyncs++
}

export function watchedUnpaid(): readonly WatchedOrder[] {
  return unpaid
}

export function watchedPaidOpen(): readonly PaidOpenOrder[] {
  return paidOpen
}

/// Ответ Kaspi по заказу тот же, что уже применён к базе, — идти в базу незачем.
export function invoiceUnchanged(invId: number, signature: string): boolean {
  return signatures.get(invId) === signature
}

/// Ответ Kaspi применён к базе (вызывать только после успешного применения).
export function rememberInvoice(invId: number, signature: string): void {
  signatures.set(invId, signature)
}

/// Только для тестов: состояние как после перезапуска.
export function resetOpenWork(): void {
  gameNicks = undefined
  gameGen = 0
  gameReadSeq = 0
  gameAppliedSeq = 0
  unpaid = []
  paidOpen = []
  signatures.clear()
  dirtyGen = 0
  syncedGen = -1
  lastSyncMs = undefined
  bootMs = undefined
  bootResyncs = 0
}
