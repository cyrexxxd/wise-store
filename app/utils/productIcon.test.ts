import { describe, expect, it } from 'vitest'
import { iconUrl, itemIcon } from './productIcon'

describe('iconUrl', () => {
  it('serves shop icons as WebP and item icons as SVG', () => {
    expect(iconUrl('crown_cat')).toBe('/icons/shop/crown_cat.webp')
    expect(iconUrl(itemIcon('hat', 'farmer'))).toBe('/icons/hat/farmer.svg')
  })

  it('maps icon names saved in old carts', () => {
    expect(iconUrl('shield')).toBe('/icons/shop/crown_cat.webp')
    expect(iconUrl('gem')).toBe('/icons/shop/claws_1.webp')
  })

  it('never builds a path from unexpected input', () => {
    expect(iconUrl('../../etc/passwd')).toBe('/icons/shop/crate.webp')
    expect(iconUrl('a/b/c')).toBe('/icons/shop/crate.webp')
  })
})
