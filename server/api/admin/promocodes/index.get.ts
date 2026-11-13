/// GET /api/admin/promocodes — список кодов со счётчиками (оплачено / в резерве) и товары каталога для формы.
/// Данных заказов и покупателей здесь нет.
import { publicProducts } from '../../../utils/catalog'
import { requireAdmin } from '../../../utils/promoAdminAuth'
import { listPromoCodes } from '../../../utils/promoReservations'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const db = await useDb()
  return {
    codes: await listPromoCodes(db),
    products: publicProducts().map((p) => ({ slug: p.slug, name: p.name, type: p.type })),
  }
})
