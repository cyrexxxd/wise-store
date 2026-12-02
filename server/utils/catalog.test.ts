import { describe, expect, it } from 'vitest'
import { CATALOG, EVENT_WARNING, deliveryCommands, needsBanCheck, publicProducts, validateCheckout } from './catalog'

describe('catalog', () => {
  it('has the owner prices in tenge and CAT < Wise < Premium order', () => {
    const price = (slug: string) => CATALOG.find((p) => p.slug === slug)!.price
    expect([price('role-cat'), price('role-wise'), price('role-premium')]).toEqual([1599, 2599, 3799])
    expect(publicProducts('rank').map((p) => p.slug)).toEqual(['role-cat', 'role-wise', 'role-premium', 'role-event'])
    expect(publicProducts('currency').map((p) => [p.amount, p.price])).toEqual([[100, 500], [250, 1250], [500, 2500], [1100, 5000]])
  })

  it('never exposes delivery commands or the delivery target', () => {
    for (const p of publicProducts()) {
      expect(p).not.toHaveProperty('deliver')
      expect(p).not.toHaveProperty('target')
    }
  })

  it('only uses commands the WiseDelivery allowlist permits (game lines)', () => {
    for (const p of CATALOG.filter((x) => (x.target ?? 'game') === 'game')) {
      // паки (MC-023 4в): на сервере в allowed-commands нужен префикс «cosmetics givepack {nick} »
      for (const t of p.deliver) expect(t).toMatch(/^(lp user \{nick\} parent addtemp [a-z]+ 30d accumulate|claws deliver \{nick\} \d+ wise-\{delivery\}$|tellraw \{nick\} |cosmetics givepack \{nick\} [a-z0-9_]+$)/)
    }
  })
})

describe('validateCheckout', () => {
  it('prices the cart from the catalog and merges duplicate lines', () => {
    const r = validateCheckout(' Notch ', [{ slug: 'claws-100', qty: 1 }, { slug: 'claws-100', qty: 2 }])
    expect(r).toEqual({ ok: true, nick: 'Notch', lines: [{ slug: 'claws-100', qty: 3, name: '100 Когтей', price: 500, deliver: ['claws deliver {nick} 100 wise-{delivery}'], target: 'game' }], total: 1500 })
  })

  it.each(['ab', 'имя', 'bad nick', 'a'.repeat(17), 42])('rejects invalid nick %s', (nick) => {
    expect(validateCheckout(nick, [{ slug: 'claws-100', qty: 1 }]).ok).toBe(false)
  })

  it('rejects an empty cart and unknown products', () => {
    expect(validateCheckout('Notch', []).ok).toBe(false)
    expect(validateCheckout('Notch', [{ slug: '1120632', qty: 1 }]).ok).toBe(false)
  })

  it.each([0, -1, 1.5, 21, '1'])('rejects quantity %s', (qty) => {
    expect(validateCheckout('Notch', [{ slug: 'claws-100', qty }]).ok).toBe(false)
  })
})

describe('deliveryCommands', () => {
  it('gives every unit its own line (each gets its own delivery UUID → own ref)', () => {
    const cmds = deliveryCommands([{ slug: 'claws-100', qty: 2, deliver: ['claws deliver {nick} 100 wise-{delivery}'] }])
    expect(cmds).toEqual([
      { lineNo: 1, template: 'claws deliver {nick} 100 wise-{delivery}', target: 'game' },
      { lineNo: 2, template: 'claws deliver {nick} 100 wise-{delivery}', target: 'game' },
    ])
  })

  it('uses the templates saved with the order, not the current catalog', () => {
    expect(deliveryCommands([{ slug: 'removed-product', qty: 1, deliver: ['tellraw {nick} {}'] }])).toEqual([{ lineNo: 1, template: 'tellraw {nick} {}', target: 'game' }])
    expect(() => deliveryCommands([{ slug: 'removed-product', qty: 1, deliver: [] }])).toThrow()
  })
})

describe('role bonuses', () => {
  it('CAT +100, Wise +250, Premium +500 Claws with every purchase (owner 28.09)', () => {
    const bonus = (slug: string) => CATALOG.find((p) => p.slug === slug)!.deliver.filter((t) => t.startsWith('claws deliver'))
    expect(bonus('role-cat')).toEqual(['claws deliver {nick} 100 wise-{delivery}'])
    expect(bonus('role-wise')).toEqual(['claws deliver {nick} 250 wise-{delivery}'])
    expect(bonus('role-premium')).toEqual(['claws deliver {nick} 500 wise-{delivery}'])
  })
})

