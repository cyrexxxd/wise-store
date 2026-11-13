<script setup lang="ts">
// Заголовок по умолчанию — конкретные страницы переопределяют через useSeoMeta.
useSeoMeta({
  titleTemplate: (title) => (title ? `${title} · Wise Store` : 'Wise Store'),
})

// Общие SEO-теги: canonical без query (?tab=… не плодит дубли), превью ссылок (OG) и имя сайта для Google.
const siteUrl = useRuntimeConfig().public.siteUrl.replace(/\/$/, '')
const route = useRoute()
const pageUrl = computed(() => siteUrl + route.path)

useSeoMeta({
  ogSiteName: 'Wise Store',
  ogType: 'website',
  ogLocale: 'ru_RU',
  ogUrl: pageUrl,
  ogImage: `${siteUrl}/og-image.png`,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageAlt: 'Wise Store — магазин сервера CATIERS',
  twitterCard: 'summary_large_image',
})

useHead({
  link: [{ rel: 'canonical', href: pageUrl }],
  script: [
    {
      type: 'application/ld+json',
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: 'Wise Store',
        alternateName: 'wisepvp.net',
        url: `${siteUrl}/`,
      }),
    },
  ],
})
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
