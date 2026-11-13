/// Доступ к админке промокодов (WEB-005). Пароль — приватная runtimeConfig adminPassword (NUXT_ADMIN_PASSWORD,
/// только в env Render). Пароль не задан — админка выключена целиком: API отвечает 404, как будто его нет.
///
/// После входа — cookie-сессия «v1.<срок>.<HMAC>», HttpOnly, SameSite=Strict, Secure вне dev, путь /api/admin
/// (страница её не видит и не носит по сайту). Ключ подписи выводится из пароля через scrypt:
///  - смена пароля в Render сразу обнуляет все сессии — отдельного секрета и списка сессий не нужно;
///  - по украденной cookie пароль не подобрать быстро: каждая попытка — дорогой scrypt, а не один HMAC.
/// POST/DELETE дополнительно проверяют, что запрос пришёл со страницы этого же сайта (Origin + Sec-Fetch-Site):
/// SameSite=Strict уже не пускает cookie с чужих сайтов, это второй замок от CSRF.
///
/// Чистые части (сравнение пароля, подпись, origin) — отдельными функциями, тестируются без Nitro.
import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'

export const ADMIN_COOKIE = 'wise_admin'
export const ADMIN_SESSION_SECONDS = 12 * 3600
const COOKIE_PATH = '/api/admin'
const SCRYPT_SALT = 'wise-store/admin-session/v1'

/// Сравнение за постоянное время: обе стороны сначала сводятся к SHA-256 одной длины, поэтому по времени
/// ответа не узнать ни длину пароля, ни совпавший префикс.
export function passwordMatches(expected: string, got: unknown): boolean {
  if (!expected || typeof got !== 'string' || !got) return false
  const a = createHash('sha256').update(expected, 'utf8').digest()
  const b = createHash('sha256').update(got, 'utf8').digest()
  return timingSafeEqual(a, b)
}

let keyCache: { password: string; key: Buffer } | null = null

/// Ключ подписи сессий из пароля. scrypt ~50 мс — считается один раз на процесс (и заново после смены пароля).
export function sessionKey(password: string): Buffer {
  if (keyCache?.password !== password) {
    keyCache = { password, key: scryptSync(password, SCRYPT_SALT, 32, { N: 16384, r: 8, p: 1 }) }
  }
  return keyCache.key
}

export function signSession(key: Buffer, expSec: number): string {
  const body = `v1.${expSec}`
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`
}

/// Сессия действительна: формат, подпись (за постоянное время) и срок — не истёк и не дальше, чем выдаёт вход
/// (cookie «на год вперёд» с верной подписью подделать нельзя, но и принимать такую незачем).
export function verifySession(key: Buffer, token: unknown, nowSec: number): boolean {
  const m = typeof token === 'string' ? /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token) : null
  if (!m) return false
  const exp = Number(m[1])
  if (exp <= nowSec || exp > nowSec + ADMIN_SESSION_SECONDS + 60) return false
  const want = createHmac('sha256', key).update(`v1.${exp}`).digest()
  const got = Buffer.from(m[2]!, 'base64url')
  return got.length === want.length && timingSafeEqual(got, want)
}

/// Запрос со страницы этого же сайта: Origin совпадает с Host, а Sec-Fetch-Site (если браузер его шлёт) — same-origin.
/// Без Origin — отказ: браузеры шлют его во всех POST/DELETE из fetch, а скрипту без браузера cookie и так не достать.
export function isSameOrigin(origin: string | undefined, host: string | undefined, fetchSite: string | undefined): boolean {
  if (fetchSite && fetchSite !== 'same-origin') return false
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host.trim().toLowerCase()
  } catch {
    return false
  }
}

// ─── обёртки для обработчиков Nitro ───

/// Пароль админки или 404, если админка выключена (NUXT_ADMIN_PASSWORD не задан).
export function requireAdminEnabled(): string {
  const password = String(useRuntimeConfig().adminPassword || '')
  if (!password) throw createError({ statusCode: 404, statusMessage: 'not found' })
  return password
}

export function requireSameOrigin(event: H3Event): void {
  if (!isSameOrigin(getHeader(event, 'origin'), getRequestHost(event), getHeader(event, 'sec-fetch-site'))) {
    throw createError({ statusCode: 403, data: { message: 'Запрос не со страницы магазина.' } })
  }
}

/// Каждый админ-эндпоинт начинает с этого: админка включена, сессия действительна, для изменений — same-origin.
/// Ответы админки не кэшируются.
export function requireAdmin(event: H3Event): void {
  const password = requireAdminEnabled()
  setHeader(event, 'Cache-Control', 'no-store')
  if (event.method !== 'GET' && event.method !== 'HEAD') requireSameOrigin(event)
  if (!verifySession(sessionKey(password), getCookie(event, ADMIN_COOKIE), Math.floor(Date.now() / 1000))) {
    throw createError({ statusCode: 401, data: { message: 'Войдите заново.' } })
  }
}

const cookieOpts = () => ({ httpOnly: true, secure: !import.meta.dev, sameSite: 'strict' as const, path: COOKIE_PATH })

export function startAdminSession(event: H3Event, password: string): void {
  const exp = Math.floor(Date.now() / 1000) + ADMIN_SESSION_SECONDS
  setCookie(event, ADMIN_COOKIE, signSession(sessionKey(password), exp), { ...cookieOpts(), maxAge: ADMIN_SESSION_SECONDS })
}

export function endAdminSession(event: H3Event): void {
  deleteCookie(event, ADMIN_COOKIE, cookieOpts())
}
