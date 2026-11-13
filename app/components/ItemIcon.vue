<script setup lang="ts">
// Иконка товара или предмета (см. utils/productIcon.ts): витрина — WebP со сглаживанием, косметика —
// пиксельный SVG. Декоративная: название всегда рядом текстом, поэтому alt пустой.
import { iconUrl } from '~/utils/productIcon'

const props = defineProps<{ icon: string; size?: number }>()
const src = computed(() => iconUrl(props.icon))
// растровая иконка витрины (в т.ч. запасной crate.webp) сглаживается, SVG косметики — пиксельный
const smooth = computed(() => src.value.endsWith('.webp'))
</script>

<template>
  <img class="item-ico" :class="{ smooth }" :src="src" alt="" :width="size ?? 96" :height="size ?? 96" loading="lazy" decoding="async">
</template>
