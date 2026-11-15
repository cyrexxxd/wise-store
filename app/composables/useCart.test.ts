import { describe, expect, it } from 'vitest'
import {
  addCartItem,
  canIncreaseQty,
  cartItemCount,
  cartKey,
  cartTotal,
  changeCartItemQty,
  currentPromo,
  normalizePromoInput,
  parseCartItems,
  removeCartItem,
  soloConflict,
  type CartItem,
  type PromoPreview,
} from './useCart'

function makeItem(overrides: Partial<CartItem> = {}): CartItem {
  return { slug: 'title-recruit', name: 'Титул Recruit', price: 490, icon: 'title', qty: 1, ...overrides }
}

describe('parseCartItems', () => {
  it('returns an empty array for null (nothing stored yet)', () => {
    expect(parseCartItems(null)).toEqual([])
  })

  it('returns an empty array for malformed JSON instead of throwing', () => {
    expect(parseCartItems('{not json')).toEqual([])
  })

  it('returns an empty array when the stored value is not an array', () => {
    expect(parseCartItems('{"slug":"x"}')).toEqual([])
  })

  it('drops entries that do not look like a cart item', () => {
    const raw = JSON.stringify([makeItem(), { slug: 'bad' }, 'not-an-item'])
    expect(parseCartItems(raw)).toEqual([makeItem()])
  })

  it('drops items with a non-positive quantity', () => {
    const raw = JSON.stringify([makeItem({ qty: 0 })])
    expect(parseCartItems(raw)).toEqual([])
  })

  it('parses a valid saved cart back into items', () => {
    const items = [makeItem(), makeItem({ slug: 'cosmetic-hat', name: 'Шляпа фермера', price: 690, icon: 'hat' })]
    expect(parseCartItems(JSON.stringify(items))).toEqual(items)
  })
})

describe('addCartItem', () => {
  it('adds a new item with qty 1', () => {
    expect(addCartItem([], { slug: 'a', name: 'A', price: 100, icon: 'gem' })).toEqual([
      { slug: 'a', name: 'A', price: 100, icon: 'gem', qty: 1 },
    ])
  })

  it('increments qty instead of duplicating an existing slug', () => {
    const items = [makeItem({ qty: 2 })]
    const result = addCartItem(items, { slug: 'title-recruit', name: 'Титул Recruit', price: 490, icon: 'title' })
    expect(result).toEqual([makeItem({ qty: 3 })])
  })

  it('does not mutate the input array', () => {
    const items = [makeItem()]
    const snapshot = [...items]
    addCartItem(items, { slug: 'other', name: 'Other', price: 1, icon: 'gem' })
    expect(items).toEqual(snapshot)
  })
})

describe('changeCartItemQty', () => {
  it('increases quantity by delta', () => {
    expect(changeCartItemQty([makeItem({ qty: 1 })], 'title-recruit', 1)).toEqual([makeItem({ qty: 2 })])
  })

  it('decreases quantity by delta', () => {
    expect(changeCartItemQty([makeItem({ qty: 2 })], 'title-recruit', -1)).toEqual([makeItem({ qty: 1 })])
  })

  it('removes the line entirely once qty drops to zero or below', () => {
    expect(changeCartItemQty([makeItem({ qty: 1 })], 'title-recruit', -1)).toEqual([])
  })

  it('leaves other lines untouched', () => {
    const items = [makeItem(), makeItem({ slug: 'other', qty: 5 })]
    const result = changeCartItemQty(items, 'title-recruit', 1)
    expect(result.find((i) => i.slug === 'other')).toEqual({ ...makeItem({ slug: 'other', qty: 5 }) })
  })
})

describe('removeCartItem', () => {
  it('removes the matching line', () => {
    expect(removeCartItem([makeItem()], 'title-recruit')).toEqual([])
  })

  it('leaves the array unchanged when the slug is not present', () => {
    const items = [makeItem()]
    expect(removeCartItem(items, 'nope')).toEqual(items)
  })
})

describe('cartItemCount', () => {
  it('sums quantities across all lines', () => {
    expect(cartItemCount([makeItem({ qty: 2 }), makeItem({ slug: 'b', qty: 3 })])).toBe(5)
  })

  it('is zero for an empty cart', () => {
    expect(cartItemCount([])).toBe(0)
  })
})

describe('cartTotal', () => {
  it('sums price * qty across all lines', () => {
    expect(cartTotal([makeItem({ price: 100, qty: 2 }), makeItem({ slug: 'b', price: 50, qty: 3 })])).toBe(350)
  })

  it('is zero for an empty cart', () => {
    expect(cartTotal([])).toBe(0)
  })
})

