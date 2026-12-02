/// Источник заказа (MC-023, этап 3): метка ?src= из ссылок в игре (mc), в Discord (ds) и на самом сайте (site).
/// Сайт запоминает первую метку до оформления (app/utils/source.ts — тот же белый список), checkout присылает её,
/// здесь она проверяется ещё раз и пишется в orders.source. Всё вне списка — null: колонка не засоряется мусором.
/// Без Nuxt auto-imports — тестируется обычным vitest (source.test.ts).

export const ORDER_SOURCES = ['mc', 'ds', 'site'] as const
export type OrderSource = (typeof ORDER_SOURCES)[number]
export const SOURCE_MAX_LENGTH = 16

export function normalizeSource(raw: unknown): OrderSource | null {
  if (typeof raw !== 'string' || raw.length > SOURCE_MAX_LENGTH) return null
  const v = raw.trim().toLowerCase()
  return (ORDER_SOURCES as readonly string[]).includes(v) ? (v as OrderSource) : null
}
