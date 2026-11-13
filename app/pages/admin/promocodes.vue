<script setup lang="ts">
// Админка промокодов (WEB-005): вход по паролю, список кодов со счётчиками, создание и выключение.
// Адрес не ссылается из меню и не индексируется (noindex здесь и X-Robots-Tag в nuxt.config), но защита — не в этом:
// каждый запрос к /api/admin/* проверяет подписанную HttpOnly-cookie сессии. Пароль в браузере не хранится.
// Данных заказов и покупателей страница не получает — только коды и число оплат/резервов.
import { formatKzt } from '~/utils/formatPrice'

useSeoMeta({ title: 'Промокоды', robots: 'noindex, nofollow' })

type Kind = 'percent' | 'fixed'
type Scope = 'all' | 'type' | 'slugs'
type ProductType = 'rank' | 'currency'
interface PromoItem {
  id: number
  code: string
  kind: Kind
  value: number
  scope: Scope
  scopeType: ProductType | null
  scopeSlugs: string[] | null
  expiresAt: string | null
  maxUses: number | null
  active: boolean
  createdAt: string
  used: number
  reserved: number
}
interface Product { slug: string; name: string; type: ProductType }

// off — админка выключена на сервере (NUXT_ADMIN_PASSWORD не задан)
const phase = ref<'loading' | 'login' | 'ready' | 'off'>('loading')
const codes = ref<PromoItem[]>([])
const products = ref<Product[]>([])
const loadError = ref<string | null>(null)

function apiMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: { data?: { message?: unknown } } })?.data?.data
  return typeof data?.message === 'string' ? data.message : fallback
}
const statusOf = (error: unknown) => (error as { statusCode?: number })?.statusCode

async function load() {
  loadError.value = null
  try {
    const res = await $fetch<{ codes: PromoItem[]; products: Product[] }>('/api/admin/promocodes')
    codes.value = res.codes
    products.value = res.products
    phase.value = 'ready'
  } catch (error) {
    const st = statusOf(error)
    if (st === 401) phase.value = 'login'
    else if (st === 404) phase.value = 'off'
    else {
      loadError.value = apiMessage(error, 'Не получилось загрузить список. Обновите страницу.')
      if (phase.value === 'loading') phase.value = 'login'
    }
  }
}

// ── вход / выход ──
const password = ref('')
const loginError = ref<string | null>(null)
const loggingIn = ref(false)

async function login() {
  if (!password.value || loggingIn.value) return
  loggingIn.value = true
  loginError.value = null
  try {
    await $fetch('/api/admin/promocodes/login', { method: 'POST', body: { password: password.value } })
    await load()
  } catch (error) {
    if (statusOf(error) === 404) phase.value = 'off'
    loginError.value = apiMessage(error, 'Не получилось войти. Попробуйте ещё раз.')
  } finally {
    // пароль не держим в памяти страницы дольше попытки
    password.value = ''
    loggingIn.value = false
  }
}

async function logout() {
  await $fetch('/api/admin/promocodes/logout', { method: 'POST' }).catch(() => {})
  codes.value = []
  phase.value = 'login'
}

// ── создание ──
const form = reactive({
  code: '',
  kind: 'percent' as Kind,
  value: '',
  scope: 'all' as Scope,
  scopeType: 'rank' as ProductType,
  scopeSlugs: [] as string[],
  expiresAt: '',
  maxUses: '',
})
const formError = ref<string | null>(null)
const formOk = ref<string | null>(null)
const saving = ref(false)

async function create() {
  if (saving.value) return
  saving.value = true
  formError.value = null
  formOk.value = null
  try {
    await $fetch('/api/admin/promocodes', {
      method: 'POST',
      body: {
        code: form.code,
        kind: form.kind,
        value: Number(form.value),
        scope: form.scope,
        scopeType: form.scope === 'type' ? form.scopeType : null,
        scopeSlugs: form.scope === 'slugs' ? form.scopeSlugs : null,
        // datetime-local — время браузера администратора; на сервер уходит точный момент в UTC
        expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
        maxUses: form.maxUses === '' ? null : Number(form.maxUses),
      },
    })
    formOk.value = `Код ${form.code.trim().toUpperCase()} создан.`
    Object.assign(form, { code: '', value: '', scopeSlugs: [], expiresAt: '', maxUses: '' })
    await load()
  } catch (error) {
    if (statusOf(error) === 401) phase.value = 'login'
    formError.value = apiMessage(error, 'Не получилось создать код.')
  } finally {
    saving.value = false
  }
}

