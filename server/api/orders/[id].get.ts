/// GET /api/orders/<InvId>?t=<token> — статус заказа для страницы ожидания оплаты Kaspi.
/// Если заказ kaspipos ещё не оплачен, не чаще раза в 10 с сам сверяется с Kaspi (фоновая сверка медленнее).
/// Неоплаченный заказ другого провайдера больше никто не сверяет — отдаётся завершённым (payPageState).
/// Заказ с QR (с 2026-12-11) отдаёт qr: картинку (SVG), ссылку для телефона, срок и когда можно попросить новый QR.
import { renderSVG } from 'uqr'
import { isQrRef, KaspiPosError, QR_EXPIRE_GRACE_MS, qrPayLink } from '../../utils/kaspipos'
import { syncKaspiPosOrder } from '../../utils/kaspiposSync'
import { orderAgeSeconds, orderByToken, payPageState, QR_REFRESH_MAX_AGE_SECONDS, UUID_RE } from '../../utils/orders'

const lastCheck = new Map<number, number>()

export default defineEventHandler(async (event) => {
  const invId = Number(getRouterParam(event, 'id'))
  const token = String(getQuery(event).t ?? '')
  if (!Number.isSafeInteger(invId) || invId < 1 || !UUID_RE.test(token)) throw createError({ statusCode: 404, statusMessage: 'not found' })
  const db = await useDb()
  let order = await orderByToken(db, invId, token)
  if (!order) throw createError({ statusCode: 404, statusMessage: 'not found' })

  const now = Date.now()
  const kaspipos = order.provider === 'kaspipos' ? useKaspiPos() : null
  if (order.status === 'pending' && kaspipos && !kaspiPosDead() && now - (lastCheck.get(invId) ?? 0) > 10_000
    && !(order.providerRef === null && order.providerStatus === 'error') && order.providerStatus !== 'qr_expired') {
    lastCheck.set(invId, now)
    if (lastCheck.size > 5000) lastCheck.clear()
    try {
      const qrExpiresAtMs = order.kaspiQrExpires ? Date.parse(order.kaspiQrExpires) : null
      await syncKaspiPosOrder(db, kaspipos, kaspiposFetch, { invId, providerRef: order.providerRef, ageSeconds: orderAgeSeconds(order, now), qrExpiresAtMs },
        { allowTestDelivery: String(useRuntimeConfig().deliveryAllowTest) === '1' })
      markKaspiPosAlive()
      order = (await orderByToken(db, invId, token)) ?? order
    } catch (error) {
      if (error instanceof KaspiPosError && error.sessionDead) markKaspiPosDead(error.message)
      console.warn(`[orders] сверка Kaspi для заказа ${invId} не удалась`, error instanceof Error ? error.message : error)
    }
  }

  const { state, providerStatus, legacy } = payPageState(order)
  let qr: { svg: string; payUrl: string; expiresAt: string; refreshAfter: string; canRefresh: boolean } | undefined
  if (state === 'pending' && isQrRef(order.providerRef) && order.kaspiQr && order.kaspiQrExpires) {
    const expiresMs = Date.parse(order.kaspiQrExpires)
    qr = {
      svg: renderSVG(order.kaspiQr, { border: 2 }),
      payUrl: qrPayLink(order.kaspiQr),
      expiresAt: order.kaspiQrExpires,
      refreshAfter: new Date(expiresMs + QR_EXPIRE_GRACE_MS).toISOString(),
      // кнопка «Новый QR» — только пока заказу меньше суток; раньше refreshAfter сервер всё равно откажет
      canRefresh: orderAgeSeconds(order, now) < QR_REFRESH_MAX_AGE_SECONDS,
    }
  }
  return { invId: order.invId, state, providerStatus, amount: order.amountKzt, test: order.isTest, legacy, qr }
})
