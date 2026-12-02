<script setup lang="ts">
// Паки моделей (MC-023 4в): карточка на пак — превью, состав, цена, «Купить». Выдача — команда CATCosmetics
// «cosmetics givepack <ник> <id>» через WiseDelivery. Пока паки выключены флагом (server/utils/catalog.ts FLAGS.packsEnabled),
// каталог их не отдаёт и страница говорит «скоро». Ограниченный пак вне своего окна продаж сервер тоже не отдаёт.
// Превью: файлы в public/packs/<packId>/, перечисленные в previews товара; пока их нет — плейсхолдер.
import { PRODUCT_TYPE, useCatalogProductsByType } from '~/composables/useCatalogApi'
import { formatKzt } from '~/utils/formatPrice'

useSeoMeta({
  title: 'Паки моделей',
  description: 'Паки моделей CATIERS: броня, оружие, щит, тотем и шляпа одним набором. Модели навсегда, цена в тенге.',
})

const { products, pending, error } = useCatalogProductsByType(PRODUCT_TYPE.Pack)
const { buy, added } = useBuy()

// имя файла превью — только безопасные символы (файлы кладутся руками, путь собирается здесь)
const SAFE_FILE = /^[a-z0-9_-]+\.(webp|png|jpg)$/
const previewsOf = (p: { packId?: string; previews?: string[] }) =>
  p.packId ? (p.previews ?? []).filter((f) => SAFE_FILE.test(f)).map((f) => `/packs/${p.packId}/${f}`) : []
</script>

<template>
  <div class="stack">
    <div class="page-card">
      <h1>Паки моделей</h1>
      <p>Набор моделей одной темы: броня, меч, топор, булава или копьё, щит, тотем и шляпа. Модели видны на алмазном и
        незеритовом снаряжении, остаются навсегда и выдаются на ник автоматически после оплаты.</p>
    </div>

    <p v-if="error" class="grid-empty">Не получилось загрузить паки. Попробуйте обновить страницу.</p>
    <p v-else-if="!pending && !products.length" class="grid-empty">Паки скоро появятся.</p>
    <div v-else-if="!pending" class="mpacks">
      <article v-for="p in products" :key="p.slug" class="mpack" :class="{ limited: p.limited }">
        <div class="mpack-art">
          <div v-if="previewsOf(p).length" class="mpack-shots">
            <img v-for="src in previewsOf(p)" :key="src" :src="src" :alt="`${p.name}: превью`" loading="lazy" decoding="async">
          </div>
          <div v-else class="mpack-ph" role="img" :aria-label="`${p.name}: превью скоро`">
            <ItemIcon :icon="p.icon ?? 'cosmetics'" :size="96" />
            <span>Превью скоро</span>
          </div>
        </div>
        <div class="mpack-body">
          <h2>{{ p.name }} <span v-if="p.limited" class="badge badge-gold">Ограниченный</span></h2>
          <p v-if="p.limited" class="mpack-limited">{{ p.limited }}</p>
          <p class="mpack-desc">{{ p.description }}</p>
          <ul v-if="p.contents?.length" class="mpack-list">
            <li v-for="c in p.contents" :key="c">{{ c }}</li>
          </ul>
          <p v-if="p.warning" class="mpack-warn">{{ p.warning }}</p>
          <div class="mpack-buy">
            <b class="pack-price price-num">{{ formatKzt(p.price) }}</b>
            <button class="btn btn-gold" @click="buy(p, true)">
              <svg><use href="#ic-cart" /></svg>{{ added === p.slug ? 'Добавлено' : 'Купить' }}
            </button>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>