describe('role-event', () => {
  const event = CATALOG.find((p) => p.slug === 'role-event')!
  const WARNING = 'При злоупотреблении правами ивентера роль может быть снята.'

  it('costs 1699 ₸, grants LuckPerms group event for 30 days and no Claws', () => {
    expect(event).toMatchObject({ name: 'Роль Event', type: 'rank', price: 1699, sortOrder: 4, currency: 'KZT' })
    expect(event.deliver[0]).toBe('lp user {nick} parent addtemp event 30d accumulate')
    expect(event.deliver.some((t) => t.includes('claws deliver'))).toBe(false)
    expect(event.icon).toBe('crown_cat')
  })

  it('carries the warning in the public product and in the delivery tellraw', () => {
    expect(EVENT_WARNING).toBe(WARNING)
    expect(publicProducts('rank').find((p) => p.slug === 'role-event')?.warning).toBe(WARNING)
    const tellraw = event.deliver.find((t) => t.startsWith('tellraw {nick} '))!
    expect(tellraw).toContain(WARNING)
    expect(JSON.parse(tellraw.slice('tellraw {nick} '.length))).toBeInstanceOf(Array)
  })

  it('other roles have no warning, and delivery templates stay out of the public product', () => {
    expect(publicProducts('rank').filter((p) => p.slug !== 'role-event').some((p) => 'warning' in p)).toBe(false)
    expect(publicProducts('rank').find((p) => p.slug === 'role-event')).not.toHaveProperty('deliver')
  })

  it('checkout prices it at 1699 and makes delivery lines with group event', () => {
    const r = validateCheckout('Notch', [{ slug: 'role-event', qty: 1 }])
    expect(r.ok && r.total).toBe(1699)
    if (!r.ok) throw new Error(r.message)
    const cmds = deliveryCommands(r.lines)
    expect(cmds.map((c) => c.template)[0]).toBe('lp user {nick} parent addtemp event 30d accumulate')
    expect(cmds.every((c) => c.target === 'game')).toBe(true)
  })
})

describe('unban', () => {
  const unban = CATALOG.find((p) => p.slug === 'unban')!

  it('costs 1200 ₸, is its own type and is delivered by the proxy, not WiseDelivery', () => {
    expect(unban).toMatchObject({ name: 'Разбан', price: 1200, currency: 'KZT', type: 'unban', maxQty: 1, solo: true, target: 'proxy', deliver: ['unban {nick}'] })
    expect(publicProducts('unban').map((p) => p.slug)).toEqual(['unban'])
    expect(publicProducts('unban')[0]).toMatchObject({ maxQty: 1 })
    // в разделах ролей и Когтей разбана нет
    expect(publicProducts('rank').some((p) => p.slug === 'unban')).toBe(false)
    expect(publicProducts('currency').some((p) => p.slug === 'unban')).toBe(false)
  })

  it('allows exactly one unban per order: qty > 1 and a repeated cart line are rejected', () => {
    const one = validateCheckout('Griefer_1', [{ slug: 'unban', qty: 1 }])
    expect(one).toEqual({ ok: true, nick: 'Griefer_1', total: 1200,
      lines: [{ slug: 'unban', qty: 1, name: 'Разбан', price: 1200, deliver: ['unban {nick}'], target: 'proxy' }] })
    expect(validateCheckout('Griefer_1', [{ slug: 'unban', qty: 2 }])).toEqual({ ok: false, message: '«Разбан» — не больше 1 шт. в заказе.' })
    expect(validateCheckout('Griefer_1', [{ slug: 'unban', qty: 1 }, { slug: 'unban', qty: 1 }]).ok).toBe(false)
  })

  it('is a separate order only: any other product in the cart is rejected', () => {
    const message = 'Разбан оформляется отдельным заказом — уберите другие товары из корзины.'
    expect(validateCheckout('Griefer_1', [{ slug: 'unban', qty: 1 }, { slug: 'claws-100', qty: 2 }])).toEqual({ ok: false, message })
    expect(validateCheckout('Griefer_1', [{ slug: 'role-cat', qty: 1 }, { slug: 'unban', qty: 1 }])).toEqual({ ok: false, message })
    // остальные товары между собой смешиваются как раньше
    expect(validateCheckout('Griefer_1', [{ slug: 'role-cat', qty: 1 }, { slug: 'claws-100', qty: 1 }]).ok).toBe(true)
  })

  it('marks proxy lines in delivery commands; old orders without target stay game', () => {
    const v = validateCheckout('Griefer_1', [{ slug: 'unban', qty: 1 }])
    if (!v.ok) throw new Error(v.message)
    expect(deliveryCommands(v.lines)).toEqual([{ lineNo: 1, template: 'unban {nick}', target: 'proxy' }])
    // адресат берётся у каждой строки снимка отдельно
    expect(deliveryCommands([
      { slug: 'claws-100', qty: 1, deliver: ['claws deliver {nick} 100 wise-{delivery}'], target: 'game' },
      { slug: 'unban', qty: 1, deliver: ['unban {nick}'], target: 'proxy' },
    ]).map((c) => c.target)).toEqual(['game', 'proxy'])
    // снимок заказа до появления target — как раньше, game
    expect(deliveryCommands([{ slug: 'role-cat', qty: 1, deliver: ['lp user {nick} parent addtemp cat 30d accumulate'] }])[0]!.target).toBe('game')
    // заказ без снимка шаблонов — адресат из каталога
    expect(deliveryCommands([{ slug: 'unban', qty: 1 } as never])[0]).toEqual({ lineNo: 1, template: 'unban {nick}', target: 'proxy' })
  })

  it('needs a ban check only when the cart has an unban', () => {
    expect(needsBanCheck([{ slug: 'unban' }])).toBe(true)
    expect(needsBanCheck([{ slug: 'claws-100' }, { slug: 'role-cat' }])).toBe(false)
  })
})
