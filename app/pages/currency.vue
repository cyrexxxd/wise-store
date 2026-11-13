<script setup lang="ts">
// Когти — как Coins в store.pvphq.com: карточка-заголовок и пакеты строками в их размерах (иконка 60,
// название в одну строку с бонусом и бейджем, справа цена в тенге и «В корзину» 180×46).
import { PRODUCT_TYPE, useCatalogProductsByType } from '~/composables/useCatalogApi'
import { formatKzt, formatPrice } from '~/utils/formatPrice'

useSeoMeta({
  title: 'Когти',
  description: 'Когти — валюта сервера CATIERS: ключи кейсов косметики и титулов, косметика навсегда. Цены в тенге.',
})

const { products, pending, error } = useCatalogProductsByType(PRODUCT_TYPE.Currency)
const { buy, added } = useBuy()
</script>

<template>
  <div class="stack">
    <div class="page-card">
      <h1>Когти</h1>
      <p>Валюта сервера: ключи кейсов и косметика навсегда — всё покупается в игре через <code>/cos</code>.
        Когти зачисляются на ник сразу после оплаты, а если ты не в сети — при следующем входе.</p>
    </div>

    <p v-if="error" class="grid-empty">Не получилось загрузить каталог. Попробуйте обновить страницу.</p>
    <div v-else-if="!pending" class="pack-rows">
      <article v-for="p in products" :key="p.slug" class="pack-row" :class="{ featured: p.badge }">
        <ItemIcon :icon="p.icon ?? 'claws_1'" :size="60" />
        <h3>
          {{ formatPrice(p.amount ?? 0) }} Когтей
          <span v-if="p.bonus" class="pack-bonus">+{{ p.bonus }} бонусом</span>
          <span v-if="p.badge" class="badge badge-gold">{{ p.badge }}</span>
        </h3>
        <div class="pack-actions">
          <b class="pack-price price-num">{{ formatKzt(p.price) }}</b>
          <button class="btn btn-gold" @click="buy(p, true)">
            <svg><use href="#ic-cart" /></svg>{{ added === p.slug ? 'Добавлено' : 'В корзину' }}
          </button>
        </div>
      </article>
    </div>
  </div>
</template>
