/// POST /api/admin/promocodes/logout — выход: cookie сессии стирается. Сессия для выхода не нужна
/// (истёкшую тоже надо уметь стереть), но запрос — только со страницы магазина.
import { endAdminSession, requireAdminEnabled, requireSameOrigin } from '../../../utils/promoAdminAuth'

export default defineEventHandler((event) => {
  requireAdminEnabled()
  setHeader(event, 'Cache-Control', 'no-store')
  requireSameOrigin(event)
  endAdminSession(event)
  return { ok: true }
})
