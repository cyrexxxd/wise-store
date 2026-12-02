/// Источник покупателя (MC-023, этап 3): ?src=mc — ссылка из игры, ?src=ds — из Discord, ?src=site — с самого сайта.
/// Запоминается в localStorage до оформления заказа; выигрывает ПЕРВАЯ метка (переход из Discord после ссылки из игры
/// источник не меняет). После оформления метка стирается — следующий заказ считается заново.
/// Белый список — тот же, что в server/utils/source.ts: сервер проверяет ещё раз и пишет только его значения.

export const SOURCE_STORAGE_KEY = 'wise.src.v1'
const SOURCES = ['mc', 'ds', 'site'] as const
const MAX_LENGTH = 16

/// Метка из адреса: только из белого списка, длина до 16, иначе null.
export function parseSource(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw
  if (typeof v !== 'string' || v.length > MAX_LENGTH) return null
  const s = v.trim().toLowerCase()
  return (SOURCES as readonly string[]).includes(s) ? s : null
}

/// Что сохранить: уже сохранённая метка (если валидна) выигрывает, иначе новая.
export function pickSource(stored: string | null, incoming: unknown): string | null {
  return parseSource(stored) ?? parseSource(incoming)
}

/// Сохранённая метка для оформления; null — нет или localStorage недоступен.
export function readStoredSource(): string | null {
  try {
    return parseSource(localStorage.getItem(SOURCE_STORAGE_KEY))
  } catch {
    return null
  }
}

export function clearStoredSource(): void {
  try {
    localStorage.removeItem(SOURCE_STORAGE_KEY)
  } catch {
    // приватный режим — ничего не храним, стирать нечего
  }
}
