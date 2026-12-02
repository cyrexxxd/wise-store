/// Корзина витрины — перенос store.js (раздел "корзина") с localStorage на Vue-реактивность.
/// Логика намеренно вынесена в чистые функции (add/change/remove/count/total, parse) —
/// они тестируются без Nuxt-окружения, как useProductsAdminApi.ts в админке.
/// Персистентность в localStorage подключается отдельным клиентским плагином
/// (app/plugins/cart-persist.client.ts), не здесь — сам композабл не трогает localStorage
/// напрямую, чтобы не падать при SSR.

export interface CartItem {
  slug: string
  name: string
  price: number
  icon: string
  qty: number
  /// не больше стольких штук (разбан — 1); нет — без ограничения на витрине (сервер всё равно проверит)
  maxQty?: number
  /// только отдельным заказом (разбан): вместе с другими товарами оформить нельзя
  solo?: boolean
  /// предупреждение до оплаты (роль Event, паки)
  warning?: string
  /// Когти за первую покупку на штуку — из каталога (только при включённом бонусе); итог решает сервер
  firstBonus?: number
}

// v2: цены в тенге и свои slug товаров (v1 — рубли и id EasyDonate, такие корзины не восстанавливаем)
export const CART_STORAGE_KEY = 'wise.cart.v2'
export const NICK_STORAGE_KEY = 'wise.nick.v1'

function isCartItem(value: unknown): value is CartItem {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.slug === 'string' &&
    typeof v.name === 'string' &&
    typeof v.price === 'number' &&
    typeof v.icon === 'string' &&
    typeof v.qty === 'number' &&
    v.qty > 0 &&
    (v.maxQty === undefined || (typeof v.maxQty === 'number' && v.maxQty > 0)) &&
    (v.solo === undefined || typeof v.solo === 'boolean') &&
    (v.warning === undefined || typeof v.warning === 'string') &&
    (v.firstBonus === undefined || (typeof v.firstBonus === 'number' && v.firstBonus >= 0))
  )
}

/// Количество в пределах лимита строки.
function capQty(item: Pick<CartItem, 'maxQty'>, qty: number): number {
  return item.maxQty === undefined ? qty : Math.min(qty, item.maxQty)
}

/// Разбор значения из localStorage. Испорченный/чужой JSON не должен ронять страницу —
/// корзина просто оказывается пустой, как и было в оригинальном store.js (try/catch → []).
export function parseCartItems(raw: string | null): CartItem[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isCartItem).map((i) => ({ ...i, qty: capQty(i, i.qty) })) : []
  } catch {
    return []
  }
}

/// Добавление товара: если slug уже в корзине — увеличиваем qty (не выше maxQty), иначе добавляем новую строку.
/// Возвращает новый массив (иммутабельно), не трогает items.
export function addCartItem(items: readonly CartItem[], item: Omit<CartItem, 'qty'>): CartItem[] {
  const existing = items.find((i) => i.slug === item.slug)
  if (existing) {
    return items.map((i) => (i.slug === item.slug ? { ...i, maxQty: item.maxQty, solo: item.solo, warning: item.warning, firstBonus: item.firstBonus, qty: capQty(item, i.qty + 1) } : i))
  }
  return [...items, { ...item, qty: 1 }]
}

/// +/- в модалке корзины. qty <= 0 после изменения — строка убирается целиком, как в
/// оригинальном store.js (`if (items[i].qty < 1) items.splice(i, 1)`).
export function changeCartItemQty(items: readonly CartItem[], slug: string, delta: number): CartItem[] {
  return items.map((i) => (i.slug === slug ? { ...i, qty: capQty(i, i.qty + delta) } : i)).filter((i) => i.qty > 0)
}

/// Товар «только отдельным заказом» лежит в корзине вместе с другими — текст для покупателя (тот же, что вернёт
/// сервер); null — конфликта нет.
export function soloConflict(items: readonly Pick<CartItem, 'name' | 'solo'>[]): string | null {
  const solo = items.find((i) => i.solo)
  return solo && items.length > 1 ? `${solo.name} оформляется отдельным заказом — уберите другие товары из корзины.` : null
}

/// Можно ли ещё прибавить штуку (кнопка «+» в корзине).
export function canIncreaseQty(item: Pick<CartItem, 'qty' | 'maxQty'>): boolean {
  return item.maxQty === undefined || item.qty < item.maxQty
}

export function removeCartItem(items: readonly CartItem[], slug: string): CartItem[] {
  return items.filter((i) => i.slug !== slug)
}

export function cartItemCount(items: readonly CartItem[]): number {
  return items.reduce((sum, i) => sum + i.qty, 0)
}

