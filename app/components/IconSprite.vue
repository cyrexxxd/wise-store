<script setup lang="ts">
// Единственная копия SVG-спрайта на всё приложение — раньше он дублировался в <head>
// каждого HTML-мокапа (design-mockup.html, crates.html, ...). Живёт в layout, рендерится
// один раз, иконки переиспользуются через <use href="#ic-...">. Изометрический набор (WEB-004,
// исходник: Network/wise-store-icons/ui/sprite.svg); цвет — currentColor из .pico.
</script>

<template>
  <svg class="icons" aria-hidden="true">
    <symbol id="ic-back" viewBox="0 0 24 24">
      <path d="M10 5L3 12L10 19M3.5 12H21" />
    </symbol>
    <symbol id="ic-cart" viewBox="0 0 24 24">
      <path d="M1.5 3.5H5.5L7 15.5" />
      <polygon points="6.2,7.5 14.5,4 22,7.5 19.5,15.5 7,15.5" />
      <circle cx="9.5" cy="20.5" r="1.8" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="20.5" r="1.8" fill="currentColor" stroke="none" />
    </symbol>
    <symbol id="ic-copy" viewBox="0 0 24 24">
      <polygon points="10,9 18.5,14 10,19 1.5,14" />
      <path d="M6 6.5L14 2L22.5 7L18.5 9.5" />
    </symbol>
    <symbol id="ic-check" viewBox="0 0 24 24">
      <path d="M3 12.5L9.5 19L21 5.5" />
    </symbol>
    <symbol id="ic-x" viewBox="0 0 24 24">
      <path d="M4.5 4.5L19.5 19.5M19.5 4.5L4.5 19.5" />
    </symbol>
    <symbol id="ic-menu" viewBox="0 0 24 24">
      <polygon points="12,2.5 21.5,7 12,11.5 2.5,7" />
      <path d="M2.5 12L12 16.5L21.5 12" />
      <path d="M2.5 17L12 21.5L21.5 17" />
    </symbol>
    <symbol id="ic-warn" viewBox="0 0 24 24">
      <polygon points="12,2.5 21.5,18.5 12,22 2.5,18.5" />
      <path d="M12 8.5V14" />
      <circle cx="12" cy="17.2" r="1.5" fill="currentColor" stroke="none" />
    </symbol>
  </svg>
</template>
