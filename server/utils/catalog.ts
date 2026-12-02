/// Каталог магазина — единственный источник цен и того, что выдаётся за покупку. Живёт в репозитории:
/// цену и состав заказа сервер берёт отсюда, браузер присылает только slug и количество.
/// Без Nuxt auto-imports — тестируется обычным vitest (catalog.test.ts).
///
/// Выдача — шаблоны консольных команд для плагина WiseDelivery на сервере CAT. {nick} подставляет плагин
/// (точный ник игрока в сети), {delivery} — тоже плагин: UUID строки выдачи. «wise-{delivery}» — ref для
/// CATCosmetics: уникален навсегда (не зависит от счётчика заказов), повтор «claws deliver» отбрасывается.
/// Роли — LuckPerms addtemp с накоплением срока.
///
/// Разбан выдаёт не WiseDelivery (забаненный на CAT не зайдёт), а CATDeviceProxy на Velocity-прокси, где живёт
/// LiteBans: строка выдачи с target 'proxy'. Шаблон «unban {nick}» для прокси — только маркер: какие команды
/// LiteBans выполнить (unban, unbanip), решает плагин по активным банам ника.
///
/// Пак моделей (MC-023 4в) выдаётся одной командой CATCosmetics «cosmetics givepack {nick} <id>» — она идемпотентна
/// (уже купленное пропускается). На сервере в delivery.allowed-commands WiseDelivery нужен префикс
/// «cosmetics givepack {nick} ». Паки закрыты флагом FLAGS.packsEnabled.
///
/// Подарок (MC-023, этап 2): вместо обычного «Спасибо за поддержку» получатель видит «Тебе подарил <ник>: <товар>»
/// (giftTellraw). Бонус первой покупки (FLAGS.firstPurchaseBonus): +50% Когтей к первому оплаченному заказу ника —
/// решает markPaid (orders.ts), здесь только расчёт.

/// Контракт витрины — тот же, что PublicProduct в app/composables/useCatalogApi.ts.
export interface StoreProduct {
  slug: string
  name: string
  description: string
  type: 'rank' | 'currency' | 'unban' | 'pack'
  /** Цена в тенге (целое). */
  price: number
  currency: 'KZT'
  sortOrder: number
  /** Имя иконки в public/icons (см. app/utils/productIcon.ts). */
  icon: string
  /** Цветовая тема карточки (см. store.css: .tone-*). */
  tone: string
  /** Бейдж на карточке, например «Выгоднее всего». */
  badge?: string
  /** Когти: сколько всего и сколько из них бонус. */
  amount?: number
  bonus?: number
  /** Не больше стольких штук в одном заказе (по умолчанию MAX_QTY). */
  maxQty?: number
  /** Только отдельным заказом — без других товаров в корзине (разбан). */
  solo?: boolean
  /** Предупреждение покупателю: на карточке, в корзине до оплаты и в сообщении о выдаче. */
  warning?: string
  /** Пак: id в CATCosmetics и папка превью public/packs/<packId>/. */
  packId?: string
  /** Пак: состав для витрины /packs. */
  contents?: string[]
  /** Пак: файлы превью в public/packs/<packId>/ (пусто — плейсхолдер). Картинку положить и вписать сюда. */
  previews?: string[]
  /** Ограниченный товар: подпись со сроком продажи (без таймеров — просто даты). */
  limited?: string
  /** Когти за первую покупку — за штуку товара (только при включённом FLAGS.firstPurchaseBonus). */
  firstBonus?: number
}

/// Кто выдаёт строку: game — WiseDelivery на CAT (игрок в сети), proxy — CATDeviceProxy на прокси (разбан).
export type DeliveryTarget = 'game' | 'proxy'

export interface CatalogEntry extends StoreProduct {
  /** Шаблоны команд выдачи; {nick} и {delivery} подставляет плагин. */
  deliver: string[]
  /** Кто выдаёт; по умолчанию game. */
  target?: DeliveryTarget
  /** Продаётся только в окно [from, to) — ISO-время с поясом. Вне окна не показывается, checkout отклоняет. */
  saleWindow?: { from: string; to: string }
}

