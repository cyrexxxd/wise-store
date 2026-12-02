<script setup lang="ts">
// Сайдбар (WEB-004, как store.pvphq.com): лого, карточка «Меню» с разделами и кнопка корзины.
// Меньше 900px — верхняя панель: меню раскрывается кнопкой и закрывается при переходе на другую страницу.
// Входа по нику нет: покупка оформляется на ник, введённый в корзине.
import { PRODUCT_TYPE, useCatalogProductsByType } from '~/composables/useCatalogApi'
import { useCart } from '~/composables/useCart'

const route = useRoute()
// «Паки» — только когда сервер их продаёт (флаг packsEnabled и окно продаж): иначе пункт вёл бы на пустую страницу
const { products: packs } = useCatalogProductsByType(PRODUCT_TYPE.Pack)
const links = computed(() => [
  { to: '/roles', title: 'Роли', icon: 'crown_premium' },
  { to: '/currency', title: 'Когти', icon: 'claws_4' },
  ...(packs.value.length ? [{ to: '/packs', title: 'Паки', icon: 'cosmetics' }] : []),
  { to: '/crates', title: 'Кейсы', icon: 'crate' },
  { to: '/cosmetics', title: 'Косметика', icon: 'cosmetics' },
  { to: '/unban', title: 'Разбан', icon: 'key_cosmetic' },
])
const { count, open } = useCart()

const menuOpen = ref(false)
watch(() => route.path, () => { menuOpen.value = false })
</script>

<template>
  <aside class="side">
    <div class="side-top">
      <NuxtLink class="side-logo" to="/" aria-label="Wise Store — на главную">
        <img src="/logo.svg" alt="" width="300" height="285">
      </NuxtLink>
      <button class="btn btn-sm side-toggle" :aria-expanded="menuOpen" aria-controls="side-menu" @click="menuOpen = !menuOpen">
        <svg class="pico"><use href="#ic-menu" /></svg>Меню
      </button>
      <button class="btn btn-gold btn-sm cart-btn side-cart-sm" aria-label="Открыть корзину" @click="open">
        <svg class="pico"><use href="#ic-cart" /></svg><span class="lb">Корзина</span>
        <span class="cnt">{{ count }}</span>
      </button>
    </div>

    <nav id="side-menu" class="side-card" :class="{ open: menuOpen }" aria-label="Разделы магазина">
      <h2 class="side-title">Меню</h2>
      <ul class="side-nav">
        <li v-for="l in links" :key="l.to">
          <NuxtLink class="side-link" :class="{ on: route.path === l.to }" :to="l.to" @click="menuOpen = false">
            <ItemIcon :icon="l.icon" :size="28" />{{ l.title }}
          </NuxtLink>
        </li>
      </ul>
    </nav>

    <button class="btn btn-gold btn-block cart-btn side-cart" @click="open">
      <svg class="pico"><use href="#ic-cart" /></svg>Корзина
      <span class="cnt">{{ count }}</span>
    </button>
  </aside>
</template>
