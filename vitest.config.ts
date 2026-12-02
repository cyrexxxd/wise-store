import { defineConfig } from 'vitest/config'

// Только plain-TS unit-тесты (чистые функции из app/utils и app/composables) — по образцу
// site/admin/vitest.config.ts. Компонентные тесты потребовали бы @nuxt/test-utils с
// отдельным nuxt-окружением — не настроено, витрина пока не даёт для этого нетривиальной логики.
export default defineConfig({
  test: {
    // scripts/*.test.mjs — разовые скрипты обслуживания базы (перенос, отчёт), проверяются на PGlite
    include: ['app/**/*.test.ts', 'server/**/*.test.ts', 'scripts/**/*.test.mjs'],
    // beforeEach с PGlite (Postgres в WASM) при параллельном прогоне 25 файлов не укладывался в 10 с по умолчанию
    hookTimeout: 30_000,
  },
  resolve: {
    alias: {
      '~': new URL('./app', import.meta.url).pathname,
    },
  },
})
