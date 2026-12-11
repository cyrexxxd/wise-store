/// Применение статуса счёта Kaspi (кассир, kaspipos) к заказу — общий путь для страницы ожидания и фоновой
/// сверки. Вебхуков у Kaspi нет: оплату узнаём только опросом. Идемпотентно: повтор paid → already_paid.
/// Песочницы нет — любая оплата настоящая и получает выдачу.
import { commentPrefix, findInvoiceByComment, getKaspiStatus, isQrRef, type FetchFn, type KaspiInvoice, type KaspiPosConfig } from './kaspipos'
import { notifyAlert, notifyOrderPaid } from './discord'
import { invoiceUnchanged, markOpenWorkDirty, rememberInvoice, type WatchedOrder } from './openWork'
import { linkProviderRef, markPaid, orderByProviderRef, refundOrder, setProviderStatus, type Db, type PaidResult } from './orders'

export type KaspiPosApplyResult = PaidResult | 'status_saved' | 'unknown_invoice' | 'refunded' | 'not_found'

/// Сколько ждать счёт, ответ на создание которого потерялся: дольше — заказ помечается lost (страница скажет
/// «Kaspi не смог выставить счёт», корзина цела), но поиск по комментарию продолжается до 25 ч (раз в 5 мин):
/// найдётся — привяжется и оплатится как обычно.
const LOST_INVOICE_SECONDS = 600

export async function applyKaspiPosInvoice(db: Db, inv: KaspiInvoice, opts: { allowTestDelivery: boolean }): Promise<KaspiPosApplyResult> {
  const order = await orderByProviderRef(db, 'kaspipos', inv.ref)
  if (!order) {
    if (inv.status === 'paid') {
      console.error(`[kaspipos] счёт ${inv.ref} оплачен, но заказ с ним не найден — сверить вручную`)
      notifyAlert(`Счёт Kaspi ${inv.ref} оплачен, но заказ с ним не найден — сверить вручную`)
    }
    return 'unknown_invoice'
  }
  if (inv.status === 'unknown') console.warn(`[kaspipos] заказ ${order.invId}: незнакомый статус Kaspi «${inv.rawStatus}» — заказ ждёт`)

  // возврат делают в приложении Kaspi Pay: статус счёта остаётся Processed, растёт сумма возвратов
  const full = inv.returnedKzt > 0 && inv.amountKzt !== null && inv.returnedKzt >= inv.amountKzt
  const status = inv.returnedKzt > 0 && !full ? 'partially_refunded' : inv.status
  if (order.providerStatus !== status) {
    await setProviderStatus(db, order.invId, status, order.providerRef)
    if (status === 'partially_refunded') {
      console.error(`[kaspipos] заказ ${order.invId}: частичный возврат ${inv.returnedKzt} ₸ из ${inv.amountKzt} — проверить вручную`)
      notifyAlert(`Заказ #${order.invId}: частичный возврат ${inv.returnedKzt} ₸ из ${inv.amountKzt} — проверить вручную`)
    }
  }
  if (full) {
    if (order.status === 'refunded') return 'refunded'
    const r = await refundOrder(db, order.invId)
    if (r.delivered > 0) {
      console.error(`[kaspipos] заказ ${order.invId} возвращён, но ${r.delivered} строк уже выдано — снять вручную`)
      notifyAlert(`↩️ Заказ #${order.invId} возвращён, но ${r.delivered} строк уже выдано — снять в игре вручную`)
    } else {
      console.info(`[kaspipos] заказ ${order.invId} возвращён`)
      notifyAlert(`↩️ Заказ #${order.invId} возвращён до выдачи — выдача отменена`)
    }
    return 'refunded'
  }
  if (inv.status !== 'paid') return 'status_saved'
  // QR создаётся на сумму заказа и другую сумму принять не может: если статус QR сумму не отдал, берём сумму заказа
  const paidKzt = inv.amountKzt ?? (isQrRef(inv.ref) ? order.amountKzt : null)
  if (paidKzt === null) {
    console.error(`[kaspipos] заказ ${order.invId}: оплачен, но Kaspi не отдал сумму — сверить вручную`)
    notifyAlert(`Заказ #${order.invId}: оплачен, но Kaspi не отдал сумму — сверить вручную`)
    return 'status_saved'
  }
  const result = await markPaid(db, order.invId, String(paidKzt), { kaspipos: { id: inv.id, ref: inv.ref, status: inv.rawStatus, amount: inv.amountKzt } }, {
    provider: 'kaspipos',
    isTest: false,
    allowTestDelivery: opts.allowTestDelivery,
  })
  if (result === 'paid' || result === 'paid_test') void notifyOrderPaid(db, order.invId)
  if (result === 'amount_mismatch' || result === 'unknown_order') {
    console.error(`[kaspipos] заказ ${order.invId}: оплата ${paidKzt} ₸ не зачтена (${result}) — сверить вручную`)
    notifyAlert(`Заказ #${order.invId}: оплата ${paidKzt} ₸ не зачтена (${result}) — сверить вручную`)
  }
  return result
}

