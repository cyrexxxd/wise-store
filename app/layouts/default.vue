<script setup lang="ts">
// Общий каркас витрины (WEB-004, как store.pvphq.com): слева сайдбар с меню разделов и корзиной,
// справа контент страницы, внизу подвал в одну строку, под всем — панорама сервера.
// Меньше 900px сайдбар становится верхней панелью (store.css).
</script>

<template>
  <div class="shell">
    <IconSprite />
    <BackgroundPanorama />

    <div class="frame wrap">
      <SiteHeader />
      <main class="content">
        <slot />
      </main>
    </div>

    <SiteFooter />
    <CartModal />
  </div>
</template>
