/// Фоновая сверка заказов Kaspi-кассира (kaspipos). Вебхуков у Kaspi нет, поэтому опрос: заказы моложе часа —
/// каждые 30 с, старше — раз в 5 минут (счёт живёт 24 ч). Раз в 5 минут — оплаченные с невыданными строками:
/// если владелец вернул деньги в Kaspi Pay, заказ помечается refunded и невыданное не выдаётся.
/// Раз в 10 минут, даже без ждущих заказов, проверяется, что сессия кассира жива: умерла — оплата Kaspi скрывается и в лог пишется ошибка (её ловит монитор).
/// Работает, если заданы NUXT_KASPIPOS_*.
/// Раз в 5 минут (и без Kaspi — нужна только база) освобождаются резервы промокодов с истёкшим сроком (WEB-005):
/// lost-счёт не нашёлся за 25 ч, неоплаченная Robokassa. Лимит кода от этого не зависит (оформление само не считает
/// просроченные резервы и чистит их по своему коду), очистка приводит статусы в порядок для админки.
/// На том же 5-минутном тике (база в нём опрашивается всегда) — страховка очереди разбанов: флаг «очередь пуста»
/// живёт в памяти процесса и при перекрытии старого и нового процесса на Render мог остаться false при висящей
/// строке proxy. Запрос делается, только если флаг сейчас false, — новых пробуждений Neon он не добавляет.
import { checkSession, getRemoteInvoice, KaspiPosError } from '../utils/kaspipos'
import { applyKaspiPosInvoice, syncKaspiPosOrder } from '../utils/kaspiposSync'
import { hasOpenProxyRows, kaspiOrdersToSync, kaspiposPaidUndelivered } from '../utils/orders'
import { releaseExpiredPromoHolds } from '../utils/promoReservations'
import { markProxyOpen, proxyQueueMaybeOpen } from '../utils/unbanQueue'

const TICK_MS = 30_000
const OLD_EVERY_TICKS = 10
const SESSION_CHECK_TICKS = 20

export default defineNitroPlugin(() => {
  let running = false
  let tickNo = 0
  const tick = async () => {
    const cfg = useKaspiPos()
    if (!useRuntimeConfig().databaseUrl || running) return
    // без Kaspi база нужна только для очистки резервов — не чаще раза в 5 минут
    if (!cfg && (tickNo + 1) % OLD_EVERY_TICKS !== 0) {
      tickNo++
      return
    }
    running = true
    tickNo++
    let talked = false
    try {
      const db = await useDb()
      if (tickNo % OLD_EVERY_TICKS === 0) {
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
      }
      if (!cfg) return
      const allowTestDelivery = String(useRuntimeConfig().deliveryAllowTest) === '1'
      for (const o of await kaspiOrdersToSync(db)) {
        // старше часа (и потерянные, lost) — раз в 5 минут
        if (o.ageSeconds > 3600 && tickNo % OLD_EVERY_TICKS !== 0) continue
        try {
          await syncKaspiPosOrder(db, cfg, kaspiposFetch, o, { allowTestDelivery })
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
        for (const o of await kaspiposPaidUndelivered(db)) {
          try {
            await applyKaspiPosInvoice(db, await getRemoteInvoice(cfg, kaspiposFetch, Number(o.providerRef)), { allowTestDelivery })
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