describe('promo code in the cart (WEB-005)', () => {
  const items = [makeItem({ slug: 'role-cat', qty: 1 }), makeItem({ slug: 'claws-100', qty: 2 })]
  const preview: PromoPreview = { code: 'SALE10', subtotal: 2599, discount: 260, total: 2339, cartKey: cartKey(items) }

  it('cart key depends on slugs and quantities, not on line order', () => {
    expect(cartKey(items)).toBe(cartKey([...items].reverse()))
    expect(cartKey(items)).not.toBe(cartKey(changeCartItemQty(items, 'claws-100', 1)))
    expect(cartKey([])).toBe('')
  })

  it('normalizes typed codes: no spaces, upper case', () => {
    expect(normalizePromoInput(' sale 10 ')).toBe('SALE10')
    expect(normalizePromoInput('')).toBe('')
  })

  it('a preview is shown only for the same cart and the same code', () => {
    expect(currentPromo(preview, items, 'sale10')).toBe(preview)
    expect(currentPromo(preview, [...items].reverse(), 'SALE10')).toBe(preview)
    // корзина изменилась — скидка сброшена до новой проверки сервером
    expect(currentPromo(preview, changeCartItemQty(items, 'role-cat', 1), 'SALE10')).toBeNull()
    expect(currentPromo(preview, removeCartItem(items, 'claws-100'), 'SALE10')).toBeNull()
    expect(currentPromo(preview, [], 'SALE10')).toBeNull()
    // код в поле изменили или стёрли
    expect(currentPromo(preview, items, 'SALE20')).toBeNull()
    expect(currentPromo(preview, items, '')).toBeNull()
    expect(currentPromo(null, items, 'SALE10')).toBeNull()
  })
})

describe('per-item quantity limit (unban: 1 per order)', () => {
  const unban = { slug: 'unban', name: 'Разбан', price: 1200, icon: 'key_cosmetic', maxQty: 1 }

  it('adding the unban twice keeps one', () => {
    const once = addCartItem([], unban)
    expect(addCartItem(once, unban)).toEqual([{ ...unban, qty: 1 }])
  })

  it('"+" does not go above the limit, "−" still removes the line', () => {
    const items = addCartItem([], unban)
    expect(changeCartItemQty(items, 'unban', 1)).toEqual([{ ...unban, qty: 1 }])
    expect(canIncreaseQty(items[0]!)).toBe(false)
    expect(changeCartItemQty(items, 'unban', -1)).toEqual([])
  })

  it('items without a limit behave as before', () => {
    const claws = { slug: 'claws-100', name: '100 Когтей', price: 500, icon: 'claws_1' }
    const items = addCartItem(addCartItem([], claws), claws)
    expect(items[0]!.qty).toBe(2)
    expect(canIncreaseQty(items[0]!)).toBe(true)
  })

  it('a saved cart with a too large quantity is capped on restore', () => {
    expect(parseCartItems(JSON.stringify([{ ...unban, qty: 3 }]))).toEqual([{ ...unban, qty: 1 }])
    expect(parseCartItems(JSON.stringify([{ ...unban, qty: 1, maxQty: 'x' }]))).toEqual([])
  })
})

describe('unban is a separate order', () => {
  const unban = { slug: 'unban', name: 'Разбан', price: 1200, icon: 'key_cosmetic', maxQty: 1, solo: true }
  const claws = { slug: 'claws-100', name: '100 Когтей', price: 500, icon: 'claws_1' }

  it('warns with the same text as the server when other products are in the cart', () => {
    expect(soloConflict(addCartItem([], unban))).toBeNull()
    expect(soloConflict(addCartItem(addCartItem([], unban), claws))).toBe('Разбан оформляется отдельным заказом — уберите другие товары из корзины.')
    expect(soloConflict(addCartItem(addCartItem([], claws), claws))).toBeNull()
  })

  it('keeps the solo flag through localStorage', () => {
    const items = addCartItem([], unban)
    expect(parseCartItems(JSON.stringify(items))).toEqual(items)
  })
})

describe('item warning (роль Event)', () => {
  const warning = 'При злоупотреблении правами ивентера роль может быть снята.'
  const event = { slug: 'role-event', name: 'Роль Event', price: 1699, icon: 'crown_cat', warning }

  it('keeps the warning in the cart and in the restored cart', () => {
    const items = addCartItem([], event)
    expect(items[0]).toMatchObject({ qty: 1, warning })
    expect(addCartItem(items, event)[0]).toMatchObject({ qty: 2, warning })
    expect(parseCartItems(JSON.stringify(items))[0]?.warning).toBe(warning)
  })

  it('drops a corrupted warning field', () => {
    expect(parseCartItems(JSON.stringify([{ ...makeItem(), warning: 5 }]))).toEqual([])
  })
})
