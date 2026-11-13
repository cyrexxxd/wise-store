import { beforeEach, describe, expect, it } from 'vitest'
import { BAN_LIST_FRESH_MS, nickBanState, resetBanList, setBanList } from './banList'

beforeEach(() => resetBanList())

describe('banList', () => {
  it('is unknown until the proxy sends the first list (after a restart)', () => {
    expect(nickBanState('Griefer')).toBe('unknown')
  })

  it('matches nicks case-insensitively', () => {
    const now = 1_000_000
    expect(setBanList(['Griefer', 'cheater_2', 'GRIEFER'], now)).toBe(2)
    expect(nickBanState('griefer', now)).toBe('banned')
    expect(nickBanState('GRIEFER', now)).toBe('banned')
    expect(nickBanState('Cheater_2', now)).toBe('banned')
    expect(nickBanState('Notch', now)).toBe('not_banned')
  })

  it('is fresh for less than 180 s, then unknown — neither banned nor not banned', () => {
    const now = 5_000_000
    setBanList(['Griefer'], now)
    expect(BAN_LIST_FRESH_MS).toBe(180_000)
    expect(nickBanState('Griefer', now + BAN_LIST_FRESH_MS - 1)).toBe('banned')
    expect(nickBanState('Notch', now + BAN_LIST_FRESH_MS - 1)).toBe('not_banned')
    expect(nickBanState('Griefer', now + BAN_LIST_FRESH_MS)).toBe('unknown')
    expect(nickBanState('Notch', now + BAN_LIST_FRESH_MS)).toBe('unknown')
  })

  it('replaces the whole list: an unbanned nick disappears', () => {
    setBanList(['Griefer', 'Other'], 1)
    setBanList(['Other'], 2)
    expect(nickBanState('Griefer', 2)).toBe('not_banned')
    // пустой список — тоже свежий ответ «никто не забанен»
    setBanList([], 3)
    expect(nickBanState('Other', 3)).toBe('not_banned')
  })
})
