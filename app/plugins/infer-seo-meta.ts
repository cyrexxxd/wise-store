import { InferSeoMetaPlugin } from '@unhead/vue/plugins'

// og:title и og:description берутся из title (с шаблоном «… · Wise Store») и description каждой страницы —
// чтобы не дублировать их в useSeoMeta на каждой странице. twitter:card задан в app.vue.
export default defineNuxtPlugin(() => {
  injectHead().use(InferSeoMetaPlugin({ twitterCard: false }))
})
