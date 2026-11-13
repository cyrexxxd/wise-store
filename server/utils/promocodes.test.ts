import { describe, expect, it } from 'vitest'
import { validateCheckout } from './catalog'
import { computePromoDiscount, normalizePromoCode, parsePromoInput, promoUnusableReason, PROMO_MESSAGES, type PromoRule } from './promocodes'

/// Строки корзины — через настоящий validateCheckout: цены и slug из каталога, как в оформлении.
function lines(items: Array<{ slug: string; qty: number }>) {
  const v = validateCheckout('Notch', items)
  if (!v.ok) throw new Error(v.message)
  return v.lines
}
const rule = (over: Partial<PromoRule> = {}): PromoRule => ({ kind: 'percent', value: 10, scope: 'all', scopeType: null, scopeSlugs: null, ...over })
const calc = (r: PromoRule, items: Array<{ slug: string; qty: number }>) => computePromoDiscount(r, lines(items))

describe('computePromoDiscount: percent', () => {
  it('takes the percent of the whole cart for scope "all"', () => {
    // 15% от 1599 = 239.85 → 240
    expect(calc(rule({ value: 15 }), [{ slug: 'role-cat', qty: 1 }])).toEqual({ ok: true, calc: { subtotal: 1599, eligible: 1599, discount: 240, total: 1359 } })
  })

  it('rounds to whole tenge: half up, below half down', () => {
    expect(calc(rule({ value: 50 }), [{ slug: 'role-cat', qty: 1 }])).toMatchObject({ calc: { discount: 800 } })   // 799.5 → 800
    expect(calc(rule({ value: 1 }), [{ slug: 'claws-250', qty: 1 }])).toMatchObject({ calc: { discount: 13 } })    // 12.5 → 13
    expect(calc(rule({ value: 60 }), [{ slug: 'role-cat', qty: 1 }])).toMatchObject({ calc: { discount: 959 } })   // 959.4 → 959
    expect(calc(rule({ value: 7 }), [{ slug: 'claws-500', qty: 1 }])).toMatchObject({ calc: { discount: 175 } })   // ровно 175
  })

  it('counts quantity', () => {
    expect(calc(rule({ value: 10 }), [{ slug: 'claws-250', qty: 2 }])).toMatchObject({ calc: { subtotal: 2500, discount: 250, total: 2250 } })
  })

  it('applies only to the catalog type (rank = roles), not to the whole cart', () => {
    // роль Wise 2599 + Когти 2500: 10% только с роли = 259.9 → 260
    const r = calc(rule({ value: 10, scope: 'type', scopeType: 'rank' }), [{ slug: 'role-wise', qty: 1 }, { slug: 'claws-500', qty: 1 }])
    expect(r).toEqual({ ok: true, calc: { subtotal: 5099, eligible: 2599, discount: 260, total: 4839 } })
  })

  it('applies only to the listed slugs', () => {
    const r = calc(rule({ value: 10, scope: 'slugs', scopeSlugs: ['claws-1100'] }), [{ slug: 'claws-100', qty: 1 }, { slug: 'claws-1100', qty: 1 }])
    expect(r).toEqual({ ok: true, calc: { subtotal: 5500, eligible: 5000, discount: 500, total: 5000 } })
  })
})

describe('computePromoDiscount: fixed', () => {
  it('subtracts a fixed amount from matching lines only (currency = Когти)', () => {
    const r = calc(rule({ kind: 'fixed', value: 300, scope: 'type', scopeType: 'currency' }), [{ slug: 'role-cat', qty: 1 }, { slug: 'claws-500', qty: 1 }])
    expect(r).toEqual({ ok: true, calc: { subtotal: 4099, eligible: 2500, discount: 300, total: 3799 } })
  })

  it('is never more than the sum of matching lines', () => {
    // фикс 3000 на Когти, Когтей в корзине на 1250 → скидка 1250, роль по полной цене
    const r = calc(rule({ kind: 'fixed', value: 3000, scope: 'type', scopeType: 'currency' }), [{ slug: 'role-premium', qty: 1 }, { slug: 'claws-250', qty: 1 }])
    expect(r).toEqual({ ok: true, calc: { subtotal: 5049, eligible: 1250, discount: 1250, total: 3799 } })
  })
})

