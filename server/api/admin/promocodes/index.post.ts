/// POST /api/admin/promocodes { code, kind, value, scope, scopeType?, scopeSlugs?, expiresAt?, maxUses? } — новый код.
/// Проверка формы — parsePromoInput; база дублирует её CHECK-ами. Код с таким именем (даже выключенный) — 409.
import { requireAdmin } from '../../../utils/promoAdminAuth'
import { parsePromoInput } from '../../../utils/promocodes'
import { createPromoCode } from '../../../utils/promoReservations'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const parsed = parsePromoInput(await readBody(event))
  if (!parsed.ok) throw createError({ statusCode: 400, data: { message: parsed.message } })
  const db = await useDb()
  const id = await createPromoCode(db, parsed.value)
  if (id === null) throw createError({ statusCode: 409, data: { message: `Код ${parsed.value.code} уже есть (в том числе выключенные — имена не переиспользуются).` } })
  console.info(`[admin] создан промокод ${parsed.value.code} (#${id})`)
  return { id }
})
