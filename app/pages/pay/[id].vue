<script setup lang="ts">
// Оплата Kaspi по QR (с 2026-12-11; старые заказы — счёт на номер). Страница раз в 5 с спрашивает статус заказа
// (/api/orders/<id>?t=<token>); сервер при этом сам сверяется с Kaspi. QR живёт несколько минут: после срока —
// кнопка «Новый QR» (POST /api/orders/<id>/qr). На телефоне QR не отсканировать — кнопка «Оплатить в Kaspi».
import { useCart } from '~/composables/useCart'
import { formatKzt } from '~/utils/formatPrice'

useSeoMeta({ title: 'Оплата в Kaspi', robots: 'noindex' })

const route = useRoute()
const id = String(route.params.id)
const token = String(route.query.t ?? '')
// legacy — заказ отключённого провайдера: сайт его больше не проверяет, оплату подтверждает только поддержка
interface QrState { svg: string; payUrl: string; expiresAt: string; refreshAfter: string; canRefresh: boolean }
interface OrderState { invId: number; state: 'pending' | 'paid' | 'failed' | 'refunded'; providerStatus: string | null; amount: number; test: boolean; legacy?: boolean; qr?: QrState }
const order = ref<OrderState | null>(null)
const notFound = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
// после отмены/ошибки ещё 15 минут проверяем реже: Kaspi может провести оплату в последний момент
const startedFailedAt = ref<number | null>(null)

async function poll() {
  try {
    order.value = await $fetch<OrderState>(`/api/orders/${id}`, { query: { t: token } })
  } catch (e) {
    if ((e as { statusCode?: number }).statusCode === 404) { notFound.value = true; return }
  }
  if (order.value?.state === 'paid') useCart().items.value = []
  if (order.value?.state === 'pending') timer = setTimeout(poll, 5000)
  if (order.value?.state === 'failed' && !order.value.legacy) {
    startedFailedAt.value ??= Date.now()
    if (Date.now() - startedFailedAt.value < 15 * 60_000) timer = setTimeout(poll, 30_000)
  }
}

// часы для таймера QR
const nowMs = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
const qr = computed(() => order.value?.qr)
const secondsLeft = computed(() => (qr.value ? Math.max(0, Math.ceil((Date.parse(qr.value.expiresAt) - nowMs.value) / 1000)) : 0))
const qrExpired = computed(() => !!qr.value && (order.value?.providerStatus === 'qr_expired' || secondsLeft.value === 0))
const refreshWait = computed(() => (qr.value ? Math.max(0, Math.ceil((Date.parse(qr.value.refreshAfter) - nowMs.value) / 1000)) : 0))
const timeLeft = computed(() => `${Math.floor(secondsLeft.value / 60)}:${String(secondsLeft.value % 60).padStart(2, '0')}`)
const refreshing = ref(false)
const refreshError = ref<string | null>(null)

async function refreshQr() {
  if (refreshing.value) return
  refreshing.value = true
  refreshError.value = null
  try {
    await $fetch(`/api/orders/${id}/qr`, { method: 'POST', query: { t: token } })
  } catch (e) {
    const msg = (e as { data?: { data?: { message?: unknown } } })?.data?.data?.message
    refreshError.value = typeof msg === 'string' ? msg : 'Не получилось создать новый QR. Попробуйте ещё раз.'
  }
  clearTimeout(timer)
  await poll()
  refreshing.value = false
}

onMounted(() => {
  poll()
  clock = setInterval(() => { nowMs.value = Date.now() }, 1000)
})
onBeforeUnmount(() => { clearTimeout(timer); clearInterval(clock) })
</script>

