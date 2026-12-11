/// POST /api/orders/<InvId>/qr?t=<token> — новый QR Kaspi для того же заказа, когда прежний истёк (не отсканировали
/// за отведённые Kaspi минуты). Сначала ВСЕГДА сверяет прежний QR (даже уже помеченный qr_expired): оплачен — новый не
/// нужен; отсканирован и подтверждается (Wait) или ещё действует — отказ. Новый QR на ту же сумму заменяет прежний в
/// заказе (provider_ref) — атомарно и только из qr_expired с тем же прежним ref (setKaspiQr).
/// Отменённый покупателем QR не обновляется (резерв промокода уже освобождён) — заказ оформляют заново.
import { createQr, isQrRef, KaspiPosError, kaspiUserMessage } from '../../../utils/kaspipos'
import { syncKaspiPosOrder } from '../../../utils/kaspiposSync'
import { markOpenWorkDirty } from '../../../utils/openWork'
import { orderAgeSeconds, orderByToken, QR_REFRESH_MAX_AGE_SECONDS, setKaspiQr, UUID_RE } from '../../../utils/orders'
import { allowRequest } from '../../../utils/rateLimit'

export default defineEventHandler(async (event) => {
  const invId = Number(getRouterParam(event, 'id'))
  const token = String(getQuery(event).t ?? '')
  if (!Number.isSafeInteger(invId) || invId < 1 || !UUID_RE.test(token)) throw createError({ statusCode: 404, statusMessage: 'not found' })
  if (!allowRequest(`qr:${clientIp(event)}`, 5, 60_000)) {
    throw createError({ statusCode: 429, data: { message: 'Слишком много попыток. Подождите минуту.' } })
  }
  const kaspipos = !kaspiPosDead() ? useKaspiPos() : null
  if (!kaspipos) throw createError({ statusCode: 503, data: { message: 'Оплата через Kaspi временно недоступна. Попробуйте позже.' } })
  const db = await useDb()
  let order = await orderByToken(db, invId, token)
  if (!order) throw createError({ statusCode: 404, statusMessage: 'not found' })
  if (order.provider !== 'kaspipos' || !isQrRef(order.providerRef) || orderAgeSeconds(order) >= QR_REFRESH_MAX_AGE_SECONDS) {
    throw createError({ statusCode: 409, data: { message: 'Для этого заказа новый QR не выдаётся — оформите заказ заново.' } })
  }
  const allowTestDelivery = String(useRuntimeConfig().deliveryAllowTest) === '1'
  try {
    if (order.status === 'pending') {
      // прежний QR: вдруг оплачен или как раз подтверждается
      const qrExpiresAtMs = order.kaspiQrExpires ? Date.parse(order.kaspiQrExpires) : null
      await syncKaspiPosOrder(db, kaspipos, kaspiposFetch, { invId, providerRef: order.providerRef, ageSeconds: orderAgeSeconds(order), qrExpiresAtMs }, { allowTestDelivery })
      order = (await orderByToken(db, invId, token)) ?? order
    }
    if (order.status !== 'pending') return { ok: true }
    if (order.providerStatus !== 'qr_expired') {
      throw createError({ statusCode: 409, data: { message: order.providerStatus === 'cancelled'
        ? 'Оплата отменена в Kaspi — оформите заказ заново.'
        : 'Текущий QR ещё действует — отсканируйте его.' } })
    }
    const qr = await createQr(kaspipos, kaspiposFetch, order.amountKzt)
    markKaspiPosAlive()
    // заказ оплатили или QR обновили параллельно — новый QR не записывается (страница перечитает заказ)
    if (await setKaspiQr(db, invId, qr, order.providerRef)) markOpenWorkDirty()
    return { ok: true }
  } catch (error) {
    if (error && typeof error === 'object' && 'statusCode' in error && !(error instanceof KaspiPosError)) throw error
    if (error instanceof KaspiPosError && error.sessionDead) markKaspiPosDead(error.message)
    console.error(`[orders] новый QR для заказа ${invId} не создан`, error instanceof Error ? error.message : error)
    throw createError({ statusCode: 502, data: { message: kaspiUserMessage(error) } })
  }
})
