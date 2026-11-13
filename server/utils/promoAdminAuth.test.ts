import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ADMIN_COOKIE, ADMIN_SESSION_SECONDS, isSameOrigin, passwordMatches, requireAdmin, sessionKey, signSession, verifySession,
} from './promoAdminAuth'

const PASSWORD = 'correct horse battery staple'

describe('password check', () => {
  it('matches only the exact password; empty config means admin is off', () => {
    expect(passwordMatches(PASSWORD, PASSWORD)).toBe(true)
    expect(passwordMatches(PASSWORD, 'correct horse battery stapl')).toBe(false)
    expect(passwordMatches(PASSWORD, PASSWORD + ' ')).toBe(false)
    expect(passwordMatches(PASSWORD, '')).toBe(false)
    expect(passwordMatches(PASSWORD, 12345)).toBe(false)
    expect(passwordMatches('', '')).toBe(false)
  })
})

describe('session cookie signature', () => {
  const now = 1_800_000_000
  const key = sessionKey(PASSWORD)

  it('a freshly signed session is valid until it expires', () => {
    const token = signSession(key, now + ADMIN_SESSION_SECONDS)
    expect(token).toMatch(/^v1\.\d+\.[A-Za-z0-9_-]{43}$/)
    expect(verifySession(key, token, now)).toBe(true)
    expect(verifySession(key, token, now + ADMIN_SESSION_SECONDS - 1)).toBe(true)
    expect(verifySession(key, token, now + ADMIN_SESSION_SECONDS)).toBe(false)
  })

  it('rejects a forged signature, an extended expiry and garbage', () => {
    const token = signSession(key, now + 3600)
    const [v, exp, sig] = token.split('.')
    const flipped = sig!.slice(0, -1) + (sig!.endsWith('A') ? 'B' : 'A')
    expect(verifySession(key, `${v}.${exp}.${flipped}`, now)).toBe(false)
    // срок продлён вручную — подпись больше не сходится
    expect(verifySession(key, `${v}.${Number(exp) + 3600}.${sig}`, now)).toBe(false)
    for (const bad of [undefined, '', 'v1', 'v1.abc.def', `v2.${exp}.${sig}`, 42]) expect(verifySession(key, bad, now)).toBe(false)
  })

  it('a validly signed cookie that lives longer than a login gives is still refused', () => {
    expect(verifySession(key, signSession(key, now + 365 * 86400), now)).toBe(false)
  })

  it('changing the password invalidates every session', () => {
    const token = signSession(key, now + 3600)
    expect(verifySession(sessionKey('new password'), token, now)).toBe(false)
  })
})

describe('same-origin check for POST/DELETE', () => {
  it('accepts only the site itself', () => {
    expect(isSameOrigin('https://wisepvp.net', 'wisepvp.net', 'same-origin')).toBe(true)
    expect(isSameOrigin('http://localhost:3000', 'localhost:3000', undefined)).toBe(true)
    expect(isSameOrigin('https://evil.example', 'wisepvp.net', undefined)).toBe(false)
    expect(isSameOrigin('https://wisepvp.net.evil.example', 'wisepvp.net', undefined)).toBe(false)
    expect(isSameOrigin('https://wisepvp.net', 'wisepvp.net', 'cross-site')).toBe(false)
    expect(isSameOrigin(undefined, 'wisepvp.net', undefined)).toBe(false)
    expect(isSameOrigin('null', 'wisepvp.net', undefined)).toBe(false)
  })
})

// ─── обработчики с подменёнными глобалами Nitro ───

interface FakeEvent {
  method: string
  headers: Record<string, string>
  cookies: Record<string, string>
  body?: unknown
  set: Array<{ name: string; value: string; opts: Record<string, unknown> }>
}
const event = (over: Partial<FakeEvent> = {}): FakeEvent => ({ method: 'GET', headers: { host: 'wisepvp.net' }, cookies: {}, set: [], ...over })
let config: Record<string, unknown> = {}

beforeAll(() => {
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('useRuntimeConfig', () => config)
  vi.stubGlobal('createError', (o: { statusCode: number; statusMessage?: string; data?: { message?: string } }) =>
    Object.assign(new Error(o.data?.message ?? o.statusMessage ?? 'error'), o))
  vi.stubGlobal('getHeader', (e: FakeEvent, name: string) => e.headers[name.toLowerCase()])
  vi.stubGlobal('getRequestHost', (e: FakeEvent) => e.headers.host)
  vi.stubGlobal('getCookie', (e: FakeEvent, name: string) => e.cookies[name])
  vi.stubGlobal('setCookie', (e: FakeEvent, name: string, value: string, opts: Record<string, unknown>) => e.set.push({ name, value, opts }))
  vi.stubGlobal('deleteCookie', (e: FakeEvent, name: string, opts: Record<string, unknown>) => e.set.push({ name, value: '', opts }))
  vi.stubGlobal('setHeader', () => {})
  vi.stubGlobal('readBody', async (e: FakeEvent) => e.body)
  vi.stubGlobal('clientIp', (e: FakeEvent) => e.headers['cf-connecting-ip'] ?? '10.0.0.1')
})
afterAll(() => vi.unstubAllGlobals())
beforeEach(() => {
  config = { adminPassword: PASSWORD }
})

