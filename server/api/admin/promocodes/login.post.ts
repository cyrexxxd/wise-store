/// POST /api/admin/promocodes/login { password } — вход в админку промокодов (WEB-005).
/// Перебор ограничен: 5 попыток за 15 минут с адреса и 30 за 15 минут на всех (распределённый перебор).
/// Лимитер живёт в памяти процесса — сбрасывается при перезапуске; у Render один процесс.
import { passwordMatches, requireAdminEnabled, requireSameOrigin, startAdminSession } from '../../../utils/promoAdminAuth'
import { allowRequest } from '../../../utils/rateLimit'

const WINDOW_MS = 15 * 60_000

export default defineEventHandler(async (event) => {
  const password = requireAdminEnabled()
  setHeader(event, 'Cache-Control', 'no-store')
  requireSameOrigin(event)
  if (!allowRequest(`admin-login:${clientIp(event)}`, 5, WINDOW_MS) || !allowRequest('admin-login:all', 30, WINDOW_MS)) {
    throw createError({ statusCode: 429, data: { message: 'Слишком много попыток входа. Подождите 15 минут.' } })
  }
  const body = await readBody<{ password?: unknown }>(event)
  if (!passwordMatches(password, body?.password)) {
    console.warn(`[admin] неверный пароль с ${clientIp(event)}`)
    throw createError({ statusCode: 401, data: { message: 'Неверный пароль.' } })
  }
  startAdminSession(event, password)
  return { ok: true }
})
