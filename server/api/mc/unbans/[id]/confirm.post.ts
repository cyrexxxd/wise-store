/// POST /api/mc/unbans/{id}/confirm { success, error } → 204. Только строки разбана (target proxy).
/// Неудача (в том числе «not banned» — активного бана уже нет) — одна тревога владельцу в Discord при переходе
/// строки в failed; повтор того же подтверждения безопасен и тревогу не дублирует.
import { confirmProxyDelivery, UUID_RE } from '../../../../utils/orders'

export default defineEventHandler(async (event) => {
  requireServerToken(event)
  const id = getRouterParam(event, 'id') ?? ''
  if (!UUID_RE.test(id)) throw createError({ statusCode: 400, statusMessage: 'bad id' })
  const body = await readBody<{ success?: unknown; error?: unknown }>(event)
  if (typeof body?.success !== 'boolean') throw createError({ statusCode: 400, statusMessage: 'success required' })
  const error = typeof body.error === 'string' ? body.error.slice(0, 200) : null
  const found = await confirmProxyDelivery(await useDb(), id, body.success, error)
  if (!found) throw createError({ statusCode: 404, statusMessage: 'unknown unban' })
  setResponseStatus(event, 204)
  return null
})
