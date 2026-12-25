import { createI18n } from 'vue-i18n'
import en from './locales/en.json'
import zh from './locales/zh.json'

const getSavedLocale = (): 'en' | 'zh' => {
  try {
    const saved = localStorage.getItem('app-locale')
    if (saved === 'en' || saved === 'zh') return saved
  } catch { /* ignore */ }
  try {
    if ((navigator.language || '').toLowerCase().startsWith('zh')) return 'zh'
  } catch { /* ignore */ }
  return 'en'
}

export default createI18n({
  legacy: false,
  locale: getSavedLocale(),
  fallbackLocale: 'en',
  messages: { en, zh },
})
