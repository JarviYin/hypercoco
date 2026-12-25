import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import router from './router'
import App from './App.vue'
import './style/index.scss'
import i18n from './i18n'

// Capture ?ref= attribution on initial load so useAuth().bindReferralIfPending() can attribute after sign-in.
try {
  const rawRef = new URLSearchParams(window.location.search).get('ref')?.trim()
  if (rawRef && /^[a-zA-Z0-9_-]{1,64}$/.test(rawRef)) localStorage.setItem('hc_ref', rawRef)
} catch { /* ignore storage/URL errors */ }

// Security hygiene: purge any legacy client-side private keys from localStorage.
try {
  for (const k of Object.keys(localStorage)) {
    if (k.startsWith('HyperCocoAgentPrivateKey:') || k === 'import-private-key') localStorage.removeItem(k)
  }
} catch { /* ignore */ }

const app = createApp(App)
app.use(ElementPlus)
app.use(router)
app.use(i18n)
app.mount('#app')
