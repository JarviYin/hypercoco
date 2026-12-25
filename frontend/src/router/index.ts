import { createRouter, createWebHistory } from 'vue-router'
import { applyPageMeta, type PageMeta } from '@/utils/pageMeta'

const Home = () => import('../views/Home/Home.vue')
const MarketWorkspace = () => import('../views/Trade/MarketWorkspace.vue')
const Login = () => import('../views/Login.vue')
const MarketDiscovery = () => import('../views/MarketDiscovery.vue')
const Onboard = () => import('../views/Onboard.vue')
const Portfolio = () => import('../views/Portfolio.vue')
const AdminDashboard = () => import('../views/AdminDashboard.vue')

const routes = [
  {
    path: '/',
    name: 'HomeCopyTrading',
    component: MarketDiscovery,
    meta: {
      title: 'HyperCoco — On-Chain Finance: US Stocks, Oil, Gold & Crypto',
      description: '24/7 non-custodial On-Chain Finance: copy AI-screened smart money and trade US stocks, oil, gold, and crypto.',
    },
  },
  {
    path: '/leaderboard',
    name: 'Leaderboard',
    component: MarketDiscovery,
    meta: {
      title: 'On-Chain Finance Copy Trading — HyperCoco',
      description: 'Track AI-screened smart money in 24/7 On-Chain Finance — US stocks, oil, gold, and crypto.',
    },
  },
  {
    path: '/trade',
    name: 'Trade',
    component: Home,
    meta: {
      title: 'Markets — US Stocks, Oil, Gold & Crypto | HyperCoco',
      description: '24/7 on-chain US stocks, oil, gold, commodities, and crypto perpetuals on Hyperliquid.',
    },
  },
  { path: '/trade/:venue(core|xyz)/:symbol', name: 'MarketWorkspace', component: MarketWorkspace },
  {
    path: '/login',
    name: 'Login',
    component: Login,
    meta: {
      title: 'Connect wallet — HyperCoco',
      description: 'Connect your browser wallet to copy smart money and trade Hyperliquid perpetuals.',
    },
  },
  {
    path: '/onboard',
    name: 'Onboard',
    component: Onboard,
    meta: {
      title: 'Authorize Hyperliquid Trading — HyperCoco',
      description: 'Approve the non-custodial trading agent so HyperCoco can place orders you confirm. Withdrawals are protocol-forbidden.',
    },
  },
  { path: '/assets', name: 'Assets', component: Portfolio, meta: { index: false, title: 'Assets — HyperCoco' } },
  { path: '/portfolio', redirect: '/assets' },
  { path: '/position', redirect: '/assets' },
  { path: '/orders', redirect: '/assets' },
  { path: '/history', redirect: '/assets' },
  { path: '/follows', redirect: '/?tab=follows' },
  { path: '/admin', name: 'AdminDashboard', component: AdminDashboard, meta: { index: false, title: 'Admin — HyperCoco' } },
  { path: '/admin/loop', redirect: '/admin' },
  { path: '/ai', redirect: '/leaderboard' },
  { path: '/landing', redirect: '/leaderboard' },
  { path: '/competition', redirect: '/leaderboard' },
]

const router = createRouter({ history: createWebHistory(), routes })

router.afterEach((to) => {
  applyPageMeta(
    to.path,
    (to.meta ?? {}) as PageMeta,
    typeof to.params.symbol === 'string' ? to.params.symbol : undefined,
  )
})

const CHUNK_RELOAD_KEY = 'hc_chunk_reload_at'
function recoverStaleChunk(targetPath?: string) {
  if (typeof window === 'undefined') return
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0')
    if (Date.now() - last < 15_000) return
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()))
  } catch { /* ignore */ }
  window.location.assign(targetPath || window.location.href)
}

router.onError((err, to) => {
  if (/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(String((err as Error)?.message || err || ''))) {
    recoverStaleChunk(to?.fullPath)
  }
})

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault()
    recoverStaleChunk()
  })
}

export default router
