/// Таблица привилегий ролей (страница /roles, как у Hypixel). Значение по роли: true — есть,
/// false — нет, строка — текст в ячейке. Строки должны совпадать с правами групп LuckPerms на сервере:
/// cat / wise / premium (наследование wise → cat, premium → wise).
/// Решения владельца 2026-09-28: киты 9 бесплатно / CAT 13 / Wise 15 / Premium 18 (PerPlayerKit kit-tiers);
/// тримы — все платные роли; легендарная косметика, /prefix, /suffix и цвет ника — с Wise (CATCosmetics:
/// cosmetics.legendary, cosmetics.prefix|suffix|namecolor); права ивентов — Premium; Когти 100/250/500 (catalog.ts).
export type RoleKey = 'cat' | 'wise' | 'premium'

export interface PerkRow {
  label: string
  values: Record<RoleKey, boolean | string>
}

/// Плоский список по значимости для покупателя (решение владельца 2026-11-12): сверху то, ради чего берут
/// роль, внизу — мелкие удобства. Без групп и подсказок; что даёт какая роль, видно по колонкам.
export const PERKS: PerkRow[] = [
  { label: 'Когти к каждой покупке роли', values: { cat: '+100', wise: '+250', premium: '+500' } },
  { label: 'Легендарная косметика', values: { cat: false, wise: true, premium: true } },
  { label: 'Косметика сервера', values: { cat: true, wise: true, premium: true } },
  { label: 'Свой префикс и суффикс', values: { cat: false, wise: true, premium: true } },
  { label: 'Цвет и градиент ника', values: { cat: false, wise: true, premium: true } },
  { label: 'Права ивентов', values: { cat: false, wise: false, premium: true } },
  { label: 'Наборы китов', values: { cat: '13', wise: '15', premium: '18' } },
  { label: 'Тег роли в чате и табе', values: { cat: 'CAT', wise: 'Wise', premium: 'Premium' } },
  { label: 'Тримы на броню', values: { cat: true, wise: true, premium: true } },
  { label: 'Создание клана', values: { cat: true, wise: true, premium: true } },
  { label: 'Скрыть ActionBar и Scoreboard', values: { cat: true, wise: true, premium: true } },
]