export function cartTotal(items: readonly CartItem[]): number {
  return items.reduce((sum, i) => sum + i.price * i.qty, 0)
}

/// Когти за первую покупку для показа в корзине: сумма значений с сервера (каталог) по количеству. Выдаст ли их
/// заказ, решает сервер — только если на этот ник ещё не было оплаченных заказов.
export function cartFirstBonus(items: readonly Pick<CartItem, 'qty' | 'firstBonus'>[]): number {
  return items.reduce((sum, i) => sum + (i.firstBonus ?? 0) * i.qty, 0)
}

// тот же формат ника, что проверяет сервер (NICK_RE в server/utils/catalog.ts)
const NICK_RE = /^[A-Za-z0-9_]{3,16}$/

/// Подарок: ник дарителя. null — всё в порядке (или это не подарок); иначе текст для покупателя — те же правила,
/// что на сервере, сервер проверит ещё раз.
export function giftError(gift: boolean, giver: string, recipient: string): string | null {
  if (!gift) return null
  const g = giver.trim()
  if (!NICK_RE.test(g)) return 'Ник дарителя — от 3 до 16 символов: латиница, цифры и _.'
  if (g.toLowerCase() === recipient.trim().toLowerCase()) return 'Это ваш же ник — для покупки себе снимите галочку «Это подарок».'
  return null
}

/// Промокод (WEB-005). Превью — ответ сервера (/api/promocodes/validate) для конкретного состава корзины:
/// сумма, скидка и итог считаются ТОЛЬКО сервером, здесь их лишь показывают. Оформление пересчитывает всё заново.
export interface PromoPreview {
  code: string
  subtotal: number
  discount: number
  total: number
  /// состав корзины, для которого посчитано превью (cartKey)
  cartKey: string
}

/// Отпечаток состава корзины: slug и количество, без порядка строк. Изменился — превью скидки устарело.
export function cartKey(items: readonly Pick<CartItem, 'slug' | 'qty'>[]): string {
  return items.map((i) => `${i.slug}:${i.qty}`).sort().join(',')
}

/// Ввод кода: без пробелов (в том числе внутри — код диктуют голосом) и верхним регистром, как хранит сервер.
export function normalizePromoInput(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase()
}

/// Превью, которое ещё можно показывать: посчитано для текущей корзины и того же кода, что в поле ввода.
/// Иначе null — корзина или код изменились, скидку надо проверить заново.
export function currentPromo(preview: PromoPreview | null, items: readonly Pick<CartItem, 'slug' | 'qty'>[], input: string): PromoPreview | null {
  if (!preview || !items.length) return null
  if (preview.cartKey !== cartKey(items) || preview.code !== normalizePromoInput(input)) return null
  return preview
}

/// Общее состояние корзины на всё приложение (useState — SSR-safe, per-request на сервере,
/// разделяемое между компонентами на клиенте). Ключи 'cart-*' устойчивы к HMR/повторным
/// вызовам композабла из разных компонентов — Nuxt переиспользует один и тот же стейт.
export function useCart() {
  const items = useState<CartItem[]>('cart-items', () => [])
  const nick = useState<string>('cart-nick', () => '')
  const isOpen = useState<boolean>('cart-open', () => false)
  // промокод не сохраняется в localStorage: превью действует только в этой сессии и для этой корзины
  const promoInput = useState<string>('cart-promo-input', () => '')
  const promoPreview = useState<PromoPreview | null>('cart-promo-preview', () => null)
  // подарок: галочка и ник дарителя — только на эту сессию, как и промокод (в localStorage не пишутся)
  const giftOn = useState<boolean>('cart-gift-on', () => false)
  const giftFrom = useState<string>('cart-gift-from', () => '')

  const count = computed(() => cartItemCount(items.value))
  const total = computed(() => cartTotal(items.value))
  const promo = computed(() => currentPromo(promoPreview.value, items.value, promoInput.value))
  /// к оплате с учётом подтверждённой сервером скидки (без промокода — сумма корзины)
  const payable = computed(() => promo.value?.total ?? total.value)

  function add(item: Omit<CartItem, 'qty'>) {
    items.value = addCartItem(items.value, item)
  }
  function changeQty(slug: string, delta: number) {
    items.value = changeCartItemQty(items.value, slug, delta)
  }
  function remove(slug: string) {
    items.value = removeCartItem(items.value, slug)
  }
  function open() {
    isOpen.value = true
  }
  function close() {
    isOpen.value = false
  }

  return { items, nick, isOpen, count, total, promoInput, promoPreview, promo, payable, giftOn, giftFrom, add, changeQty, remove, open, close }
}
