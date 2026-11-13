<script setup lang="ts">
// Разбан — одна строка-товар в стиле /currency (иконка, название, цена, «Купить» 180×46) и короткие условия.
// Выдачу делает CATDeviceProxy на прокси (LiteBans): снимает все активные баны ника, включая IP-бан.
// Забанен ли ник, проверяет сервер при оформлении — ошибку («ник не забанен») показывает корзина, как и остальные.
import { PRODUCT_TYPE, useCatalogProductsByType } from '~/composables/useCatalogApi'
import { formatKzt } from '~/utils/formatPrice'

useSeoMeta({
  title: 'Разбан',
  description: 'Разбан на сервере CATIERS: снимает все активные баны ника, включая IP-бан. Выдаётся автоматически, цена в тенге.',
})

const { products, pending, error } = useCatalogProductsByType(PRODUCT_TYPE.Unban)
const { buy, added } = useBuy()
</script>

<template>
  <div class="stack">
    <div class="page-card">
      <h1>Разбан</h1>
      <p>Снимает все активные баны ника на сервере CATIERS — за читы, обход бана и IP-бан, связанный с этим ником.
        Выдаётся автоматически примерно за минуту после оплаты, заходить в игру для этого не нужно.</p>
    </div>

    <p v-if="error" class="grid-empty">Не получилось загрузить товар. Попробуйте обновить страницу.</p>
    <div v-else-if="!pending" class="pack-rows">
      <article v-for="p in products" :key="p.slug" class="pack-row">
        <ItemIcon :icon="p.icon ?? 'key_cosmetic'" :size="60" />
        <h3>{{ p.name }}</h3>
        <div class="pack-actions">
          <b class="pack-price price-num">{{ formatKzt(p.price) }}</b>
          <button class="btn btn-gold" @click="buy(p, true)">
            <svg><use href="#ic-cart" /></svg>{{ added === p.slug ? 'Добавлено' : 'Купить' }}
          </button>
        </div>
      </article>
    </div>

    <section class="panel" aria-labelledby="unban-rules">
      <h2 id="unban-rules">Перед покупкой</h2>
      <ul class="rules">
        <li><b>Купить можно только на забаненный ник.</b> Магазин проверит это при оформлении: если ник не забанен, счёт не выставится.</li>
        <li><b>Ник указывай точно</b> — разбан снимается с ника из корзины, изменить его после оплаты нельзя.</li>
        <li>Разбан оформляется <b>отдельным заказом</b> — без других товаров в корзине, один на заказ.</li>
        <li>Если к моменту выдачи бан уже снят или истёк, разбан не выдаётся, а деньги возвращаются.</li>
      </ul>
    </section>
  </div>
</template>
