/// Промокоды (WEB-005): нормализация кода, проверка ограничений и расчёт скидки — чистые функции без Nitro
/// и базы, тестируются обычным vitest (promocodes.test.ts). Цены, slug и типы товаров — только из каталога
/// (строки validateCheckout), браузер присылает лишь строку кода: подменить скидку или цену он не может.
///
/// Резерв/списание использований и работа с таблицами — в promoReservations.ts.
import { CATALOG, findProduct, type CheckoutLine, type StoreProduct } from './catalog'

/// Меньше этой суммы счёт не выставляется (решение владельца): скидка урезается так, чтобы к оплате
/// осталось не меньше 100 ₸, — даже «100%» не превращает заказ в бесплатный.
export const MIN_INVOICE_KZT = 100

/// Сколько держится резерв использования с момента создания заказа. Счёт Kaspi живёт 24 ч, фоновая
/// сверка ищет потерянный (lost) счёт до 25 ч (kaspiOrdersToSync) — после этого неоплаченный заказ
/// лимит кода больше не занимает. Тот же срок для Robokassa: её неоплаченные счета никто не сверяет.
export const PROMO_HOLD_HOURS = 25

export type PromoKind = 'percent' | 'fixed'
export type PromoScope = 'all' | 'type' | 'slugs'
export type ProductType = StoreProduct['type']

export interface PromoRule {
  kind: PromoKind
  /// percent — 1…100 (%), fixed — целые тенге
  value: number
  scope: PromoScope
  /// только для scope = 'type'
  scopeType: ProductType | null
  /// только для scope = 'slugs'
  scopeSlugs: string[] | null
}

/// Код в базе и в сравнении — верхним регистром, без пробелов по краям. Латиница, цифры, «-» и «_»:
/// код диктуют на стримах, кириллица и похожие буквы (С/C) путали бы покупателей.
export const PROMO_CODE_RE = /^[A-Z0-9_-]{3,32}$/

export function normalizePromoCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const code = raw.trim().toUpperCase()
  return PROMO_CODE_RE.test(code) ? code : null
}

/// Почему код не применился. Тексты покупателю — нейтральные: «нет такого», «выключен», «истёк» и «исчерпан»
/// звучат одинаково, чтобы перебором нельзя было узнать, какие коды существовали.
export type PromoFailure = 'not_found' | 'inactive' | 'expired' | 'exhausted' | 'not_applicable' | 'no_discount'

export const PROMO_MESSAGES: Record<PromoFailure, string> = {
  not_found: 'Промокод не найден или больше не действует.',
  inactive: 'Промокод не найден или больше не действует.',
  expired: 'Промокод не найден или больше не действует.',
  exhausted: 'Промокод не найден или больше не действует.',
  not_applicable: 'Промокод не действует на товары в корзине.',
  no_discount: 'Промокод не уменьшает сумму этой корзины.',
}

/// Отказ применить код — и в превью, и при оформлении. Оформление с таким отказом счёт НЕ выставляет:
/// покупатель сам убирает код и подтверждает оплату по полной цене.
export class PromoError extends Error {
  constructor(readonly reason: PromoFailure) {
    super(PROMO_MESSAGES[reason])
  }
}

/// Ограничения кода, не зависящие от корзины: выключен, истёк, исчерпан. taken — оплаченные использования
/// плюс действующие резервы (неоплаченные заказы, ещё держащие место).
export function promoUnusableReason(p: { active: boolean; expiresAt: Date | null; maxUses: number | null }, taken: number,
  now = new Date()): PromoFailure | null {
  if (!p.active) return 'inactive'
  if (p.expiresAt && p.expiresAt.getTime() <= now.getTime()) return 'expired'
  if (p.maxUses !== null && taken >= p.maxUses) return 'exhausted'
  return null
}

/// Подходит ли товар под область действия кода. Тип берётся из каталога по slug (в строке заказа его нет).
/// Разбан — только по коду, явно привязанному к нему (scope 'slugs' со slug 'unban'): «все товары» его не
/// включают, а тип 'unban' в области «тип» выбрать нельзя (только роли и Когти).
export function lineMatches(rule: Pick<PromoRule, 'scope' | 'scopeType' | 'scopeSlugs'>, slug: string,
  typeOf: (slug: string) => ProductType | undefined = (s) => findProduct(s)?.type): boolean {
  if (rule.scope === 'all') return typeOf(slug) !== 'unban'
  if (rule.scope === 'type') return rule.scopeType !== null && typeOf(slug) === rule.scopeType
  return rule.scopeSlugs?.includes(slug) ?? false
}

export interface PromoCalc {
  /// сумма корзины до скидки
  subtotal: number
  /// сумма подходящих под код строк
  eligible: number
  discount: number
  /// к оплате (это и есть orders.amount_kzt, его сверяет markPaid)
  total: number
}

