// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  modules: ['@nuxtjs/tailwindcss'],

  // Витрина — обычный SSR (T-14): каталог должен рендериться на сервере ради SEO и
  // быстрого первого пейнта, в отличие от админки (site/admin), которая нарочно SPA.
  ssr: true,

  app: {
    head: {
      htmlAttrs: { lang: 'ru' },
      // Иконки сделаны из public/logo.svg (квадратная обрезка); robots.txt и sitemap.xml — тоже в public.
      link: [
        { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
        { rel: 'manifest', href: '/site.webmanifest' },
      ],
      meta: [{ name: 'theme-color', content: '#0D0D0F' }],
      // Шрифты (Monocraft, Onest) лежат в public/fonts и подключаются @font-face из store.css —
      // внешних хостов для шрифтов нет, CSP пускает только свой origin (WEB-004).
    },
  },

  // cssPath, а не css: [...] — иначе @nuxtjs/tailwindcss не находит файл с @tailwind по
  // своему пути по умолчанию и подключает собственный, tailwind едет в страницу дважды
  // (см. тот же приём и комментарий в site/admin/nuxt.config.ts).
  tailwindcss: {
    cssPath: '~/assets/css/main.css',
  },

  // T-34: заголовки безопасности на каждый ответ. HSTS выставляет сам Render на своём домене.
  //
  // connect-src — только свой origin: браузер ходит в /api/* этого же Nuxt-сервера, а тот уже
  // в Postgres. Переход на страницу оплаты Robokassa — обычная навигация, CSP её не ограничивает.
  routeRules: {
    // раздел титулов переехал в каталог косметики
    '/titles': { redirect: { to: '/cosmetics?tab=title', statusCode: 301 } },
    // админка промокодов (WEB-005): не индексируется, не кэшируется. Заголовки сливаются с '/**' ниже.
    // Скрытый адрес — не защита: всё закрывает сессия в API (server/utils/promoAdminAuth.ts).
    '/admin/**': { headers: { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' } },
    '/api/admin/**': { headers: { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' } },
    '/**': {
      headers: {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        'Content-Security-Policy': [
          "default-src 'self'",
          // 'unsafe-inline': Nuxt SSR встраивает данные страницы (window.__NUXT__) инлайновым
          // <script> с разным содержимым на каждой странице — без него гидратация падает.
          "script-src 'self' 'unsafe-inline'",
          "style-src 'self' 'unsafe-inline'",
          "font-src 'self'",
          "img-src 'self' data:",
          "connect-src 'self'",
          "frame-ancestors 'none'",
          "base-uri 'self'",
          "object-src 'none'",
        ].join('; '),
      },
    },
  },

  // Приватные ключи — только на сервере Nuxt, в клиентский бандл не попадают.
  // Задаются переменными окружения (см. .env.example): NUXT_ROBOKASSA_LOGIN/PASSWORD1/PASSWORD2/HASH/TEST,
  // NUXT_PHONE_HASH_SECRET, NUXT_KASPIPOS_*, NUXT_DATABASE_URL, NUXT_DELIVERY_SERVER_TOKEN, NUXT_ADMIN_PASSWORD, NUXT_PUBLIC_SITE_URL,
  // NUXT_PUBLIC_KZT_PER_RUB.
  runtimeConfig: {
    robokassa: {
      login: '',
      password1: '',
      password2: '',
      // алгоритм подписи из технических настроек магазина: md5 | sha256
      hash: 'sha256',
      // 1 — тестовый режим (IsTest=1, тестовые пароли), 0 — боевые платежи
      test: '1',
    },
    // Секрет HMAC номера телефона (лимит «счетов на номер»). ОБЯЗАТЕЛЕН для оплаты Kaspi: пусто — Kaspi скрыт.
    // Менять нельзя: хэши уже лежат в orders.phone_hash, с новым секретом лимит по старым счетам обнулится.
    phoneHashSecret: '',
    // Kaspi Pay от имени кассира (порт tapter-dev/kaspi-pos-automation). Все значения печатает
    // scripts/kaspipos-login.mjs после входа по SMS; устройство и сессия — секреты уровня строки БД.
    kaspipos: {
      deviceId: '',
      installId: '',
      // ECDSA P-256 устройства, pkcs8 DER base64
      privateKey: '',
      tokenSn: '',
      // секрет vtoken (hex)
      secret: '',
      profileId: '',
      // версия приложения Kaspi Pay: при OldVersionToUpdate — поднять (актуальные — в issues tapter)
      appVersion: '26.0921',
      appBuild: '1115',
      // только для тестов (мок); на Render не задавать
      baseUrl: '',
      // не больше стольких счетов в сутки — защита от спама (лимита тарифа у кассира нет)
      dailyLimit: '40',
    },
    databaseUrl: '',
    // вебхук канала Discord для уведомлений владельцу (оплаты и тревоги); пусто — выключено. Секрет: только env
    discordWebhookUrl: '',
    // токен плагина WiseDelivery (X-Server-Token), не короче 32 символов
    deliveryServerToken: '',
    // 1 — выдавать и тестовые (IsTest) заказы: ТОЛЬКО локальный стенд, на Render не задавать
    deliveryAllowTest: '',
    // пароль админки промокодов /admin/promocodes (NUXT_ADMIN_PASSWORD). Пусто — админка выключена (API → 404).
    // Смена пароля обнуляет все сессии админки. Секрет: только env Render
    adminPassword: '',
    public: {
      siteUrl: 'https://wisepvp.net',
    },
  },
})
