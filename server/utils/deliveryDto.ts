/// Строка выдачи в формате плагина WiseDelivery (DeliveryDto). Поле order — необязательное (MC-023): по нему плагин
/// объявляет покупку в общий чат один раз на заказ. Без Nuxt auto-imports — тестируется vitest (deliveryDto.test.ts).
import type { PendingDelivery } from './orders'

export interface DeliveryDtoJson {
  id: string
  nick: string
  uuid: null
  actionKind: 'command'
  payload: string
  order?: { id: number; announce: boolean; products: Array<{ slug: string; name: string; qty: number }>; gift: boolean }
}

export function deliveryDto(r: PendingDelivery): DeliveryDtoJson {
  const dto: DeliveryDtoJson = { id: r.id, nick: r.nick, uuid: null, actionKind: 'command', payload: JSON.stringify({ template: r.command }) }
  if (r.order) dto.order = { id: r.order.invId, announce: r.order.announce, products: r.order.products, gift: r.order.gift }
  return dto
}
