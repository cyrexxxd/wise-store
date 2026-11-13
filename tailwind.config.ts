import type { Config } from 'tailwindcss'

// Витрина не строится из Tailwind-утилит покомпонентно — весь вид (WEB-004, стиль pvphq.com)
// даёт store.css (токены, шрифты, каркас, общие компоненты) и theme.css (разделы).
// Tailwind здесь даёт только утилиты там, где это быстрее, чем писать точечный CSS.
// Токены продублированы из store.css :root (цвета, шрифты) — менять в обоих местах,
// иначе Tailwind-утилиты (bg-accent, text-ink, font-pixel и т.п.) разойдутся с основным видом.
// Линии (--line) — полупрозрачные rgba, как в store.css.
export default <Partial<Config>>{
  darkMode: 'class',
  // store.css уже даёт полный сброс (* { box-sizing: border-box }, явные margin/line-height
  // на body и т.д. — см. файл). Preflight Tailwind сбрасывает те же самые свойства на тех же
  // селекторах (body, h1..h6, ...) с той же специфичностью; при валидном порядке файла
  // (@import обязан идти первым правилом, значит raньше @tailwind base) preflight грузился бы
  // ПОСЛЕ store.css и перебивал бы её своими значениями. Проще и надёжнее выключить preflight,
  // чем держать в уме порядок каскада между двумя source of truth для одних и тех же тегов.
  corePlugins: {
    preflight: false,
  },
  content: [
    './app/components/**/*.{vue,js,ts}',
    './app/layouts/**/*.vue',
    './app/pages/**/*.vue',
    './app/app.vue',
    './app/error.vue',
  ],
  theme: {
    extend: {
      fontFamily: {
        pixel: ['Monocraft', 'ui-monospace', 'monospace'],
        body: ['Onest', 'Segoe UI', 'system-ui', 'sans-serif'],
      },
      colors: {
        bg: '#0D0D0F',
        'bg-2': '#141417',
        surface: '#141417',
        'surface-2': '#1A1A1E',
        line: 'rgba(255, 255, 255, 0.1)',
        'line-hi': 'rgba(255, 255, 255, 0.2)',
        ink: '#FFFFFF',
        'ink-2': '#AAAAAA',
        muted: '#77777D',
        accent: '#F5A623',
        'accent-hi': '#FFC04D',
        'accent-ink': '#1A1206',
      },
    },
  },
}
