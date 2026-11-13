<script setup lang="ts">
// «< На главную» — ссылка назад на страницах вне меню (документы, контакты). Разделы магазина
// открываются из сайдбара, поэтому на них ссылки назад нет.
</script>

<template>
  <NuxtLink class="back-link" to="/">
    <svg class="pico"><use href="#ic-back" /></svg>На главную
  </NuxtLink>
</template>
