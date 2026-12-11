/// Фоновая сверка заказов Kaspi-кассира (kaspipos). Вебхуков у Kaspi нет, поэтому опрос: заказы моложе часа —
/// каждые 30 с, старше — раз в 5 минут (счёт по номеру живёт 24 ч; QR — минуты, истёкший QR из опроса выпадает,
/// пока покупатель не попросит новый). Проверка возвратов — только для счетов по номеру (kaspiposPaidUndelivered). Раз в 5 минут — оплаченные с невыданными строками:
/// если владелец вернул деньги в Kaspi Pay, заказ помечается refunded и невыданное не выдаётся.
/// Раз в 10 минут, даже без ждущих заказов, проверяется, что сессия кассира жива: умерла — оплата Kaspi скрывается и в лог пишется ошибка (её ловит монитор).
/// Работает, если заданы NUXT_KASPIPOS_*.
///
/// БАЗА НА ТИКЕ НЕ ЧИТАЕТСЯ (инциденты 2026-10-28 и 2026-11-19: Neon не засыпал и сжигал месячную квоту).
/// Списки заказов лежат в памяти (server/utils/openWork.ts), тик спрашивает по ним только Kaspi, а в базу идёт,
/// когда ответ Kaspi изменился. Сами списки читаются из базы (loadSnapshot), когда в процессе что-то изменилось
/// (заказ создан, оплачен, строка подтверждена — база в этот момент и так не спит), раз в час и дважды после старта.
/// Тем же чтением (и без Kaspi — нужна только база):
///  • освобождаются резервы промокодов с истёкшим сроком (WEB-005): lost-счёт не нашёлся за 25 ч, неоплаченная
///    Robokassa. Лимит кода от этого не зависит (оформление само не считает просроченные резервы и чистит их по
///    своему коду), очистка приводит статусы в порядок для админки;
///  • страховка очереди разбанов: флаг «очередь пуста» живёт в памяти процесса и при перекрытии старого и нового
///    процесса на Render мог остаться false при висящей строке proxy;
///  • перечитываются ники с открытой выдачей для опроса WiseDelivery.
import { notifyDbDown, notifyDbUp } from '../utils/discord'
import { checkSession, getRemoteInvoice, KaspiPosError, type KaspiPosConfig } from '../utils/kaspipos'
import { applyIfChanged, syncWatchedOrder } from '../utils/kaspiposSync'
import { openWorkSyncDue, syncOpenWork, watchedPaidOpen, watchedUnpaid, type OpenWorkSnapshot } from '../utils/openWork'
import { hasOpenProxyRows, kaspiOrdersToSync, kaspiposPaidUndelivered, openGameNicks } from '../utils/orders'
import { releaseExpiredPromoHolds } from '../utils/promoReservations'
import { markProxyOpen, proxyQueueMaybeOpen } from '../utils/unbanQueue'

const TICK_MS = 30_000
const OLD_EVERY_TICKS = 10
const SESSION_CHECK_TICKS = 20
/// Счёт Kaspi живёт 24 ч; запас час — как в kaspiOrdersToSync.
const WATCH_SECONDS = 25 * 3600

/// Единственное место, где сверка читает базу без повода от Kaspi.
async function loadSnapshot(cfg: KaspiPosConfig | null): Promise<OpenWorkSnapshot> {
  const db = await useDb()
  try {
    const released = await releaseExpiredPromoHolds(db)
    if (released) console.info(`[promo] освобождено просроченных резервов промокодов: ${released}`)
  } catch (error) {
    console.warn('[promo] очистка резервов не удалась', error instanceof Error ? error.message : error)
  }
  if (!proxyQueueMaybeOpen()) {
    try {
      if (await hasOpenProxyRows(db)) {
        console.warn('[unban] найдены открытые разбаны при закрытом флаге очереди — открываю')
        markProxyOpen()
      }
    } catch (error) {
      console.warn('[unban] проверка очереди разбанов не удалась', error instanceof Error ? error.message : error)
    }
  }
  const gameNicks = await openGameNicks(db)
  if (!cfg) return { gameNicks, unpaid: [], paidOpen: [] }
  const now = Date.now()
  const unpaid = (await kaspiOrdersToSync(db)).map((o) => ({
    invId: o.invId, providerRef: o.providerRef, providerStatus: o.providerStatus, createdAtMs: now - o.ageSeconds * 1000,
    qrExpiresAtMs: o.qrExpiresAtMs,
  }))
  return { gameNicks, unpaid, paidOpen: await kaspiposPaidUndelivered(db) }
}

export default defineNitroPlugin(() => {
  let running = false
  let tickNo = 0
  const tick = async () => {
    const cfg = useKaspiPos()
    if (!useRuntimeConfig().databaseUrl || running) return
    running = true
    tickNo++
    let talked = false
    try {
      if (openWorkSyncDue(Date.now())) {
        try {
          await syncOpenWork(Date.now(), () => loadSnapshot(cfg))
          notifyDbUp()
        } catch (error) {
          // база не отвечает (квота Neon, сеть): владелец узнаёт сразу, а не по жалобам покупателей
          notifyDbDown(error instanceof Error ? error.message : String(error))
          throw error
        }
      }
      if (!cfg) return
      const allowTestDelivery = String(useRuntimeConfig().deliveryAllowTest) === '1'
      for (const o of watchedUnpaid()) {
        const ageSeconds = (Date.now() - o.createdAtMs) / 1000
        // счёт истёк — заказ уйдёт из списка при следующем чтении базы
        if (ageSeconds > WATCH_SECONDS) continue
        // старше часа (и потерянные, lost) — раз в 5 минут
        if (ageSeconds > 3600 && tickNo % OLD_EVERY_TICKS !== 0) continue
        try {
          await syncWatchedOrder(useDb, cfg, kaspiposFetch, o, Date.now(), { allowTestDelivery })
          talked = true
          markKaspiPosAlive()
        } catch (error) {
          if (error instanceof KaspiPosError && error.sessionDead) {
            markKaspiPosDead(error.message)
            break
          }
          console.warn(`[kaspipos-sync] заказ ${o.invId}: сверка не удалась`, error instanceof Error ? error.message : error)
        }
      }
      if (!kaspiPosDead() && tickNo % OLD_EVERY_TICKS === 0) {
        for (const o of watchedPaidOpen()) {
          try {
            await applyIfChanged(useDb, o.invId, await getRemoteInvoice(cfg, kaspiposFetch, Number(o.providerRef)), { allowTestDelivery })
            talked = true
          } catch (error) {
            if (error instanceof KaspiPosError && error.sessionDead) {
              markKaspiPosDead(error.message)
              break
            }
            console.warn(`[kaspipos-sync] заказ ${o.invId}: проверка возврата не удалась`, error instanceof Error ? error.message : error)
          }
        }
      }
      if (!talked && tickNo % SESSION_CHECK_TICKS === 1) {
        try {
          await checkSession(cfg, kaspiposFetch)
          markKaspiPosAlive()
        } catch (error) {
          if (error instanceof KaspiPosError && error.sessionDead) markKaspiPosDead(error.message)
          else console.warn('[kaspipos-sync] проверка сессии не удалась', error instanceof Error ? error.message : error)
        }
      }
    } catch (error) {
      console.warn('[kaspipos-sync] сверка пропущена', error instanceof Error ? error.message : error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(tick, TICK_MS)
  timer.unref?.()
})
