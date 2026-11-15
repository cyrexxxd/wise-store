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

/// Контракт витрины — тот же, что PublicProduct в app/composables/useCatalogApi.ts.
export interface StoreProduct {
  slug: string
  name: string
  description: string
  type: 'rank' | 'currency' | 'unban'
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
}

/// Кто выдаёт строку: game — WiseDelivery на CAT (игрок в сети), proxy — CATDeviceProxy на прокси (разбан).
export type DeliveryTarget = 'game' | 'proxy'

export interface CatalogEntry extends StoreProduct {
  /** Шаблоны команд выдачи; {nick} и {delivery} подставляет плагин. */
  deliver: string[]
  /** Кто выдаёт; по умолчанию game. */
  target?: DeliveryTarget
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
]

/// Наружу — без шаблонов выдачи и адресата: покупателю они не нужны.
export function publicProducts(type?: string): StoreProduct[] {
  return CATALOG.filter((p) => !type || p.type === type).map(({ deliver: _deliver, target: _target, ...pub }) => pub)
}

export function findProduct(slug: string): CatalogEntry | undefined {
  return CATALOG.find((p) => p.slug === slug)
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
  | { ok: true; nick: string; lines: CheckoutLine[]; total: number }
  | { ok: false; message: string }

/// Проверка корзины против каталога: цены и существование товаров — отсюда, не из браузера.
export function validateCheckout(nick: unknown, items: unknown): CheckoutValidation {
  const cleanNick = typeof nick === 'string' ? nick.trim() : ''
  if (!NICK_RE.test(cleanNick)) {
    return { ok: false, message: 'Ник должен быть от 3 до 16 символов: латиница, цифры и _.' }
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, message: 'Корзина пуста.' }
  }
  const qtyBySlug = new Map<string, number>()
  for (const item of items as Array<{ slug?: unknown; qty?: unknown }>) {
    const slug = typeof item?.slug === 'string' ? item.slug : ''
    const qty = item?.qty
    if (!findProduct(slug)) {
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
    return { slug, qty, name: p.name, price: p.price, deliver: [...p.deliver], target: p.target ?? 'game' }
  })
  const total = lines.reduce((sum, l) => sum + l.price * l.qty, 0)
  return { ok: true, nick: cleanNick, lines, total }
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
