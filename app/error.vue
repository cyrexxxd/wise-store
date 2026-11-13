<script setup lang="ts">
import type { NuxtError } from '#app'

const props = defineProps<{ error: NuxtError }>()

useSeoMeta({ title: 'Страница не найдена' })

function goHome() {
  clearError({ redirect: '/' })
}
</script>

<template>
  <!-- error.vue рендерится вне layout — каркаса с сайдбаром тут нет, поэтому своя рамка по центру -->
  <div class="shell">
    <div class="wrap error-page">
      <NuxtLink class="logo" to="/" aria-label="Wise Store — на главную">
        <span class="logo-mark" aria-hidden="true">W</span>
        <span class="logo-text"><b>WISE</b><small>STORE</small></span>
      </NuxtLink>
      <div class="page-card">
        <p class="error-code">Ошибка {{ props.error.statusCode }}</p>
        <h1>{{ props.error.statusCode === 404 ? 'Страница не найдена' : 'Что-то пошло не так' }}</h1>
        <p>
          {{ props.error.statusCode === 404
            ? 'Такого раздела магазина не существует или он был перемещён.'
            : 'Попробуйте обновить страницу чуть позже.' }}
        </p>
        <button class="btn btn-gold btn-lg error-home" @click="goHome">На главную</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.error-page {
  width: 100%;
  max-width: 640px;
  padding-top: 72px;
  padding-bottom: 72px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 24px;
  text-align: center;
}
.error-page .page-card {
  width: 100%;
}
.error-page .page-card p {
  margin-left: auto;
  margin-right: auto;
}
.error-code {
  font-family: var(--f-pixel);
  font-synthesis: none;
  font-size: 0.85rem;
  color: var(--accent);
  margin: 0 0 10px;
}
.error-home {
  margin-top: 20px;
}
</style>