describe('requireAdmin', () => {
  const validCookie = () => ({ [ADMIN_COOKIE]: signSession(sessionKey(PASSWORD), Math.floor(Date.now() / 1000) + 3600) })

  it('401 without a session or with a forged one', () => {
    expect(() => requireAdmin(event() as never)).toThrow(expect.objectContaining({ statusCode: 401 }))
    const forged = { [ADMIN_COOKIE]: signSession(sessionKey('guess'), Math.floor(Date.now() / 1000) + 3600) }
    expect(() => requireAdmin(event({ cookies: forged }) as never)).toThrow(expect.objectContaining({ statusCode: 401 }))
  })

  it('a valid session passes for reading', () => {
    expect(() => requireAdmin(event({ cookies: validCookie() }) as never)).not.toThrow()
  })

  it('changes need the same origin even with a valid session (CSRF)', () => {
    const post = { method: 'POST', cookies: validCookie() }
    expect(() => requireAdmin(event(post) as never)).toThrow(expect.objectContaining({ statusCode: 403 }))
    expect(() => requireAdmin(event({ ...post, headers: { host: 'wisepvp.net', origin: 'https://evil.example' } }) as never))
      .toThrow(expect.objectContaining({ statusCode: 403 }))
    expect(() => requireAdmin(event({ ...post, method: 'DELETE', headers: { host: 'wisepvp.net', origin: 'https://wisepvp.net' } }) as never))
      .not.toThrow()
  })

  it('404 when no admin password is configured — even with a once-valid cookie', () => {
    config = { adminPassword: '' }
    expect(() => requireAdmin(event({ cookies: validCookie() }) as never)).toThrow(expect.objectContaining({ statusCode: 404 }))
  })
})

describe('login endpoint', () => {
  const sameSite = (ip: string, password: unknown) =>
    event({ method: 'POST', headers: { host: 'wisepvp.net', origin: 'https://wisepvp.net', 'cf-connecting-ip': ip }, body: { password } })
  const login = async (e: FakeEvent) => (await import('../api/admin/promocodes/login.post')).default(e as never)

  it('a wrong password is 401 and sets no cookie', async () => {
    const e = sameSite('10.1.0.1', 'wrong')
    await expect(login(e)).rejects.toMatchObject({ statusCode: 401, message: 'Неверный пароль.' })
    expect(e.set).toEqual([])
  })

  it('the right password sets an HttpOnly, Secure, SameSite=Strict session cookie for /api/admin only', async () => {
    const e = sameSite('10.1.0.2', PASSWORD)
    await expect(login(e)).resolves.toEqual({ ok: true })
    expect(e.set).toHaveLength(1)
    const c = e.set[0]!
    expect(c.name).toBe(ADMIN_COOKIE)
    expect(c.opts).toMatchObject({ httpOnly: true, secure: true, sameSite: 'strict', path: '/api/admin', maxAge: ADMIN_SESSION_SECONDS })
    expect(verifySession(sessionKey(PASSWORD), c.value, Math.floor(Date.now() / 1000))).toBe(true)
  })

  it('password guessing is cut off after 5 attempts per address in 15 minutes', async () => {
    for (let i = 0; i < 5; i++) await expect(login(sameSite('10.1.0.3', `guess${i}`))).rejects.toMatchObject({ statusCode: 401 })
    // шестая — даже с верным паролем — 429
    await expect(login(sameSite('10.1.0.3', PASSWORD))).rejects.toMatchObject({ statusCode: 429 })
  })

  it('a login form posted from another site is refused before the password is checked', async () => {
    const e = event({ method: 'POST', headers: { host: 'wisepvp.net', origin: 'https://evil.example' }, body: { password: PASSWORD } })
    await expect(login(e)).rejects.toMatchObject({ statusCode: 403 })
    expect(e.set).toEqual([])
  })

  it('admin off (no password configured) → 404', async () => {
    config = { adminPassword: '' }
    await expect(login(sameSite('10.1.0.4', ''))).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('admin list endpoint', () => {
  it('answers 401 without a session and never reaches the database', async () => {
    const useDb = vi.fn()
    vi.stubGlobal('useDb', useDb)
    const handler = (await import('../api/admin/promocodes/index.get')).default
    await expect(handler(event() as never)).rejects.toMatchObject({ statusCode: 401 })
    expect(useDb).not.toHaveBeenCalled()
  })
})
