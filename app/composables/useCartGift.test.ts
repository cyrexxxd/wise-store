/// MC-023 в корзине: бонус первой покупки (показ по каталогу) и проверка ника дарителя (те же правила, что на сервере).
import { describe, expect, it } from 'vitest'
import { addCartItem, cartFirstBonus, giftError, parseCartItems } from './useCart'

const claws = { slug: 'claws-250', name: '250 Когтей', price: 1250, icon: 'claws_2', firstBonus: 125 }

describe('бонус первой покупки в корзине', () => {
  it('складывает бонус по количеству; товары без бонуса не влияют', () => {
    let items = addCartItem([], claws)
    items = addCartItem(items, claws)
    items = addCartItem(items, { slug: 'role-cat', name: 'Роль CAT', price: 1599, icon: 'crown_cat' })
    expect(cartFirstBonus(items)).toBe(250)
    expect(cartFirstBonus([])).toBe(0)
  })

  it('битое поле firstBonus в localStorage — строка отбрасывается, корректное сохраняется', () => {
    expect(parseCartItems(JSON.stringify([{ ...claws, qty: 1, firstBonus: 'x' }]))).toEqual([])
    expect(parseCartItems(JSON.stringify([{ ...claws, qty: 1 }]))).toEqual([{ ...claws, qty: 1 }])
  })
})

describe('ник дарителя', () => {
  it('не подарок — без проверки', () => {
    expect(giftError(false, '', 'Notch')).toBeNull()
  })
  it.each(['', 'ab', 'имя', 'with space', 'a'.repeat(17), 'q"uote'])('отклоняет %s', (giver) => {
    expect(giftError(true, giver, 'Notch')).toMatch(/от 3 до 16/)
  })
  it('свой же ник (без учёта регистра) — подсказка снять галочку', () => {
    expect(giftError(true, 'NOTCH', ' notch ')).toMatch(/снимите галочку/)
  })
  it('нормальный ник — без ошибок', () => {
    expect(giftError(true, ' Steve_2 ', 'Notch')).toBeNull()
  })
})
