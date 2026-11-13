/// POST /api/mc/bans { names: string[] } — полный список забаненных ников от CATDeviceProxy (LiteBans на прокси):
/// раз в 60 с и сразу после бана/разбана. Заменяет список в памяти (server/utils/banList.ts), в базу НЕ пишет.
/// Ники не по формату Java (Bedrock с точкой и т.п.) пропускаются: разбан на них всё равно не купить.
/// Ответ 200 { accepted, skipped }.
import { BAN_LIST_MAX, setBanList } from '../../utils/banList'
import { NICK_LIST_RE } from '../../utils/orders'

export default defineEventHandler(async (event) => {
  requireServerToken(event)
  const body = await readBody<{ names?: unknown }>(event)
  const raw = body?.names
  if (!Array.isArray(raw)) throw createError({ statusCode: 400, statusMessage: 'names required' })
  if (raw.length > BAN_LIST_MAX) throw createError({ statusCode: 413, statusMessage: 'too many names' })
  const names = raw.filter((n): n is string => typeof n === 'string' && NICK_LIST_RE.test(n))
  const accepted = setBanList(names)
  return { accepted, skipped: raw.length - names.length }
})
