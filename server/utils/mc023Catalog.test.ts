/// MC-023 в каталоге: паки моделей (флаг, окно продаж «Новогоднего» по Алматы), подарок (текст получателю и
/// экранирование ника дарителя в JSON tellraw), бонус первой покупки (расчёт), источник заказа (белый список).
import { describe, expect, it } from 'vitest'
import {
  CATALOG, FIRST_PURCHASE_BONUS_PERCENT, FLAGS, NEWYEAR_SALE, PACK_PRICES, deliveryCommands, firstBonusCommands, firstBonusPerUnit,
  giftTellraw, isOnSale, publicProducts, validateCheckout,
} from './catalog'
import { normalizeSource } from './source'

const ON = { packsEnabled: true, firstPurchaseBonus: true }
const OFF = { packsEnabled: false, firstPurchaseBonus: false }
const IN_WINDOW = new Date('2026-12-20T12:00:00+05:00')
const pack = (slug: string) => CATALOG.find((p) => p.slug === slug)!

/// Тот же разбор, что делает WiseDelivery: префикс «tellraw {nick} », дальше — JSON-компонент.
const tellrawJson = (cmd: string) => JSON.parse(cmd.slice('tellraw {nick} '.length)) as Array<{ text: string; color: string }>

describe('паки моделей', () => {
  it('выключены по умолчанию: не видны в каталоге и не оформляются (случайный деплой ничего не открывает)', () => {
    expect(FLAGS.packsEnabled).toBe(false)
    expect(publicProducts('pack', { now: IN_WINDOW })).toEqual([])
    expect(publicProducts(undefined, { now: IN_WINDOW }).some((p) => p.type === 'pack')).toBe(false)
    const r = validateCheckout('Notch', [{ slug: 'pack-samruk', qty: 1 }], { now: IN_WINDOW })
    expect(r).toEqual({ ok: false, message: 'Один из товаров больше не продаётся. Обновите страницу и соберите корзину заново.' })
  })

  it('с флагом: два пака, выдача — одна команда givepack, цена — из константы-заглушки', () => {
    expect(publicProducts('pack', { now: IN_WINDOW, flags: ON }).map((p) => p.slug)).toEqual(['pack-newyear', 'pack-samruk'])
    expect(pack('pack-newyear').deliver).toEqual(['cosmetics givepack {nick} newyear'])
    expect(pack('pack-samruk').deliver).toEqual(['cosmetics givepack {nick} samruk'])
    expect(pack('pack-samruk').price).toBe(PACK_PRICES.samruk)
    expect(pack('pack-newyear').price).toBe(PACK_PRICES.newyear)
    const pub = publicProducts('pack', { now: IN_WINDOW, flags: ON })[0]!
    expect(pub).not.toHaveProperty('deliver')
    expect(pub).not.toHaveProperty('saleWindow')
    expect(pub.contents?.length).toBeGreaterThan(0)
    expect(pub.packId).toBe('newyear')
  })

  it('пак — не больше одного в заказе', () => {
    expect(validateCheckout('Notch', [{ slug: 'pack-samruk', qty: 2 }], { flags: ON }).ok).toBe(false)
    expect(validateCheckout('Notch', [{ slug: 'pack-samruk', qty: 1 }], { flags: ON }).ok).toBe(true)
  })

  it.each([
    ['2026-12-14T23:59:59+05:00', false],
    ['2026-12-14T19:00:00Z', true], // 15.12 00:00 по Алматы
    ['2026-12-15T00:00:00+05:00', true],
    ['2027-01-15T23:59:59+05:00', true],
    ['2027-01-15T19:00:00Z', false], // 16.01 00:00 по Алматы
    ['2027-03-01T12:00:00+05:00', false],
  ])('«Новогодний» продаётся только 15.12.2026–15.01.2027 по Алматы: %s → %s', (iso, onSale) => {
    const now = new Date(iso)
    expect(isOnSale(pack('pack-newyear'), { now, flags: ON })).toBe(onSale)
    expect(publicProducts('pack', { now, flags: ON }).some((p) => p.slug === 'pack-newyear')).toBe(onSale)
    expect(validateCheckout('Notch', [{ slug: 'pack-newyear', qty: 1 }], { now, flags: ON }).ok).toBe(onSale)
    // «Самрук» без окна — всегда, пока включены паки
    expect(isOnSale(pack('pack-samruk'), { now, flags: ON })).toBe(true)
  })

  it('окно — ровно 15.12 00:00 … 16.01 00:00 UTC+5', () => {
    expect(Date.parse(NEWYEAR_SALE.from)).toBe(Date.UTC(2026, 11, 14, 19))
    expect(Date.parse(NEWYEAR_SALE.to)).toBe(Date.UTC(2027, 0, 15, 19))
  })

  it('старый заказ с паком выдаётся по снимку даже после снятия с продажи', () => {
    expect(deliveryCommands([{ slug: 'pack-newyear', qty: 1, deliver: ['cosmetics givepack {nick} newyear'] }]))
      .toEqual([{ lineNo: 1, template: 'cosmetics givepack {nick} newyear', target: 'game' }])
  })
})

