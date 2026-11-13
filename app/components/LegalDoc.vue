<script setup lang="ts">
// Общий каркас для документов T-25 (оферта/возврат/данные/реквизиты/оплата) — карточка-заголовок
// и панель с текстом; типографика длинного текста определена один раз здесь, а не в каждом абзаце.
defineProps<{ title: string; updated: string }>()
</script>

<template>
  <section class="legal-page stack">
    <BackLink />
    <div class="page-card">
      <h1>{{ title }}</h1>
      <p>Действует с {{ updated }}</p>
    </div>

    <div class="panel legal-doc">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.legal-doc {
  padding: 24px 26px;
}
.legal-doc :deep(h2) {
  font-family: var(--f-pixel);
  font-weight: 400;
  font-synthesis: none;
  font-size: 1rem;
  color: var(--ink);
  margin: 30px 0 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line);
}
.legal-doc :deep(h2:first-child) {
  margin-top: 0;
}
.legal-doc :deep(p) {
  max-width: 78ch;
  color: var(--ink-2);
  font-size: 0.92rem;
  line-height: 1.7;
  margin: 0 0 12px;
}
.legal-doc :deep(ul) {
  max-width: 78ch;
  margin: 0 0 12px;
  padding-left: 20px;
  color: var(--ink-2);
  font-size: 0.92rem;
  line-height: 1.7;
}
.legal-doc :deep(li) {
  margin-bottom: 4px;
}
.legal-doc :deep(strong) {
  color: var(--ink);
}
.legal-doc :deep(a) {
  color: var(--accent);
}
.legal-doc :deep(dl) {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 0;
  font-size: 0.92rem;
  margin: 0 0 12px;
  border: 1px solid var(--line);
}
.legal-doc :deep(dt),
.legal-doc :deep(dd) {
  padding: 8px 14px;
  border-bottom: 1px solid var(--line);
}
.legal-doc :deep(dt) {
  color: var(--muted);
  background: var(--surface-2);
  font-size: 0.84rem;
}
.legal-doc :deep(dd) {
  margin: 0;
  color: var(--ink);
  word-break: break-word;
}
.legal-doc :deep(ol) {
  max-width: 78ch;
  padding-left: 1.3em;
  color: var(--ink-2);
}
.legal-doc :deep(ol li) {
  margin: 6px 0;
  font-size: 0.94rem;
  line-height: 1.7;
}
@media (max-width: 560px) {
  .legal-doc {
    padding: 18px 16px;
  }
  .legal-doc :deep(dl) {
    grid-template-columns: 1fr;
  }
  .legal-doc :deep(dt) {
    border-bottom: 0;
    padding-bottom: 2px;
  }
}
</style>
