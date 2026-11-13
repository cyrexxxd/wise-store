<script setup lang="ts">
// Подвал — одна строка (как внизу store.pvphq.com): документы, логотипы оплаты и дисклеймер.
// Эквайер проверяет, что оферта, возврат, конфиденциальность, реквизиты и контакты доступны с каждой
// страницы — ссылки остаются здесь; сами данные продавца — на /requisites и /contacts (app/data/seller.ts).
import { SELLER } from '~/data/seller'

const year = new Date().getFullYear()
const docs = [
  { to: '/offer', title: 'Оферта' },
  { to: '/payment', title: 'Оплата' },
  { to: '/returns', title: 'Возврат' },
  { to: '/privacy', title: 'Конфиденциальность' },
  { to: '/requisites', title: 'Реквизиты' },
  { to: '/contacts', title: 'Контакты' },
]
</script>

<template>
  <footer class="site">
    <div class="wrap foot-line">
      <span>© {{ year }} {{ SELLER.brand }}</span>
      <nav class="foot-docs" aria-label="Документы">
        <NuxtLink v-for="d in docs" :key="d.to" :to="d.to">{{ d.title }}</NuxtLink>
      </nav>
      <span class="foot-pay" aria-label="Способы оплаты">
        <img src="/icons/kaspi.svg" alt="Kaspi" width="22" height="22">
        <span class="chip"><img src="/icons/visa.svg" alt="Visa" height="9"></span>
        <span class="chip"><img src="/icons/mastercard.svg" alt="Mastercard" height="14"></span>
      </span>
      <span class="foot-disclaimer">Не официальный продукт Minecraft. Не одобрено и не связано с Mojang или Microsoft.</span>
    </div>
  </footer>
</template>
