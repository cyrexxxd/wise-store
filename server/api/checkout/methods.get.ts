/// GET /api/checkout/methods — какие способы оплаты сейчас подключены (корзина показывает только их).
/// kaspi:false, если сессия кассира умерла — на это смотрит внешний монитор (ждёт строку "kaspi":true).
/// firstPurchaseBonus — включён ли бонус первой покупки (корзина показывает «+N Когтей за первую покупку»). Без базы.
import { FLAGS } from '../../utils/catalog'

export default defineEventHandler(() => ({
  // с 2026-12-11 Kaspi — QR без номера телефона: секрет хэша номера больше не нужен
  kaspi: useKaspiPos() !== null && !kaspiPosDead(),
  card: useRobokassa() !== null,
  firstPurchaseBonus: FLAGS.firstPurchaseBonus,
}))