/// Сверить один неоплаченный заказ: по номеру счёта, а если связь не записалась — найти счёт по комментарию.
export async function syncKaspiPosOrder(db: Db, cfg: KaspiPosConfig, fetchFn: FetchFn,
  o: { invId: number; providerRef: string | null; ageSeconds: number; qrExpiresAtMs: number | null }, opts: { allowTestDelivery: boolean }): Promise<KaspiPosApplyResult> {
  let ref = o.providerRef
  if (!ref) {
    const found = await findInvoiceByComment(cfg, fetchFn, commentPrefix(o.invId))
    if (found === null) {
      if (o.ageSeconds > LOST_INVOICE_SECONDS) await setProviderStatus(db, o.invId, 'lost')
      return 'not_found'
    }
    if (!(await linkProviderRef(db, o.invId, String(found), 'kaspipos'))) return 'unknown_invoice'
    console.info(`[kaspipos] заказ ${o.invId}: счёт ${found} найден по комментарию и привязан`)
    ref = String(found)
  }
  return applyKaspiPosInvoice(db, await getKaspiStatus(cfg, fetchFn, ref, o.qrExpiresAtMs), opts)
}

/// Подпись ответа Kaspi: пока она та же, что уже применена к базе, применять заново нечего.
export const invoiceSignature = (inv: KaspiInvoice): string => `${inv.ref}|${inv.status}|${inv.rawStatus}|${inv.amountKzt}|${inv.returnedKzt}`

export type WatchedResult = KaspiPosApplyResult | 'unchanged'

/// Применить ответ Kaspi, только если он изменился с прошлого применения (фоновая сверка, openWork.ts): иначе в
/// базу не ходим. getDb вызывается лениво. Применили — списки сверки перечитываются (заказ мог закрыться).
/// Подпись запоминается только после успешного применения: ошибка базы → следующий тик повторит.
export async function applyIfChanged(getDb: () => Promise<Db>, invId: number, inv: KaspiInvoice, opts: { allowTestDelivery: boolean }): Promise<WatchedResult> {
  const sig = invoiceSignature(inv)
  if (invoiceUnchanged(invId, sig)) return 'unchanged'
  const result = await applyKaspiPosInvoice(await getDb(), inv, opts)
  rememberInvoice(invId, sig)
  markOpenWorkDirty()
  return result
}

/// Фоновая сверка неоплаченного заказа из списка в памяти: Kaspi спрашиваем всегда, базу трогаем только при
/// изменении (счёт нашёлся по комментарию, заказ стал lost, статус счёта сменился). То же, что syncKaspiPosOrder,
/// но без чтения базы на каждый тик. o — запись списка: найденный счёт и статус lost запоминаются в ней.
export async function syncWatchedOrder(getDb: () => Promise<Db>, cfg: KaspiPosConfig, fetchFn: FetchFn, o: WatchedOrder,
  nowMs: number, opts: { allowTestDelivery: boolean }): Promise<WatchedResult> {
  if (!o.providerRef) {
    const found = await findInvoiceByComment(cfg, fetchFn, commentPrefix(o.invId))
    if (found === null) {
      if ((nowMs - o.createdAtMs) / 1000 > LOST_INVOICE_SECONDS && o.providerStatus !== 'lost') {
        await setProviderStatus(await getDb(), o.invId, 'lost')
        o.providerStatus = 'lost'
      }
      return 'not_found'
    }
    const linked = await linkProviderRef(await getDb(), o.invId, String(found), 'kaspipos')
    // привязали сами или заказ уже привязан другим путём (страница ожидания) — список в памяти устарел
    markOpenWorkDirty()
    if (!linked) return 'unknown_invoice'
    console.info(`[kaspipos] заказ ${o.invId}: счёт ${found} найден по комментарию и привязан`)
    o.providerRef = String(found)
  }
  return applyIfChanged(getDb, o.invId, await getKaspiStatus(cfg, fetchFn, o.providerRef, o.qrExpiresAtMs), opts)
}