/// Скидка по коду на строки корзины:
///  1. подходящие строки — по slug или типу каталога (rank — роли, currency — Когти);
///  2. процент — от суммы подходящих строк, до целого тенге по обычному округлению (половина — вверх);
///     фикс — не больше суммы подходящих строк;
///  3. скидка не опускает счёт ниже MIN_INVOICE_KZT.
/// Нет подходящих строк — not_applicable; скидка вышла нулевой (корзина уже на минимуме) — no_discount:
/// иначе заказ занял бы место в лимите кода, не получив ничего.
export function computePromoDiscount(rule: PromoRule, lines: readonly Pick<CheckoutLine, 'slug' | 'qty' | 'price'>[],
  typeOf?: (slug: string) => ProductType | undefined): { ok: true; calc: PromoCalc } | { ok: false; reason: PromoFailure } {
  let subtotal = 0
  let eligible = 0
  for (const l of lines) {
    const sum = l.price * l.qty
    subtotal += sum
    if (lineMatches(rule, l.slug, typeOf)) eligible += sum
  }
  if (eligible <= 0) return { ok: false, reason: 'not_applicable' }
  // целочисленно: eligible·value — целое, +50 и деление нацело дают округление половины вверх без float-хвостов
  const raw = rule.kind === 'percent' ? Math.floor((eligible * rule.value + 50) / 100) : rule.value
  const discount = Math.max(0, Math.min(raw, eligible, subtotal - MIN_INVOICE_KZT))
  if (discount <= 0) return { ok: false, reason: 'no_discount' }
  return { ok: true, calc: { subtotal, eligible, discount, total: subtotal - discount } }
}

// ─── ввод из админки ───

export interface PromoInput extends PromoRule {
  code: string
  expiresAt: Date | null
  maxUses: number | null
}

const MAX_FIXED_KZT = 1_000_000
const MAX_USES = 1_000_000

/// Проверка формы создания кода. Область — ровно одно из трёх: все товары, тип каталога или список slug
/// (неоднозначное «тип + список» не принимается). slug — только существующие в каталоге.
export function parsePromoInput(body: unknown, now = new Date()): { ok: true; value: PromoInput } | { ok: false; message: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const code = normalizePromoCode(b.code)
  if (!code) return { ok: false, message: 'Код: 3–32 символа, латиница, цифры, «-» и «_».' }

  const kind = b.kind === 'percent' || b.kind === 'fixed' ? b.kind : null
  if (!kind) return { ok: false, message: 'Выберите тип скидки: процент или сумма.' }
  const value = Number(b.value)
  if (!Number.isInteger(value) || value < 1 || value > (kind === 'percent' ? 100 : MAX_FIXED_KZT)) {
    return { ok: false, message: kind === 'percent' ? 'Процент — целое число от 1 до 100.' : `Сумма скидки — целое число тенге от 1 до ${MAX_FIXED_KZT}.` }
  }

  const scope = b.scope === 'all' || b.scope === 'type' || b.scope === 'slugs' ? b.scope : null
  if (!scope) return { ok: false, message: 'Выберите, на что действует код.' }
  let scopeType: ProductType | null = null
  let scopeSlugs: string[] | null = null
  if (scope === 'type') {
    if (b.scopeType !== 'rank' && b.scopeType !== 'currency') return { ok: false, message: 'Выберите тип товаров: роли или Когти.' }
    scopeType = b.scopeType
  }
  if (scope === 'slugs') {
    const raw = Array.isArray(b.scopeSlugs) ? b.scopeSlugs : []
    const slugs = [...new Set(raw.filter((s): s is string => typeof s === 'string'))]
    if (!slugs.length) return { ok: false, message: 'Отметьте хотя бы один товар.' }
    const unknown = slugs.find((s) => !findProduct(s))
    if (unknown) return { ok: false, message: `Товара ${unknown} нет в каталоге.` }
    // порядок как в каталоге — список в админке читается одинаково
    scopeSlugs = CATALOG.map((p) => p.slug).filter((s) => slugs.includes(s))
  }

  let expiresAt: Date | null = null
  if (b.expiresAt !== null && b.expiresAt !== undefined && b.expiresAt !== '') {
    const t = typeof b.expiresAt === 'string' ? Date.parse(b.expiresAt) : NaN
    if (!Number.isFinite(t)) return { ok: false, message: 'Не понял дату окончания.' }
    if (t <= now.getTime()) return { ok: false, message: 'Дата окончания уже прошла.' }
    expiresAt = new Date(t)
  }

  let maxUses: number | null = null
  if (b.maxUses !== null && b.maxUses !== undefined && b.maxUses !== '') {
    const n = Number(b.maxUses)
    if (!Number.isInteger(n) || n < 1 || n > MAX_USES) return { ok: false, message: 'Лимит использований — целое число от 1 или пусто (без лимита).' }
    maxUses = n
  }

  return { ok: true, value: { code, kind, value, scope, scopeType, scopeSlugs, expiresAt, maxUses } }
}