describe('computePromoDiscount: limits of the result', () => {
  it('never takes the invoice below 100 ₸ (100% and big fixed codes included)', () => {
    expect(calc(rule({ value: 100 }), [{ slug: 'claws-100', qty: 1 }])).toEqual({ ok: true, calc: { subtotal: 500, eligible: 500, discount: 400, total: 100 } })
    expect(calc(rule({ kind: 'fixed', value: 1000 }), [{ slug: 'claws-100', qty: 1 }])).toMatchObject({ calc: { discount: 400, total: 100 } })
    // ровно 100 ₸ к оплате — допустимо
    expect(calc(rule({ kind: 'fixed', value: 400 }), [{ slug: 'claws-100', qty: 1 }])).toMatchObject({ calc: { total: 100 } })
  })

  it('no matching lines → not_applicable, no discount on other lines', () => {
    expect(calc(rule({ scope: 'type', scopeType: 'currency' }), [{ slug: 'role-cat', qty: 1 }])).toEqual({ ok: false, reason: 'not_applicable' })
    expect(calc(rule({ scope: 'slugs', scopeSlugs: ['role-premium'] }), [{ slug: 'role-cat', qty: 1 }])).toEqual({ ok: false, reason: 'not_applicable' })
  })

  it('a cart already at the minimum gets no_discount (would waste a use for nothing)', () => {
    const cheap = [{ slug: 'x', qty: 1, price: 100 }]
    expect(computePromoDiscount(rule({ value: 50 }), cheap, () => 'rank')).toEqual({ ok: false, reason: 'no_discount' })
  })
})

describe('promoUnusableReason', () => {
  const now = new Date('2026-11-13T12:00:00Z')
  const base = { active: true, expiresAt: null, maxUses: null }

  it('active, not expired, under the limit → usable', () => {
    expect(promoUnusableReason(base, 999, now)).toBeNull()
    expect(promoUnusableReason({ ...base, expiresAt: new Date('2026-11-13T12:00:01Z'), maxUses: 3 }, 2, now)).toBeNull()
  })

  it('disabled', () => {
    expect(promoUnusableReason({ ...base, active: false }, 0, now)).toBe('inactive')
  })

  it('expired (the deadline moment itself is already expired)', () => {
    expect(promoUnusableReason({ ...base, expiresAt: new Date('2026-11-13T12:00:00Z') }, 0, now)).toBe('expired')
    expect(promoUnusableReason({ ...base, expiresAt: new Date('2026-11-01T00:00:00Z') }, 0, now)).toBe('expired')
  })

  it('exhausted when paid + reserved reach the limit', () => {
    expect(promoUnusableReason({ ...base, maxUses: 3 }, 3, now)).toBe('exhausted')
    expect(promoUnusableReason({ ...base, maxUses: 1 }, 5, now)).toBe('exhausted')
  })

  it('customer texts do not reveal whether a code exists, expired or ran out', () => {
    const neutral = new Set([PROMO_MESSAGES.not_found, PROMO_MESSAGES.inactive, PROMO_MESSAGES.expired, PROMO_MESSAGES.exhausted])
    expect(neutral.size).toBe(1)
  })
})

describe('normalizePromoCode', () => {
  it('trims and uppercases; latin, digits, - and _ only, 3–32 chars', () => {
    expect(normalizePromoCode('  halloween15 ')).toBe('HALLOWEEN15')
    expect(normalizePromoCode('new-year_2027')).toBe('NEW-YEAR_2027')
    for (const bad of ['ab', 'A B C', 'СКИДКА', 'x'.repeat(33), '', null, 15]) expect(normalizePromoCode(bad)).toBeNull()
  })
})