/// Флаги витрины. Включаются правкой здесь и деплоем — env для них нет, чтобы случайный деплой ничего не открыл.
///   packsEnabled — паки моделей в каталоге и в оформлении;
///   firstPurchaseBonus — +FIRST_PURCHASE_BONUS_PERCENT% Когтей к первому оплаченному заказу ника.
///     ВКЛЮЧАТЬ ТОЛЬКО ПОСЛЕ переноса заказов Франкфурта (#1000–1020, scripts/migrate-frankfurt.mjs --apply): «первый ли
///     заказ» считается по orders базы прода, и без перенесённой истории 15 покупателей Франкфурта получили бы бонус снова.
export interface StoreFlags {
  packsEnabled: boolean
  firstPurchaseBonus: boolean
}
/// Объект не заморожен только ради тестов (включают флаг на время); в коде флаги не меняются.
export const FLAGS: StoreFlags = { packsEnabled: false, firstPurchaseBonus: false }
export const FIRST_PURCHASE_BONUS_PERCENT = 50

/// now и flags подставляют тесты; в проде — текущее время и FLAGS.
export interface SaleOptions {
  now?: Date
  flags?: StoreFlags
}

const ROLE_DAYS = 30
export const EVENT_WARNING = 'При злоупотреблении правами ивентера роль может быть снята.'

/// clawsBonus — Когти в подарок к каждой покупке роли (отдельная строка выдачи со своим UUID → свой ref).
function role(slug: string, name: string, group: string, price: number, sortOrder: number, tone: string, description: string, clawsBonus = 0, extra: { icon?: string; warning?: string } = {}): CatalogEntry {
  return {
    slug,
    name,
    description,
    type: 'rank',
    price,
    currency: 'KZT',
    sortOrder,
    // отдельной иконки может не быть — тогда extra.icon указывает на существующую
    icon: extra.icon ?? `crown_${group}`,
    tone,
    ...(extra.warning ? { warning: extra.warning } : {}),
    deliver: [
      `lp user {nick} parent addtemp ${group} ${ROLE_DAYS}d accumulate`,
      ...(clawsBonus > 0 ? [`claws deliver {nick} ${clawsBonus} wise-{delivery}`] : []),
      `tellraw {nick} ${JSON.stringify([{ text: 'Магазин » ', color: 'gold' }, { text: `${name} выдана на ${ROLE_DAYS} дней. Спасибо за поддержку!`, color: 'white' }, ...(extra.warning ? [{ text: `\n${extra.warning}`, color: 'red' }] : [])])}`,
    ],
  }
}

function claws(slug: string, amount: number, bonus: number, price: number, sortOrder: number, icon: string, badge?: string): CatalogEntry {
  return {
    slug,
    name: `${amount} Когтей`,
    description: bonus > 0
      ? `${amount - bonus} Когтей + ${bonus} бонусом. Ключи кейсов и косметика навсегда — в /cos.`
      : 'Ключи кейсов и косметика навсегда — в /cos.',
    type: 'currency',
    price,
    currency: 'KZT',
    sortOrder,
    icon,
    tone: 'claws',
    badge,
    amount,
    bonus,
    // игроку не в сети CATCosmetics ставит зачисление в очередь; повтор с тем же ref не начисляется
    deliver: [`claws deliver {nick} ${amount} wise-{delivery}`],
  }
}

/// TODO цена — решение владельца (MC-023 4в: пак на сайте за ₸ отдельным товаром, на 35–40% дешевле, чем всё по
/// отдельности). Это заглушки: пока FLAGS.packsEnabled = false, паки не видны и не продаются.
export const PACK_PRICES = { newyear: 2990, samruk: 3490 } as const

/// «Новогодний» — ограниченный: с 15.12.2026 по 15.01.2027 включительно по времени Алматы (UTC+5), больше не вернётся.
export const NEWYEAR_SALE = { from: '2026-12-15T00:00:00+05:00', to: '2027-01-16T00:00:00+05:00' } as const

export const PACK_WARNING = 'Пак выдаётся на ник один раз: если он уже есть, повторная покупка ничего не добавит.'

/// Состав пака — по MC-023 4в (комплект брони + оружие + щит + тотем + шляпа); уточнить, когда модели будут готовы.
function packContents(title: string): string[] {
  return [
    `Броня «${title}»: шлем, нагрудник, поножи, ботинки — на алмазной и незеритовой броне`,
    `Меч «${title}»`,
    `Топор «${title}»`,
    `Булава или копьё «${title}»`,
    `Щит «${title}»`,
    `Тотем «${title}»`,
    `Шляпа «${title}»`,
  ]
}

