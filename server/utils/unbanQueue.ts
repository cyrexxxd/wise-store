/// Опрос очереди разбанов (GET /api/mc/unbans/pending от CATDeviceProxy каждые 15 с) — без похода в базу,
/// пока открытых разбанов нет (инцидент 2026-10-28: частые опросы будили Neon и сожгли квоту).
///
/// Флаг «есть открытые строки proxy» живёт в памяти процесса:
///   undefined — после старта не знаем: первый опрос один раз смотрит в базу;
///   true      — markPaid только что вставил строку proxy (после коммита) или в очереди ещё что-то есть;
///   false     — база ответила «пусто»: дальше опрос отвечает [] без базы, пока markPaid не поставит true.
/// Гонка «опрос не увидел свежую строку и сбросил флаг» исключена счётчиком: сброс — только если за время
/// опроса markPaid флаг не ставил.
/// Без Nuxt auto-imports — тестируется обычным vitest (unbanQueue.test.ts). Работает, пока процесс один
/// (Render — один инстанс); с несколькими процессами флаг нужно было бы хранить вне памяти.
import type { Db, PendingUnban } from './orders'

let open: boolean | undefined
let generation = 0

/// markPaid вставил строку для прокси (вызывать ПОСЛЕ коммита).
export function markProxyOpen(): void {
  open = true
  generation++
}

/// Нужно ли идти в базу за разбанами.
export function proxyQueueMaybeOpen(): boolean {
  return open !== false
}

/// Только для тестов: состояние как после перезапуска.
export function resetProxyQueue(): void {
  open = undefined
  generation = 0
}

type Claim = (db: Db, limit: number) => Promise<{ rows: PendingUnban[]; open: boolean }>

/// Партия разбанов для прокси. getDb вызывается, только если очередь может быть не пуста.
export async function pollUnbans(getDb: () => Promise<Db>, claim: Claim, limit: number): Promise<PendingUnban[]> {
  if (!proxyQueueMaybeOpen()) return []
  const gen = generation
  const r = await claim(await getDb(), limit)
  if (r.open) open = true
  else if (gen === generation) open = false
  return r.rows
}
