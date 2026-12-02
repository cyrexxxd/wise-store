/// Запоминает метку источника ?src= (app/utils/source.ts) при входе на сайт и при переходах внутри него.
/// Первая метка выигрывает и живёт до оформления заказа. Только клиент: сервер ничего не хранит до checkout.
import { pickSource, SOURCE_STORAGE_KEY } from '~/utils/source'

export default defineNuxtPlugin(() => {
  function remember(raw: unknown) {
    try {
      const stored = localStorage.getItem(SOURCE_STORAGE_KEY)
      const next = pickSource(stored, raw)
      if (next && next !== stored) localStorage.setItem(SOURCE_STORAGE_KEY, next)
    } catch {
      // localStorage недоступен — заказ просто уйдёт без источника
    }
  }
  const router = useRouter()
  remember(router.currentRoute.value.query.src)
  router.afterEach((to) => remember(to.query.src))
})