function pack(packId: keyof typeof PACK_PRICES, title: string, sortOrder: number, description: string,
  extra: { saleWindow?: { from: string; to: string }; limited?: string } = {}): CatalogEntry {
  return {
    slug: `pack-${packId}`,
    name: `Пак «${title}»`,
    description,
    type: 'pack',
    price: PACK_PRICES[packId],
    currency: 'KZT',
    sortOrder,
    icon: 'cosmetics',
    tone: 'pack',
    packId,
    contents: packContents(title),
    previews: [],
    // выдача идемпотентна на стороне CATCosmetics — второй экземпляр в одном заказе ничего бы не дал
    maxQty: 1,
    warning: PACK_WARNING,
    ...(extra.limited ? { limited: extra.limited } : {}),
    ...(extra.saleWindow ? { saleWindow: extra.saleWindow } : {}),
    deliver: [`cosmetics givepack {nick} ${packId}`],
  }
}

export const CATALOG: readonly CatalogEntry[] = [
  role('role-cat', 'Роль CAT', 'cat', 1599, 1, 'cat', 'Косметика сервера (кроме легендарной), тримы на броню, создание клана, 13 наборов китов и 100 Когтей к каждой покупке. 30 дней, повторная покупка продлевает срок.', 100),
  role('role-wise', 'Роль Wise', 'wise', 2599, 2, 'wise', 'Всё, что даёт CAT, плюс легендарная косметика, свой префикс и суффикс, цвет ника, 15 наборов китов и 250 Когтей к каждой покупке. 30 дней, повторная покупка продлевает срок.', 250),
  role('role-premium', 'Роль Premium', 'premium', 3799, 3, 'premium', 'Высшая роль: всё, что даёт Wise, плюс права ивентов, 18 наборов китов и 500 Когтей к каждой покупке. 30 дней, повторная покупка продлевает срок.', 500),
  // отдельная роль для ивентов, не ступень лестницы; иконки crown_event нет — пока crown_cat
  role('role-event', 'Роль Event', 'event', 1699, 4, 'event', 'Отдельная роль только для проведения ивентов: право запускать и вести ивенты через /event. Не входит в лестницу CAT, Wise и Premium и не даёт их привилегий. 30 дней, повторная покупка продлевает срок.', 0, { icon: 'crown_cat', warning: EVENT_WARNING }),
  claws('claws-100', 100, 0, 500, 10, 'claws_1'),
  claws('claws-250', 250, 0, 1250, 11, 'claws_2'),
  claws('claws-500', 500, 0, 2500, 12, 'claws_3'),
  claws('claws-1100', 1100, 100, 5000, 13, 'claws_4', 'Выгоднее всего'),
  {
    slug: 'unban',
    name: 'Разбан',
    description: 'Снимает все активные баны ника на сервере, включая IP-бан. Выдаётся автоматически примерно за минуту после оплаты. Купить можно только на забаненный ник.',
    type: 'unban',
    price: 1200,
    currency: 'KZT',
    sortOrder: 20,
    // ключ — «открыть доступ»; отдельной иконки разбана нет
    icon: 'key_cosmetic',
    tone: 'unban',
    maxQty: 1,
    solo: true,
    target: 'proxy',
    deliver: ['unban {nick}'],
  },
  pack('newyear', 'Новогодний', 30, 'Новогодние модели на броню и всё оружие. Ограниченный пак: продаётся только с 15 декабря по 15 января и больше не вернётся.', {
    saleWindow: NEWYEAR_SALE, limited: 'Только с 15 декабря 2026 по 15 января 2027',
  }),
  pack('samruk', 'Самрук', 31, 'Модели по мотивам Самрука — птицы из казахских легенд: броня, оружие, щит, тотем и шляпа одним набором.'),
]

/// Продаётся ли товар сейчас: паки — только при FLAGS.packsEnabled, товар с окном — только внутри окна.
export function isOnSale(p: CatalogEntry, opts: SaleOptions = {}): boolean {
  const flags = opts.flags ?? FLAGS
  if (p.type === 'pack' && !flags.packsEnabled) return false
  if (p.saleWindow) {
    const t = (opts.now ?? new Date()).getTime()
    if (!(t >= Date.parse(p.saleWindow.from) && t < Date.parse(p.saleWindow.to))) return false
  }
  return true
}

/// Когти за первую покупку на одну штуку товара: только пакеты Когтей и только при включённом флаге.
export function firstBonusPerUnit(p: Pick<CatalogEntry, 'type' | 'amount'>, flags: StoreFlags = FLAGS): number {
  if (!flags.firstPurchaseBonus || p.type !== 'currency' || !p.amount) return 0
  return Math.floor((p.amount * FIRST_PURCHASE_BONUS_PERCENT) / 100)
}

