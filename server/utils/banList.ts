/// Список забаненных ников в памяти процесса — его присылает CATDeviceProxy (POST /api/mc/bans) раз в 60 с
/// и сразу после бана/разбана. В базу не пишется: проверка «ник забанен» при оформлении разбана не будит Neon.
/// После перезапуска список пуст и несвеж, пока прокси не пришлёт новый (≤ 60 с): оформление разбана в это время
/// честно отвечает «проверка временно недоступна», а не «не забанен».
/// Без Nuxt auto-imports — тестируется обычным vitest (banList.test.ts).

/// Список старше этого — несвежий: прокси молчит (упал, нет связи) — ему нельзя верить ни в «да», ни в «нет».
export const BAN_LIST_FRESH_MS = 180_000
/// Больше стольких ников в одном списке не принимаем (у CATIERS активных банов — сотни).
export const BAN_LIST_MAX = 20_000

let banned: ReadonlySet<string> = new Set()
let updatedAt: number | null = null

/// Заменить список целиком (ники — без учёта регистра).
export function setBanList(names: readonly string[], now = Date.now()): number {
  banned = new Set(names.map((n) => n.toLowerCase()))
  updatedAt = now
  return banned.size
}

export type NickBanState = 'banned' | 'not_banned' | 'unknown'

/// Забанен ли ник по последнему списку прокси. unknown — списка нет или он старше BAN_LIST_FRESH_MS.
export function nickBanState(nick: string, now = Date.now()): NickBanState {
  if (updatedAt === null || now - updatedAt >= BAN_LIST_FRESH_MS) return 'unknown'
  return banned.has(nick.toLowerCase()) ? 'banned' : 'not_banned'
}

/// Только для тестов: состояние как после перезапуска.
export function resetBanList(): void {
  banned = new Set()
  updatedAt = null
}
