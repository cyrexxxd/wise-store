<script setup lang="ts">
// SuccessURL Robokassa. Страница только сообщает о выдаче: оплату подтверждает уведомление
// ResultURL (server/api/robokassa/result.ts), выдачу делает плагин WiseDelivery на сервере.
import { useCart } from '~/composables/useCart'

useSeoMeta({ title: 'Спасибо за покупку', robots: 'noindex' })

// Оплата прошла — корзина больше не нужна.
const { items } = useCart()
onMounted(() => {
  items.value = []
})
</script>

<template>
  <section class="stack">
    <div class="page-card">
      <h1>Спасибо за покупку!</h1>
      <p>
        Оплата принята. Покупка придёт на указанный ник в течение пары минут. Если вы были не в сети,
        она выдастся автоматически при следующем входе на сервер.
      </p>
      <p>
        Если за 10 минут ничего не пришло — напишите в
        <a class="text-link" href="https://discord.gg/JXvGKzqjYw" target="_blank" rel="noopener">Discord</a>
        и укажите ник и время оплаты.
      </p>
    </div>
    <div><NuxtLink class="btn btn-gold btn-lg" to="/">Вернуться в магазин</NuxtLink></div>
  </section>
</template>