/// Наружу — без шаблонов выдачи, адресата и окна продаж; только то, что продаётся сейчас.
export function publicProducts(type?: string, opts: SaleOptions = {}): StoreProduct[] {
  return CATALOG.filter((p) => (!type || p.type === type) && isOnSale(p, opts))
    .map(({ deliver: _deliver, target: _target, saleWindow: _window, ...pub }) => {
      const bonus = firstBonusPerUnit(pub, opts.flags)
      return bonus > 0 ? { ...pub, firstBonus: bonus } : pub
    })
}

/// Любой товар каталога, в том числе снятый с продажи: нужен старым заказам без снимка шаблонов.
export function findProduct(slug: string): CatalogEntry | undefined {
  return CATALOG.find((p) => p.slug === slug)
}

/// Товар, который можно оформить сейчас (флаги, окно продаж).
export function findForSale(slug: string, opts: SaleOptions = {}): CatalogEntry | undefined {
  const p = findProduct(slug)
  return p && isOnSale(p, opts) ? p : undefined
}

/// Сообщение получателю подарка: «Магазин » Тебе подарил <ник>: <товар>». Ник дарителя — отдельный текстовый
/// компонент; весь массив проходит JSON.stringify, поэтому кавычки, обратные слэши и переводы строк в нике
/// экранируются и не выходят за пределы своего "text". Вдобавок ник проверен NICK_RE в validateCheckout
/// (без { } — плейсхолдеры WiseDelivery в нём невозможны).
export function giftTellraw(giver: string, what: string, warning?: string): string {
  return `tellraw {nick} ${JSON.stringify([
    { text: 'Магазин » ', color: 'gold' },
    { text: 'Тебе подарил ', color: 'white' },
    { text: giver, color: 'yellow' },
    { text: `: ${what}`, color: 'white' },
    ...(warning ? [{ text: `\n${warning}`, color: 'red' }] : []),
  ])}`
}

/// Шаблоны выдачи строки заказа: обычные, а для подарка — «Тебе подарил …» вместо «Спасибо за поддержку»
/// (у товаров без благодарности — Когти, паки — сообщение добавляется последней командой). Разбан (proxy) не
/// меняется: забаненный получатель не на CAT, а прокси выполняет только маркер «unban {nick}».
function deliverFor(p: CatalogEntry, gift: string | null): string[] {
  if (!gift || (p.target ?? 'game') !== 'game') return [...p.deliver]
  const what = p.type === 'rank' ? `${p.name} на ${ROLE_DAYS} дней` : p.name
  const thanks = giftTellraw(gift, what, p.type === 'rank' ? p.warning : undefined)
  return [...p.deliver.filter((t) => !t.startsWith('tellraw {nick} ')), thanks]
}

/// Строки выдачи бонуса первой покупки — дописываются к заказу в markPaid, если он действительно первый.
export function firstBonusCommands(claws: number): string[] {
  return [
    `claws deliver {nick} ${claws} wise-{delivery}`,
    `tellraw {nick} ${JSON.stringify([{ text: 'Магазин » ', color: 'gold' }, { text: `+${claws} Когтей за первую покупку!`, color: 'white' }])}`,
  ]
}

// Ник Java Edition: 3–16 символов, латиница, цифры и подчёркивание.
export const NICK_RE = /^[A-Za-z0-9_]{3,16}$/
const MAX_QTY = 20

export interface CheckoutLine {
  slug: string
  qty: number
  name: string
  price: number
  /** Шаблоны выдачи на момент заказа: товар могут убрать из каталога до оплаты. */
  deliver: string[]
  /** Кто выдаёт (снимок). В заказах до разбана поля нет — это game. */
  target?: DeliveryTarget
}

export type CheckoutValidation =
  /// gift — ник дарителя (только если заказ — подарок); bonusClaws — Когти за первую покупку, если заказ окажется
  /// первым оплаченным у ника (только при FLAGS.firstPurchaseBonus и Когтях в корзине). Нет поля — нет значения.
  | { ok: true; nick: string; lines: CheckoutLine[]; total: number; gift?: string; bonusClaws?: number }
  | { ok: false; message: string }

