import { describe, expect, it } from 'vitest'
import { parseSource, pickSource } from './source'

describe('метка источника на клиенте', () => {
  it('берёт только белый список и длину до 16', () => {
    expect(parseSource('mc')).toBe('mc')
    expect(parseSource(['ds', 'mc'])).toBe('ds')
    expect(parseSource('DS')).toBe('ds')
    expect(parseSource('google')).toBeNull()
    expect(parseSource('x'.repeat(17))).toBeNull()
    expect(parseSource(undefined)).toBeNull()
  })

  it('первая метка выигрывает, мусор её не затирает', () => {
    expect(pickSource(null, 'mc')).toBe('mc')
    expect(pickSource('mc', 'ds')).toBe('mc')
    expect(pickSource('mc', 'evil')).toBe('mc')
    expect(pickSource('evil', 'ds')).toBe('ds')
    expect(pickSource(null, 'evil')).toBeNull()
  })
})
