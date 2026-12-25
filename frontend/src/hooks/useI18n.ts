import { watch } from 'vue'
import { useI18n as useVueI18n } from 'vue-i18n'
import { createGlobalState } from '@vueuse/core'
import { usePersistentStorage } from './useStorage'

type Locale = 'en' | 'zh'

const useGlobalLocale = createGlobalState(() => usePersistentStorage<Locale>('app-locale', 'en'))

const useI18n = () => {
  const { t, locale } = useVueI18n()
  const savedLocale = useGlobalLocale()

  const setLocale = (newLocale: Locale) => {
    locale.value = newLocale
    savedLocale.value = newLocale
  }

  watch(
    savedLocale,
    (newLocale) => {
      if (newLocale && newLocale !== locale.value) locale.value = newLocale
      if (typeof document !== 'undefined' && newLocale) {
        document.documentElement.lang = newLocale === 'zh' ? 'zh-CN' : newLocale
      }
    },
    { immediate: true },
  )

  return {
    t,
    locale,
    setLocale,
    availableLocales: ['en', 'zh'] as const,
    localeNames: { en: 'English', zh: '中文' } as const,
  }
}

export default useI18n
