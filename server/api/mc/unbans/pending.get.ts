/// GET /api/mc/unbans/pending?limit=N — партия разбанов для CATDeviceProxy: [{ id, nick }], строки становятся claimed.
/// Пока открытых разбанов нет, отвечает [] без обращения к базе (server/utils/unbanQueue.ts).
import { claimProxyPending } from '../../../utils/orders'
import { pollUnbans } from '../../../utils/unbanQueue'

export default defineEventHandler(async (event) => {
  requireServerToken(event)
  const limit = Number(getQuery(event).limit) || 10
  const rows = await pollUnbans(useDb, claimProxyPending, limit)
  return rows.map((r) => ({ id: r.id, nick: r.nick }))
})
