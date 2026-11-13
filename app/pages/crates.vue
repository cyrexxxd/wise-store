<script setup lang="ts">
// Кейсы: шанс на каждый предмет. Правило то же, что в плагине (CrateRoller): сначала редкость по весам,
// потом равномерно среди предметов этой редкости. Данные — выгрузка из плагина (app/data/cosmetics.json).
// Вид — две большие панели кейсов (выбор кейса) и под ними таблица шансов с разделами по редкостям;
// цвета редкостей — смысловые, как в игре.
import { crates, formatChance, RARITIES, RARITY_INFO, sectionTitle, type Crate, type Rarity } from '~/utils/cosmetics'
import { itemIcon } from '~/utils/productIcon'

useSeoMeta({
  title: 'Кейсы',
  description: 'Кейс косметики и кейс титулов сервера CATIERS: шанс выпадения каждого предмета, как в игре.',
})

const CRATE_ICON: Record<string, string> = { cosmetic: 'crate', title: 'crate_title' }
const KEY_ICON: Record<string, string> = { cosmetic: 'key_cosmetic', title: 'key_title' }
const byRarity = (c: Crate) => [...RARITIES].reverse()
  .map((r) => ({ rarity: r as Rarity, items: c.items.filter((i) => i.rarity === r) }))
  .filter((g) => g.items.length)
const active = ref(crates[0]?.key ?? 'cosmetic')
</script>

<template>
  <div class="stack">
    <div class="page-card">
      <h1>Кейсы</h1>
      <p>Ключи покупаются в игре за Когти (<code>/cos</code>), кейсы стоят на спавне. Повторная награда возвращает часть Когтей.</p>
    </div>

    <div class="crate-pick">
      <button
        v-for="c in crates"
        :key="c.key"
        type="button"
        class="crate-card"
        :class="{ on: active === c.key }"
        :aria-pressed="active === c.key"
        :aria-controls="c.key"
        @click="active = c.key"
      >
        <ItemIcon class="crate-art" :icon="CRATE_ICON[c.key] ?? 'crate'" :size="120" />
        <span class="crate-body">
          <span class="crate-name">{{ c.name }}</span>
          <span class="crate-count">{{ c.items.length }} наград</span>
          <span class="crate-key"><ItemIcon :icon="KEY_ICON[c.key] ?? 'key_title'" :size="28" /> Ключ — <span class="price-num">{{ c.keyPrice }} Когтей</span></span>
          <span class="rar-chips">
            <span v-for="r in [...RARITIES].reverse().filter((x) => c.rarities[x])" :key="r" class="rar-chip" :style="{ '--r': RARITY_INFO[r].color }">
              {{ RARITY_INFO[r].title }} <b>{{ c.rarities[r]!.chance }}%</b> <i>{{ c.rarities[r]!.count }} шт.</i>
            </span>
          </span>
        </span>
      </button>
    </div>

    <section v-for="c in crates" v-show="active === c.key" :id="c.key" :key="c.key" class="stack-sm">

      <div class="tbl-scroll">
        <table class="tbl odds">
          <thead>
            <tr>
              <th scope="col">Предмет</th>
              <th scope="col" class="num">Шанс</th>
            </tr>
          </thead>
          <tbody v-for="g in byRarity(c)" :key="g.rarity" :style="{ '--r': RARITY_INFO[g.rarity].color }">
            <tr class="tbl-section">
              <th colspan="2" scope="colgroup">
                {{ RARITY_INFO[g.rarity].title }}<small>{{ c.rarities[g.rarity]!.chance }}% на редкость · {{ formatChance(g.items[0]!.chance) }} на предмет</small>
              </th>
            </tr>
            <tr v-for="i in g.items" :key="i.type + i.id">
              <td>
                <span class="odd-name">
                  <ItemIcon :icon="itemIcon(i.type, i.id)" :size="36" />
                  <span>{{ i.name }}<small v-if="c.key !== 'title'" class="odd-type">{{ sectionTitle(i.type) }}</small></span>
                </span>
              </td>
              <td class="num odd-chance">{{ formatChance(i.chance) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
