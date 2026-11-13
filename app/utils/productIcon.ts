/// Иконки витрины (роли, Когти, кейсы, ключи, разделы) — изометрические WebP в public/icons/shop
/// (WEB-004, исходники: Network/wise-store-icons). Предметы косметики — SVG из выгрузки CATCosmetics.
/// Имя иконки: «crown_cat» (иконка витрины) или «hat/farmer» (предмет: раздел/id).
const LEGACY_ICON: Record<string, string> = {
  // корзины, сохранённые до перехода на новые иконки, хранят старые имена
  shield: 'crown_cat',
  gem: 'claws_1',
  claw: 'claws_1',
  title: 'key_title',
  hat: 'hat/tubeteika',
  tubeteika: 'hat/tubeteika',
  wings: 'crate',
  pet: 'crate',
  sword: 'swordskin/catiers',
}

const SAFE = /^[a-z0-9_]+(\/[a-z0-9_]+)?$/

const SHOP_ICONS = new Set([
  'crown_cat', 'crown_wise', 'crown_premium',
  'claws_1', 'claws_2', 'claws_3', 'claws_4',
  'crate', 'crate_title', 'key_cosmetic', 'key_title',
  'cosmetics', 'play', 'community',
])

export function iconUrl(icon: string): string {
  const name = LEGACY_ICON[icon] ?? icon
  if (SHOP_ICONS.has(name)) return `/icons/shop/${name}.webp`
  return SAFE.test(name) ? `/icons/${name}.svg` : '/icons/shop/crate.webp'
}

/// Иконка предмета косметики по разделу и id.
export function itemIcon(type: string, id: string): string {
  return `${type}/${id}`
}