describe('parsePromoInput (admin form)', () => {
  const now = new Date('2026-11-13T12:00:00Z')
  const ok = { code: 'sale10', kind: 'percent', value: 10, scope: 'all' }

  it('accepts a minimal percent code for all products', () => {
    expect(parsePromoInput(ok, now)).toEqual({ ok: true, value: {
      code: 'SALE10', kind: 'percent', value: 10, scope: 'all', scopeType: null, scopeSlugs: null, expiresAt: null, maxUses: null,
    } })
  })

  it('checks value ranges per kind', () => {
    expect(parsePromoInput({ ...ok, value: 101 }, now).ok).toBe(false)
    expect(parsePromoInput({ ...ok, value: 0 }, now).ok).toBe(false)
    expect(parsePromoInput({ ...ok, value: 2.5 }, now).ok).toBe(false)
    expect(parsePromoInput({ ...ok, kind: 'fixed', value: 500 }, now).ok).toBe(true)
    expect(parsePromoInput({ ...ok, kind: 'gift' }, now).ok).toBe(false)
  })

  it('scope is exactly one of: all, catalog type, list of slugs (the other field is dropped)', () => {
    expect(parsePromoInput({ ...ok, scope: 'type' }, now).ok).toBe(false)
    const t = parsePromoInput({ ...ok, scope: 'type', scopeType: 'rank', scopeSlugs: ['claws-100'] }, now)
    expect(t).toMatchObject({ ok: true, value: { scope: 'type', scopeType: 'rank', scopeSlugs: null } })
    expect(parsePromoInput({ ...ok, scope: 'slugs', scopeSlugs: [] }, now).ok).toBe(false)
    expect(parsePromoInput({ ...ok, scope: 'slugs', scopeSlugs: ['nope'] }, now)).toEqual({ ok: false, message: 'Товара nope нет в каталоге.' })
    // дубли убираются, порядок — как в каталоге
    expect(parsePromoInput({ ...ok, scope: 'slugs', scopeType: 'rank', scopeSlugs: ['claws-100', 'role-cat', 'claws-100'] }, now))
      .toMatchObject({ ok: true, value: { scopeType: null, scopeSlugs: ['role-cat', 'claws-100'] } })
  })

  it('expiry must be in the future; limit is a positive integer or empty', () => {
    expect(parsePromoInput({ ...ok, expiresAt: '2026-11-13T11:59:00Z' }, now).ok).toBe(false)
    expect(parsePromoInput({ ...ok, expiresAt: 'завтра' }, now).ok).toBe(false)
    expect(parsePromoInput({ ...ok, expiresAt: '2026-12-01T00:00:00Z', maxUses: 50 }, now))
      .toMatchObject({ ok: true, value: { expiresAt: new Date('2026-12-01T00:00:00Z'), maxUses: 50 } })
    expect(parsePromoInput({ ...ok, maxUses: 0 }, now).ok).toBe(false)
    expect(parsePromoInput({ ...ok, maxUses: '' }, now)).toMatchObject({ ok: true, value: { maxUses: null } })
  })
})

describe('promo codes and the unban', () => {
  it('a code for "all products" or a product type does not touch the unban', () => {
    expect(calc(rule(), [{ slug: 'unban', qty: 1 }])).toEqual({ ok: false, reason: 'not_applicable' })
    expect(calc(rule({ scope: 'type', scopeType: 'rank' }), [{ slug: 'unban', qty: 1 }])).toEqual({ ok: false, reason: 'not_applicable' })
    // даже если бы разбан оказался в одной корзине с другими товарами (оформление это запрещает),
    // скидка — только с остальных: 10% от 500 ₸ Когтей
    expect(computePromoDiscount(rule(), [{ slug: 'unban', qty: 1, price: 1200 }, { slug: 'claws-100', qty: 1, price: 500 }]))
      .toEqual({ ok: true, calc: { subtotal: 1700, eligible: 500, discount: 50, total: 1650 } })
  })

  it('a code explicitly bound to the unban slug applies', () => {
    expect(calc(rule({ scope: 'slugs', scopeSlugs: ['unban'] }), [{ slug: 'unban', qty: 1 }]))
      .toEqual({ ok: true, calc: { subtotal: 1200, eligible: 1200, discount: 120, total: 1080 } })
  })

  it('the admin form cannot pick "unban" as a product type', () => {
    expect(parsePromoInput({ code: 'UNBAN10', kind: 'percent', value: 10, scope: 'type', scopeType: 'unban' }).ok).toBe(false)
    expect(parsePromoInput({ code: 'UNBAN10', kind: 'percent', value: 10, scope: 'slugs', scopeSlugs: ['unban'] }).ok).toBe(true)
  })
})