<template>
  <section class="stack">
    <div class="page-card">
      <h1>Оплата в Kaspi</h1>
      <p v-if="order">Заказ №{{ order.invId }} · <span class="price-num">{{ formatKzt(order.amount) }}</span><template v-if="order.test"> · тестовый режим (без выдачи)</template></p>
    </div>

    <p v-if="notFound" class="grid-empty">Заказ не найден. Проверьте ссылку или напишите в поддержку.</p>

    <div v-else-if="order?.state === 'pending' && qr" class="kaspi-wait">
      <div v-if="!qrExpired" class="kaspi-qr">
        <!-- SVG собран на сервере библиотекой uqr из ссылки Kaspi — не из ввода покупателя -->
        <div class="qr-img" role="img" aria-label="QR-код для оплаты в Kaspi" v-html="qr.svg" />
        <p class="qr-timer">QR действует ещё <b>{{ timeLeft }}</b></p>
        <a class="btn btn-gold qr-pay" :href="qr.payUrl" rel="noopener">Оплатить в приложении Kaspi</a>
      </div>
      <div v-else class="kaspi-qr">
        <p><b>Время QR истекло.</b> Если вы уже оплатили — подождите, страница обновится сама.</p>
        <button v-if="qr.canRefresh" class="btn btn-gold" :disabled="refreshing || refreshWait > 0" @click="refreshQr">
          {{ refreshing ? 'Создаём…' : refreshWait > 0 ? `Новый QR через ${refreshWait} с` : 'Получить новый QR' }}
        </button>
        <p v-else>Заказ слишком старый — оформите его заново.</p>
        <small v-if="refreshError" class="qr-error">{{ refreshError }}</small>
      </div>
      <ol>
        <li>Откройте <b>Kaspi.kz</b> → <b>Kaspi QR</b> и отсканируйте код. С телефона — нажмите «Оплатить в приложении Kaspi».</li>
        <li>Проверьте сумму и получателя (<b>ИП CYREX</b>, Wise Store) и подтвердите оплату.</li>
        <li>Эта страница обновится сама — покупка придёт в игру за несколько минут.</li>
      </ol>
      <p class="hint">Никаких счетов на номер магазин не выставляет. Если вам пришёл счёт «от Wise Store», которого вы не
        оформляли, — не оплачивайте его.</p>
    </div>

    <div v-else-if="!order || order.state === 'pending'" class="kaspi-wait">
      <div class="spinner" aria-hidden="true" />
      <ol>
        <li>Откройте приложение <b>Kaspi.kz</b> — туда пришёл счёт от <b>ИП CYREX</b> (Wise Store).</li>
        <li>Проверьте сумму и оплатите. Счёт действует 24 часа.</li>
        <li>Эта страница обновится сама — покупка придёт в игру за несколько минут.</li>
      </ol>
      <p class="hint">Счёт не пришёл? Проверьте номер в Kaspi → «Мои платежи» → «Счета». Страницу можно
        закрыть: сайт сам проверяет оплату, и покупка будет выдана автоматически.</p>
    </div>

    <div v-else-if="order.state === 'paid'" class="kaspi-done">
      <h2>Оплачено!</h2>
      <p>Покупка придёт на ваш ник в течение нескольких минут. Не в сети — при следующем входе на сервер.</p>
      <NuxtLink class="btn btn-gold" to="/">Вернуться в магазин</NuxtLink>
    </div>

    <div v-else-if="order.state === 'refunded'" class="kaspi-fail">
      <h2>Оплата возвращена</h2>
      <p>По этому заказу оформлен возврат денег в Kaspi. Вопросы — в поддержку.</p>
      <NuxtLink class="btn" to="/contacts">Контакты</NuxtLink>
    </div>

    <div v-else-if="order.legacy" class="kaspi-fail">
      <h2>Счёт больше не проверяется</h2>
      <p>Если вы оплатили — напишите в поддержку, заказ №{{ order.invId }}. Если нет — корзина сохранилась, оформите заново.</p>
      <NuxtLink class="btn" to="/contacts">Контакты</NuxtLink>
    </div>

    <div v-else class="kaspi-fail">
      <h2>{{ order.providerStatus === 'error' || order.providerStatus === 'lost' ? 'Kaspi не смог создать оплату' : 'Заказ пока не оплачен' }}</h2>
      <p v-if="order.providerStatus === 'error' || order.providerStatus === 'lost'">Оформите заказ ещё раз — корзина сохранилась.</p>
      <p v-else>Оплата {{ order.providerStatus === 'expired' ? 'истекла' : 'отменена' }}. Если вы всё же успели оплатить — покупка придёт
        автоматически, страница продолжает проверять. Если нет — корзина сохранилась, оформите заново.</p>
      <NuxtLink class="btn" to="/">В магазин</NuxtLink>
    </div>
  </section>
</template>

<style scoped>
.kaspi-qr { display: flex; flex-direction: column; align-items: center; gap: 10px; margin-bottom: 16px; text-align: center; }
.qr-img { width: min(260px, 100%); aspect-ratio: 1; background: #fff; padding: 8px; }
.qr-img :deep(svg) { display: block; width: 100%; height: 100%; }
.qr-timer { margin: 0; }
.qr-error { color: var(--red); }
/* на широком экране QR сканируют с другого устройства, ссылка — для телефона */
@media (min-width: 900px) and (hover: hover) { .qr-pay { display: none; } }
</style>