// ── выключение ──
async function disable(p: PromoItem) {
  if (!confirm(`Выключить ${p.code}? Новые заказы с ним не оформятся, включить обратно нельзя.`)) return
  try {
    await $fetch(`/api/admin/promocodes/${p.id}`, { method: 'DELETE' })
    await load()
  } catch (error) {
    if (statusOf(error) === 401) phase.value = 'login'
    loadError.value = apiMessage(error, 'Не получилось выключить код.')
  }
}

// ── отображение ──
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const fmtDate = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : '—')
const discountText = (p: Pick<PromoItem, 'kind' | 'value'>) => (p.kind === 'percent' ? `−${p.value}%` : `−${formatKzt(p.value)}`)
const typeName = (t: ProductType | null) => (t === 'rank' ? 'Роли' : t === 'currency' ? 'Когти' : '—')
function scopeText(p: PromoItem): string {
  if (p.scope === 'all') return 'Все товары, кроме разбана'
  if (p.scope === 'type') return typeName(p.scopeType)
  return (p.scopeSlugs ?? []).map((s) => products.value.find((x) => x.slug === s)?.name ?? s).join(', ')
}
function stateText(p: PromoItem): string {
  if (!p.active) return 'Выключен'
  if (p.expiresAt && Date.parse(p.expiresAt) <= Date.now()) return 'Истёк'
  if (p.maxUses !== null && p.used + p.reserved >= p.maxUses) return 'Исчерпан'
  return 'Действует'
}

onMounted(load)
</script>

<template>
  <section class="stack">
    <div class="page-card">
      <h1>Промокоды</h1>
      <p>Создание и выключение кодов скидки. Коды не удаляются — только выключаются.</p>
    </div>

    <p v-if="phase === 'loading'" class="grid-empty">Загрузка…</p>

    <p v-else-if="phase === 'off'" class="grid-empty">Админка выключена: на сервере не задан пароль (NUXT_ADMIN_PASSWORD).</p>

    <form v-else-if="phase === 'login'" class="panel admin-login" @submit.prevent="login">
      <div class="nick-field">
        <label for="admin-password">Пароль</label>
        <input id="admin-password" v-model="password" type="password" autocomplete="current-password" required>
      </div>
      <p v-if="loginError" class="cart-error">{{ loginError }}</p>
      <p v-else-if="loadError" class="cart-error">{{ loadError }}</p>
      <button class="btn btn-gold" type="submit" :disabled="!password || loggingIn">{{ loggingIn ? 'Входим…' : 'Войти' }}</button>
    </form>

    <template v-else>
      <form class="panel admin-form" @submit.prevent="create">
        <div class="admin-head">
          <h2>Новый код</h2>
          <button class="btn btn-sm" type="button" @click="logout">Выйти</button>
        </div>
        <div class="admin-grid">
          <div class="nick-field">
            <label for="pc-code">Код</label>
            <input id="pc-code" v-model="form.code" type="text" autocomplete="off" spellcheck="false" maxlength="32"
              placeholder="HALLOWEEN15" required>
          </div>
          <div class="nick-field">
            <label for="pc-kind">Тип скидки</label>
            <select id="pc-kind" v-model="form.kind">
              <option value="percent">Процент</option>
              <option value="fixed">Сумма, ₸</option>
            </select>
          </div>
          <div class="nick-field">
            <label for="pc-value">{{ form.kind === 'percent' ? 'Скидка, %' : 'Скидка, ₸' }}</label>
            <input id="pc-value" v-model="form.value" type="number" inputmode="numeric" min="1"
              :max="form.kind === 'percent' ? 100 : 1000000" step="1" required>
          </div>
          <div class="nick-field">
            <label for="pc-expires">Действует до</label>
            <input id="pc-expires" v-model="form.expiresAt" type="datetime-local">
          </div>
          <div class="nick-field">
            <label for="pc-max">Лимит использований</label>
            <input id="pc-max" v-model="form.maxUses" type="number" inputmode="numeric" min="1" step="1" placeholder="без лимита">
          </div>
          <div class="nick-field">
            <label for="pc-scope">На что действует</label>
            <select id="pc-scope" v-model="form.scope">
              <option value="all">Все товары (кроме разбана)</option>
              <option value="type">Тип товаров</option>
              <option value="slugs">Выбранные товары</option>
            </select>
          </div>
        </div>

        <div v-if="form.scope === 'type'" class="nick-field">
          <label for="pc-type">Тип</label>
          <select id="pc-type" v-model="form.scopeType">
            <option value="rank">Роли</option>
            <option value="currency">Когти</option>
          </select>
        </div>
        <fieldset v-if="form.scope === 'slugs'" class="admin-slugs">
          <legend>Товары</legend>
          <label v-for="p in products" :key="p.slug">
            <input v-model="form.scopeSlugs" type="checkbox" :value="p.slug"> {{ p.name }}
          </label>
        </fieldset>

        <p class="admin-note">Итог заказа со скидкой не опускается ниже 100 ₸; фиксированная скидка — не больше суммы подходящих товаров.</p>
        <p v-if="formError" class="cart-error">{{ formError }}</p>
        <p v-if="formOk" class="admin-ok">{{ formOk }}</p>
        <button class="btn btn-gold" type="submit" :disabled="saving">{{ saving ? 'Создаём…' : 'Создать код' }}</button>
      </form>

      <p v-if="loadError" class="cart-error">{{ loadError }}</p>
      <p v-if="!codes.length" class="grid-empty">Кодов пока нет.</p>
      <div v-else class="tbl-scroll">
        <table class="tbl">
          <thead>
            <tr>
              <th>Код</th>
              <th>Скидка</th>
              <th>Область</th>
              <th>До</th>
              <th class="num">Лимит</th>
              <th class="num">Оплачено</th>
              <th class="num">В резерве</th>
              <th>Статус</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in codes" :key="p.id" :class="{ off: !p.active }">
              <td><b>{{ p.code }}</b></td>
              <td class="num">{{ discountText(p) }}</td>
              <td>{{ scopeText(p) }}</td>
              <td>{{ fmtDate(p.expiresAt) }}</td>
              <td class="num">{{ p.maxUses ?? '∞' }}</td>
              <td class="num">{{ p.used }}</td>
              <td class="num">{{ p.reserved }}</td>
              <td>{{ stateText(p) }}</td>
              <td><button v-if="p.active" class="btn btn-sm" type="button" @click="disable(p)">Выключить</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.admin-login { display: flex; flex-direction: column; gap: 12px; max-width: 360px; }