describe('подарок', () => {
  it('роль: «Тебе подарил <ник>: <товар>» вместо «Спасибо за поддержку», остальные команды те же', () => {
    const r = validateCheckout('Friend', [{ slug: 'role-wise', qty: 1 }], { gift: 'Giver_1' })
    if (!r.ok) throw new Error(r.message)
    expect(r.gift).toBe('Giver_1')
    const [lp, claws, thanks] = r.lines[0]!.deliver
    expect(lp).toBe('lp user {nick} parent addtemp wise 30d accumulate')
    expect(claws).toBe('claws deliver {nick} 250 wise-{delivery}')
    expect(r.lines[0]!.deliver).toHaveLength(3)
    expect(thanks).not.toContain('Спасибо за поддержку')
    expect(tellrawJson(thanks!).map((c) => c.text).join('')).toBe('Магазин » Тебе подарил Giver_1: Роль Wise на 30 дней')
  })

  it('роль Event: предупреждение остаётся и в подарке', () => {
    const r = validateCheckout('Friend', [{ slug: 'role-event', qty: 1 }], { gift: 'Giver' })
    if (!r.ok) throw new Error(r.message)
    const text = tellrawJson(r.lines[0]!.deliver.at(-1)!).map((c) => c.text).join('')
    expect(text).toContain('Тебе подарил Giver: Роль Event на 30 дней')
    expect(text).toContain('При злоупотреблении правами ивентера')
  })

  it('Когти и пак: сообщение о подарке добавляется последней командой', () => {
    const r = validateCheckout('Friend', [{ slug: 'claws-250', qty: 1 }, { slug: 'pack-samruk', qty: 1 }], { gift: 'Giver', flags: ON })
    if (!r.ok) throw new Error(r.message)
    expect(r.lines[0]!.deliver[0]).toBe('claws deliver {nick} 250 wise-{delivery}')
    expect(tellrawJson(r.lines[0]!.deliver[1]!).map((c) => c.text).join('')).toBe('Магазин » Тебе подарил Giver: 250 Когтей')
    expect(r.lines[1]!.deliver[0]).toBe('cosmetics givepack {nick} samruk')
    expect(tellrawJson(r.lines[1]!.deliver[1]!).map((c) => c.text).join('')).toBe('Магазин » Тебе подарил Giver: Пак «Самрук»')
  })

  it('разбан (прокси) не меняется: забаненный получатель не на CAT', () => {
    const r = validateCheckout('Banned', [{ slug: 'unban', qty: 1 }], { gift: 'Giver' })
    if (!r.ok) throw new Error(r.message)
    expect(r.lines[0]!.deliver).toEqual(['unban {nick}'])
  })

  it('без подарка — шаблоны как в каталоге, поля gift нет', () => {
    for (const gift of [undefined, null, '', '   ']) {
      const r = validateCheckout('Notch', [{ slug: 'role-cat', qty: 1 }], { gift })
      if (!r.ok) throw new Error(r.message)
      expect(r).not.toHaveProperty('gift')
      expect(r.lines[0]!.deliver).toEqual(CATALOG.find((p) => p.slug === 'role-cat')!.deliver)
    }
  })

  it.each(['ab', 'имя', 'bad nick', 'a'.repeat(17), 'x"y', '{nick}', 'a\\b', 42, {}])('отклоняет ник дарителя %s', (gift) => {
    const r = validateCheckout('Notch', [{ slug: 'claws-100', qty: 1 }], { gift })
    expect(r).toEqual({ ok: false, message: 'Ник дарителя должен быть от 3 до 16 символов: латиница, цифры и _.' })
  })

  it('подарок самому себе (без учёта регистра) — отказ', () => {
    expect(validateCheckout('Notch', [{ slug: 'claws-100', qty: 1 }], { gift: 'NOTCH' }).ok).toBe(false)
  })

  it('инъекция в JSON tellraw: кавычки, обратные слэши, перевод строки и «лишние компоненты» в нике остаются текстом', () => {
    const evil = '"},{"text":"op me","clickEvent":{"action":"run_command","value":"/op x"}},{"text":"\\\n'
    const cmd = giftTellraw(evil, '100 Когтей')
    expect(cmd.startsWith('tellraw {nick} [')).toBe(true)
    // одна строка (WiseDelivery отклоняет команды с переводом строки — его здесь быть не должно)
    expect(cmd).not.toMatch(/[\r\n]/)
    const parsed = tellrawJson(cmd)
    expect(parsed).toHaveLength(4)
    expect(parsed[2]).toEqual({ text: evil, color: 'yellow' })
    expect(parsed.some((c) => 'clickEvent' in c)).toBe(false)
  })

  it('все шаблоны game — под белым списком WiseDelivery, включая подарки и паки', () => {
    const allowed = /^(lp user \{nick\} parent addtemp [a-z]+ 30d accumulate$|claws deliver \{nick\} \d+ wise-\{delivery\}$|tellraw \{nick\} \[|cosmetics givepack \{nick\} [a-z0-9_]+$)/
    for (const p of CATALOG.filter((x) => (x.target ?? 'game') === 'game')) {
      const r = validateCheckout('Friend', [{ slug: p.slug, qty: 1 }], { gift: 'Giver', now: IN_WINDOW, flags: ON })
      if (!r.ok) throw new Error(`${p.slug}: ${r.message}`)
      for (const t of r.lines[0]!.deliver) expect(t).toMatch(allowed)
    }
    for (const t of firstBonusCommands(550)) expect(t).toMatch(allowed)
  })
})

describe('бонус первой покупки (расчёт)', () => {
  it('выключен по умолчанию: в каталоге и в корзине бонуса нет', () => {
    expect(FLAGS.firstPurchaseBonus).toBe(false)
    expect(publicProducts('currency').some((p) => 'firstBonus' in p)).toBe(false)
    const r = validateCheckout('Notch', [{ slug: 'claws-500', qty: 1 }])
    expect(r.ok && r).not.toHaveProperty('bonusClaws')
  })

  it(`+${FIRST_PURCHASE_BONUS_PERCENT}% Когтей пакетов (не роли и не паков), с количеством`, () => {
    expect(publicProducts('currency', { flags: ON }).map((p) => [p.amount, p.firstBonus])).toEqual([[100, 50], [250, 125], [500, 250], [1100, 550]])
    expect(publicProducts('rank', { flags: ON }).some((p) => 'firstBonus' in p)).toBe(false)
    const r = validateCheckout('Notch', [{ slug: 'claws-250', qty: 2 }, { slug: 'role-wise', qty: 1 }], { flags: ON })
    expect(r.ok && r.bonusClaws).toBe(250)
    const roleOnly = validateCheckout('Notch', [{ slug: 'role-wise', qty: 1 }], { flags: ON })
    expect(roleOnly.ok && roleOnly).not.toHaveProperty('bonusClaws')
    expect(firstBonusPerUnit({ type: 'currency', amount: 101 }, ON)).toBe(50)
    expect(firstBonusPerUnit({ type: 'currency', amount: 100 }, OFF)).toBe(0)
  })

  it('строки выдачи бонуса: зачисление со своим ref и сообщение', () => {
    const [claws, msg] = firstBonusCommands(125)
    expect(claws).toBe('claws deliver {nick} 125 wise-{delivery}')
    expect(tellrawJson(msg!).map((c) => c.text).join('')).toBe('Магазин » +125 Когтей за первую покупку!')
  })
})

describe('источник заказа', () => {
  it.each([['mc', 'mc'], ['ds', 'ds'], ['site', 'site'], [' MC ', 'mc']])('%s → %s', (raw, want) => {
    expect(normalizeSource(raw)).toBe(want)
  })
  it.each(['', 'tg', 'mcc', 'mc'.padEnd(17, ' '), 'x'.repeat(100), null, undefined, 1, ['mc'], { src: 'mc' }])('отбрасывает %s', (raw) => {
    expect(normalizeSource(raw)).toBeNull()
  })
})
