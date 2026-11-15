<script setup lang="ts">
// Роли — таблица сравнения, как Ranks в store.pvphq.com: колонки CAT → Wise → Premium (иконка, цена,
// «Купить» сверху и снизу), строки — привилегии по значимости из app/data/perks.ts (сверены с правами групп LuckPerms).
import { EVENT_ROLE_SLUG, PRODUCT_TYPE, useCatalogProductsByType } from '~/composables/useCatalogApi'
import { PERKS, type RoleKey } from '~/data/perks'
import { formatKzt } from '~/utils/formatPrice'

useSeoMeta({
  title: 'Роли',
  description: 'Роли CAT, Wise и Premium на 30 дней: вся косметика, префикс, кланы и больше. Отдельная роль Event для ведущих ивентов. Цены в тенге.',
})

const { products: allRoles, pending, error } = useCatalogProductsByType(PRODUCT_TYPE.Rank)
const { buy, added } = useBuy()
// таблица сравнения — только лестница CAT → Wise → Premium; Event — отдельным блоком под ней
const products = computed(() => allRoles.value.filter((p) => p.slug !== EVENT_ROLE_SLUG))
const eventRole = computed(() => allRoles.value.find((p) => p.slug === EVENT_ROLE_SLUG))
const roleOf = (slug: string) => slug.replace('role-', '') as RoleKey
</script>

<template>
  <div class="stack">
    <div class="page-card">
      <h1>Роли</h1>
      <p>Роль действует 30 дней с момента выдачи. Повторная покупка продлевает срок. В таблице каждая следующая роль включает всё из предыдущей; роль Event — отдельная, под таблицей.</p>
    </div>

    <p v-if="error" class="grid-empty">Не получилось загрузить роли. Попробуйте обновить страницу.</p>
    <template v-else-if="!pending">
      <div class="tbl-scroll">
        <table class="tbl cmp">
          <thead>
            <tr>
              <th class="cmp-label" scope="col"><span class="sr-only">Привилегии</span></th>
              <th v-for="(p, i) in products" :key="p.slug" scope="col">
                <ItemIcon class="tier-ico" :icon="p.icon ?? 'crown_cat'" :size="92" />
                <span class="tier-name" :class="`rk-${p.tone}`">{{ p.name.replace('Роль ', '') }}</span>
                <span v-if="i === products.length - 1" class="badge badge-gold tier-badge">Лучший выбор</span>
                <span class="tier-price price-num">{{ formatKzt(p.price) }}</span>
                <button class="btn btn-gold btn-sm tier-buy" @click="buy(p, true)">
                  <svg><use href="#ic-cart" /></svg>{{ added === p.slug ? 'Добавлено' : 'Купить' }}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in PERKS" :key="row.label">
              <th class="cmp-label" scope="row">{{ row.label }}</th>
              <td v-for="p in products" :key="p.slug">
                <svg v-if="row.values[roleOf(p.slug)] === true" class="check" role="img" aria-label="Есть"><use href="#ic-check" /></svg>
                <svg v-else-if="row.values[roleOf(p.slug)] === false" class="cross" role="img" aria-label="Нет"><use href="#ic-x" /></svg>
                <span v-else class="val">{{ row.values[roleOf(p.slug)] }}</span>
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th class="cmp-label" scope="row" />
              <td v-for="p in products" :key="p.slug">
                <button class="btn btn-gold btn-sm tier-buy" @click="buy(p, true)">
                  <svg><use href="#ic-cart" /></svg>{{ added === p.slug ? 'Добавлено' : 'Купить' }}
                </button>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <section v-if="eventRole" class="panel event-role" aria-labelledby="event-role">
        <ItemIcon :icon="eventRole.icon ?? 'crown_cat'" :size="92" />
        <div class="event-info">
          <h2 id="event-role" :class="`rk-${eventRole.tone}`">{{ eventRole.name }}</h2>
          <p>{{ eventRole.description }}</p>
          <p v-if="eventRole.warning" class="event-warning">{{ eventRole.warning }}</p>
        </div>
        <div class="event-buy">
          <span class="tier-price price-num">{{ formatKzt(eventRole.price) }}</span>
          <button class="btn btn-gold btn-sm tier-buy" @click="buy(eventRole, true)">
            <svg><use href="#ic-cart" /></svg>{{ added === eventRole.slug ? 'Добавлено' : 'Купить' }}
          </button>
        </div>
      </section>
    </template>
  </div>
</template>
