/// GET /api/mc/deliveries/pending?limit=N&online=Nick1,Nick2 — партия выдачи для плагина WiseDelivery: только
/// строки игроков в сети (строки становятся claimed). Пустой online или ни у кого из игроков в сети нет открытых
/// строк — пустой ответ без обращения к базе (server/utils/openWork.ts): опрос идёт каждые 5 с и не должен будить Neon.
/// Формат — контракт плагина (DeliveryDto): { id, nick, uuid, actionKind: "command", payload: "{\"template\":...}" }.
import { pollGameDeliveries } from '../../../utils/openWork'
import { claimPending, NICK_LIST_RE, openGameNicks } from '../../../utils/orders'

export default defineEventHandler(async (event) => {
  requireServerToken(event)
  const query = getQuery(event)
  const limit = Number(query.limit) || 20
  const online = String(query.online ?? '').split(',').map((n) => n.trim()).filter((n) => NICK_LIST_RE.test(n)).slice(0, 500)
  const rows = await pollGameDeliveries(useDb, claimPending, openGameNicks, limit, online)
  return rows.map((r) => ({ id: r.id, nick: r.nick, uuid: null, actionKind: 'command', payload: JSON.stringify({ template: r.command }) }))
})