.admin-form { display: flex; flex-direction: column; gap: 14px; }
.admin-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.admin-head h2 {
  margin: 0;
  font-family: var(--f-pixel);
  font-weight: 400;
  font-synthesis: none;
  font-size: 1rem;
  text-transform: uppercase;
  color: var(--ink);
}
.admin-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px 16px; }
/* поля прижаты к низу ячейки: если подпись перенесётся на узком экране, поля ряда всё равно на одной линии */
.admin-grid > .nick-field { display: flex; flex-direction: column; justify-content: flex-end; }
/* одна высота у текста, числа, даты и списка — иначе браузерные поля расходятся на 1–3 px */
.admin-grid input, .admin-grid select { height: 44px; box-sizing: border-box; }
/* select — как поля ввода .nick-field */
.nick-field select {
  width: 100%;
  padding: 10px 12px;
  font-family: var(--f-pixel);
  font-synthesis: none;
  font-size: .9rem;
  color: var(--ink);
  background: #000;
  border: var(--gs) solid #3E3E3E;
  border-radius: 0;
}
.nick-field select:focus { outline: none; border-color: var(--accent); }
.admin-slugs { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 0; padding: 10px 12px; border: 1px solid var(--line-hi); }
.admin-slugs legend { padding: 0 6px; font-family: var(--f-pixel); font-synthesis: none; font-size: .8rem; color: var(--ink); }
.admin-slugs label { display: inline-flex; align-items: center; gap: 6px; font-size: .9rem; cursor: pointer; }
.admin-note { margin: 0; font-size: .8rem; color: var(--muted); }
.admin-ok { margin: 0; font-size: .84rem; color: var(--green); }
.admin-form .btn-gold, .admin-login .btn-gold { align-self: flex-start; }
.tbl tr.off > * { color: var(--muted); }
</style>
