<script setup lang="ts">
// Фон — панорама хеллоуинского спавна CATIERS (Complementary Reimagined, день; снято 2026-11-13 над спавном,
// точка 0.5 34 0.5 мира world), медленно вращается, как главное меню Minecraft (WEB-004).
// Куб изнутри: 6 граней public/panorama/p0..p5.jpg (север, восток, юг, запад, верх, низ),
// снятых с FOV 90 и обрезанных до квадрата. Затемнение и размытие — в store.css (.pano).
const faces = ['front', 'right', 'back', 'left', 'top', 'bottom']
</script>

<template>
  <div class="pano" aria-hidden="true">
    <div class="pano-cube">
      <div v-for="(f, i) in faces" :key="f" class="pano-face" :class="`pano-${f}`" :style="{ backgroundImage: `url(/panorama/p${i}.jpg)` }" />
    </div>
  </div>
</template>