/// Проверка корзины против каталога: цены, существование и продажа товаров сейчас — отсюда, не из браузера.
/// opts.gift — ник дарителя: пусто/null — не подарок.
export function validateCheckout(nick: unknown, items: unknown, opts: SaleOptions & { gift?: unknown } = {}): CheckoutValidation {
  const cleanNick = typeof nick === 'string' ? nick.trim() : ''
  if (!NICK_RE.test(cleanNick)) {
    return { ok: false, message: 'Ник должен быть от 3 до 16 символов: латиница, цифры и _.' }
  }
  const giftRaw = opts.gift ?? ''
  const gift = typeof giftRaw === 'string' ? giftRaw.trim() : null
  if (gift === null || (gift && !NICK_RE.test(gift))) {
    return { ok: false, message: 'Ник дарителя должен быть от 3 до 16 символов: латиница, цифры и _.' }
  }
  if (gift && gift.toLowerCase() === cleanNick.toLowerCase()) {
    return { ok: false, message: 'Ник дарителя совпадает с ником получателя — для покупки себе снимите галочку «Это подарок».' }
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, message: 'Корзина пуста.' }
  }
  const qtyBySlug = new Map<string, number>()
  for (const item of items as Array<{ slug?: unknown; qty?: unknown }>) {
    const slug = typeof item?.slug === 'string' ? item.slug : ''
    const qty = item?.qty
    if (!findForSale(slug, opts)) {
      return { ok: false, message: 'Один из товаров больше не продаётся. Обновите страницу и соберите корзину заново.' }
    }
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      return { ok: false, message: 'Неверное количество товара.' }
    }
    const merged = (qtyBySlug.get(slug) ?? 0) + qty
    if (merged > MAX_QTY) return { ok: false, message: 'Неверное количество товара.' }
    const limit = findProduct(slug)!.maxQty
    // повтор строки в корзине складывается: два «Разбана» отдельными строками — тоже больше лимита
    if (limit !== undefined && merged > limit) {
      return { ok: false, message: `«${findProduct(slug)!.name}» — не больше ${limit} шт. в заказе.` }
    }
    qtyBySlug.set(slug, merged)
  }
  const solo = [...qtyBySlug.keys()].map((s) => findProduct(s)!).find((p) => p.solo)
  if (solo && qtyBySlug.size > 1) {
    return { ok: false, message: `${solo.name} оформляется отдельным заказом — уберите другие товары из корзины.` }
  }
  const lines = [...qtyBySlug].map(([slug, qty]): CheckoutLine => {
    const p = findProduct(slug)!
    return { slug, qty, name: p.name, price: p.price, deliver: deliverFor(p, gift || null), target: p.target ?? 'game' }
  })
  const total = lines.reduce((sum, l) => sum + l.price * l.qty, 0)
  const bonusClaws = [...qtyBySlug].reduce((sum, [slug, qty]) => sum + firstBonusPerUnit(findProduct(slug)!, opts.flags) * qty, 0)
  return { ok: true, nick: cleanNick, lines, total, ...(gift ? { gift } : {}), ...(bonusClaws > 0 ? { bonusClaws } : {}) }
}

/// Команды выдачи оплаченного заказа: по строке на каждую единицу товара (две роли — два срока,
/// два пакета Когтей — два зачисления, у каждой строки свой UUID → свой ref). lineNo уникален в заказе.
/// Шаблоны — из самого заказа (снимок при оформлении); у старых заказов без снимка — из каталога.
/// target — тоже из снимка; в старых заказах его нет, и все они — game (разбана тогда не было).
export function deliveryCommands(lines: readonly Pick<CheckoutLine, 'slug' | 'qty' | 'deliver' | 'target'>[]): Array<{ lineNo: number; template: string; target: DeliveryTarget }> {
  const out: Array<{ lineNo: number; template: string; target: DeliveryTarget }> = []
  let lineNo = 0
  for (const line of lines) {
    const snapshot = line.deliver !== undefined && line.deliver !== null
    const templates = snapshot ? line.deliver : findProduct(line.slug)?.deliver
    if (!templates?.length) throw new Error(`товар ${line.slug} без команд выдачи`)
    const target: DeliveryTarget = line.target === 'proxy' || (!snapshot && findProduct(line.slug)?.target === 'proxy') ? 'proxy' : 'game'
    for (let unit = 0; unit < line.qty; unit++) {
      for (const template of templates) {
        lineNo++
        out.push({ lineNo, template, target })
      }
    }
  }
  return out
}

/// Корзина с разбаном: оформление проверяет, что ник забанен (server/utils/banList.ts).
export function needsBanCheck(lines: readonly Pick<CheckoutLine, 'slug'>[]): boolean {
  return lines.some((l) => findProduct(l.slug)?.type === 'unban')
}
