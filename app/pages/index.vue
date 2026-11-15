<script setup lang="ts">
// Главная (WEB-004, как store.pvphq.com): «Играть» с IP и «Discord», избранные товары (роли из каталога),
// правила покупки, блоки «Возврат» и «Поддержка».
import { EVENT_ROLE_SLUG, PRODUCT_TYPE, useCatalogProductsByType } from '~/composables/useCatalogApi'
import { PENDING, SELLER } from '~/data/seller'
import { formatKzt } from '~/utils/formatPrice'

useSeoMeta({
  title: 'Магазин',
  description: 'Официальный магазин сервера CATIERS: роли, Когти, кейсы и косметика. Оплата в тенге, выдача на ник.',
})

// избранное — роли CAT, Wise и Premium; цены и названия — из каталога, как на /roles
const { products: allRoles, pending, error } = useCatalogProductsByType(PRODUCT_TYPE.Rank)
// Event — не ступень лестницы, на главной три колонки; он на /roles
const roles = computed(() => allRoles.value.filter((p) => p.slug !== EVENT_ROLE_SLUG))
</script>

<template>
  <div class="stack">
    <h1 class="sr-only">Магазин Wise Store — сервер CATIERS</h1>
    <div class="cta-row">
      <section class="cta" aria-labelledby="cta-play">
        <div class="cta-head">
          <ItemIcon icon="play" :size="52" />
          <div>
            <h2 id="cta-play">Играть</h2>
            <small>Как зайти на сервер</small>
          </div>
        </div>
        <ol class="num-steps">
          <li><span>Запусти <b>Minecraft: Java Edition</b>.</span></li>
          <li><span>«Сетевая игра» → «Добавить сервер».</span></li>
          <li><span>Вставь IP и подключайся.</span></li>
        </ol>
        <div class="cta-foot"><IpChip /></div>
      </section>

      <section class="cta" aria-labelledby="cta-discord">
        <div class="cta-head">
          <ItemIcon icon="community" :size="52" />
          <div>
            <h2 id="cta-discord">Discord</h2>
            <small>Сообщество CATIERS</small>
          </div>
        </div>
        <p>Новости сервера, ивенты, тир-тесты и поддержка по покупкам — всё в нашем Discord.</p>
        <div class="cta-foot">
          <a class="btn btn-gold btn-block" :href="SELLER.discord" target="_blank" rel="noopener">Открыть Discord</a>
        </div>
      </section>
    </div>

    <section aria-labelledby="featured">
      <div class="block-head">
        <h2 id="featured">Избранные товары</h2>
        <NuxtLink class="all-link" to="/roles">Все &gt;</NuxtLink>
      </div>
      <p v-if="error" class="grid-empty">Не получилось загрузить товары. Попробуйте обновить страницу.</p>
      <div v-else-if="!pending" class="feat-grid">
        <NuxtLink v-for="p in roles" :key="p.slug" class="feat" to="/roles">
          <ItemIcon :icon="p.icon ?? 'crown_cat'" :size="56" />
          <span>
            <b :class="`rk-${p.tone}`">{{ p.name }}</b>
            <span class="price-num">{{ formatKzt(p.price) }}</span>
            <small>30 дней</small>
          </span>
        </NuxtLink>
      </div>
    </section>

    <section class="panel welcome" aria-labelledby="welcome">
      <h2 id="welcome">Добро пожаловать в Wise Store</h2>
      <p>Роли, Когти и косметика для PvP-сервера CATIERS. Перед покупкой прочитай короткие правила:</p>
      <ul class="rules">
        <li>Покупая, ты принимаешь <NuxtLink to="/offer">публичную оферту</NuxtLink>. Цены — в тенге (₸), оплата через Kaspi.</li>
        <li><b>Ник указывай точно</b>, с учётом регистра: покупка приходит на ник из корзины, изменить его после оплаты нельзя.</li>
        <li>Не в сети в момент оплаты — не страшно: покупка выдастся автоматически при следующем входе на сервер.</li>
        <li>Вопросы по оплате и выдаче — на <a v-if="SELLER.email" :href="`mailto:${SELLER.email}`">{{ SELLER.email }}</a><template v-else>{{ PENDING }}</template>; укажи ник и номер заказа.</li>
      </ul>
    </section>

    <div class="info-row">
      <section class="info-box red" aria-labelledby="refund">
        <h2 id="refund">Возврат</h2>
        <p>До выдачи покупки — полный возврат. После выдачи покупка считается исполненной; деньги вернём, если товар не пришёл, выдан не тот или списано дважды.</p>
        <p>Обращение рассматриваем до 3 рабочих дней, деньги возвращаются тем же способом, что и оплата.</p>
        <NuxtLink class="all-link" to="/returns">Условия возврата &gt;</NuxtLink>
      </section>

      <section class="info-box blue" aria-labelledby="support">
        <h2 id="support">Поддержка</h2>
        <dl>
          <dt>Email</dt>
          <dd><a v-if="SELLER.email" :href="`mailto:${SELLER.email}`">{{ SELLER.email }}</a><template v-else>{{ PENDING }}</template></dd>
          <dt>Discord</dt>
          <dd><a :href="SELLER.discord" target="_blank" rel="noopener">{{ SELLER.discord.replace('https://', '') }}</a></dd>
          <dt>Часы</dt>
          <dd>{{ SELLER.supportHours }}</dd>
        </dl>
        <NuxtLink class="all-link" to="/contacts">Все контакты &gt;</NuxtLink>
      </section>
    </div>
  </div>
</template>
