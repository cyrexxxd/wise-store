// Общий формат цены для всей витрины: "1 990" — с пробелом-разделителем разрядов (ru-RU).
const formatter = new Intl.NumberFormat('ru-RU')

export function formatPrice(amount: number): string {
  return formatter.format(amount)
}

/// Основная валюта магазина — тенге (оплата через Robokassa.kz в тенге).
export function formatKzt(kzt: number): string {
  return `${formatPrice(kzt)} ₸`
}
