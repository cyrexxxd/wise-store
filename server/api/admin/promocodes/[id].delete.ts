/// DELETE /api/admin/promocodes/<id> — выключить код. Строка не удаляется: на неё ссылаются заказы и резервы.
/// Уже выставленные с кодом счета оплачиваются как есть; новые заказы с ним не оформляются.
import { requireAdmin } from '../../../utils/promoAdminAuth'
import { disablePromoCode } from '../../../utils/promoReservations'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const id = Number(getRouterParam(event, 'id'))
  if (!Number.isSafeInteger(id) || id < 1) throw createError({ statusCode: 404, statusMessage: 'not found' })
  const db = await useDb()
  if (!(await disablePromoCode(db, id))) throw createError({ statusCode: 404, data: { message: 'Код не найден.' } })
  console.info(`[admin] промокод #${id} выключен`)
  return { ok: true }
})
