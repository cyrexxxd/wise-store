<script setup lang="ts">
// Поле с IP сервера и кнопка «Скопировать IP» (блок «Как зайти на сервер»). Логика копирования —
// перенос store.js 1:1, только вместо innerText-трюка используется реактивное состояние copied.
const props = withDefaults(defineProps<{ ip?: string }>(), { ip: 'catiers.xyz' })

const copied = ref(false)
let resetTimer: ReturnType<typeof setTimeout> | undefined

async function copyIp() {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(props.ip)
      showCopied()
      return
    }
    fallbackCopy()
  } catch {
    fallbackCopy()
  }
}

function fallbackCopy() {
  // Старые браузеры / небезопасный контекст без Clipboard API — тот же трюк с textarea,
  // что был в оригинальном store.js.
  const ta = document.createElement('textarea')
  ta.value = props.ip
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  document.body.removeChild(ta)
  if (ok) showCopied()
}

function showCopied() {
  copied.value = true
  clearTimeout(resetTimer)
  resetTimer = setTimeout(() => {
    copied.value = false
  }, 1400)
}

onBeforeUnmount(() => clearTimeout(resetTimer))
</script>

<template>
  <div class="ip-field">
    <span class="ip-val" aria-label="IP сервера">{{ ip }}</span>
    <button class="btn" :class="{ 'btn-gold': copied }" title="Скопировать IP сервера" @click="copyIp">
      <svg class="pico"><use :href="copied ? '#ic-check' : '#ic-copy'" /></svg>{{ copied ? 'Скопировано' : 'Скопировать IP' }}
    </button>
  </div>
</template>
