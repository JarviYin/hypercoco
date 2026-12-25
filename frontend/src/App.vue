<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { useRouter, useRoute } from 'vue-router'
import logo from './assets/logo.png'
import WalletConnect from './components/WalletConnect.vue'
import SwitchTheme from './components/SwitchTheme.vue'
import SwitchLanguage from './components/SwitchLanguage.vue'
import LiveTickerBar from './components/Terminal/LiveTickerBar.vue'
import WsHeartbeat from './components/Terminal/WsHeartbeat.vue'
import CommandPalette from './components/Terminal/CommandPalette.vue'
import MyPositionsDock from './components/Terminal/MyPositionsDock.vue'
import PartnerReviewNoticeDialog from './components/PartnerReviewNoticeDialog.vue'
import { useCommandPalette } from './composables/useCommandPalette'
import { useFavorites } from './composables/useFavorites'
import { useTraderNotes } from './composables/useTraderNotes'
import { usePartnerApplicationWatcher } from './composables/usePartnerApplicationWatcher'
import useWallet from './hooks/useWallet'
import useAuth from './hooks/useAuth'
import useAccount from './hooks/useAccount'
import useOrder from './hooks/useOrder'
import { useTheme } from './hooks/useTheme'
import useI18n from '@/hooks/useI18n'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const appVersion = typeof __APP_VERSION__ !== 'undefined' ? `v${__APP_VERSION__}` : 'OSS'

const { walletAddress } = useWallet()
const { positionCount, unrealizedPnl } = useAccount()
const { openOrders } = useOrder()
const { loadFavorites } = useFavorites()
const { loadTraderNotes } = useTraderNotes()
const isCompactHeader = useMediaQuery('(max-width: 900px)')
const { theme, ThemeEnum } = useTheme()
const router = useRouter()
const route = useRoute()
const { isAuthenticated, me, refreshMe } = useAuth()
const { show: showPalette } = useCommandPalette()
const {
  activeNotice: partnerNotice,
  noticeOpen: partnerNoticeOpen,
  checkOnce: checkPartnerStatus,
  startWatcher: startPartnerWatcher,
  stopWatcher: stopPartnerWatcher,
} = usePartnerApplicationWatcher()
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)

function isNavActive(target: string): boolean {
  if (target === '/leaderboard') return route.path === '/' || route.path.startsWith('/leaderboard')
  if (target === '/trade') return route.path.startsWith('/trade')
  if (target === '/assets') return route.path === '/assets' || route.path === '/portfolio'
  return route.path === target
}

function openLeadApply() {
  window.dispatchEvent(new CustomEvent('hc:open-lead-apply'))
  if (route.path !== '/leaderboard' || route.query.apply !== '1') {
    router.push({ path: '/leaderboard', query: { apply: '1' } })
  }
}

onMounted(() => {
  if (isAuthenticated.value) refreshMe()
  startPartnerWatcher()
})

onUnmounted(() => {
  stopPartnerWatcher()
})

watch(() => [isAuthenticated.value, me.value?.address], ([authed]) => {
  if (authed) void checkPartnerStatus()
})

const entry = computed(() => {
  if (!isAuthenticated.value) return { show: false, label: '', to: '/' }
  if (!me.value?.agentApprovedAt || !me.value?.builderApproved) {
    return { show: true, label: t('navFinishSetup'), to: '/onboard' }
  }
  return { show: false, label: '', to: '/' }
})

const hasActivePositionsOrOrders = computed(() => positionCount.value > 0 || openOrders.value.length > 0)
const posPillTone = computed(() => {
  if (!hasActivePositionsOrOrders.value) return 'idle'
  if (unrealizedPnl.value > 0) return 'up'
  if (unrealizedPnl.value < 0) return 'down'
  return 'active'
})
const posPillPnlText = computed(() => {
  const n = Number.isFinite(unrealizedPnl.value) ? unrealizedPnl.value : 0
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
})
const posPillLabel = computed(() => {
  const p = positionCount.value
  const o = openOrders.value.length
  if (isCompactHeader.value) {
    if (!hasActivePositionsOrOrders.value) return isZh.value ? '仓位 · 0' : 'Pos · 0'
    return isZh.value
      ? `仓位(${p})${p > 0 ? ` · ${posPillPnlText.value}` : ` · 挂单(${o})`}`
      : `Pos(${p})${p > 0 ? ` · ${posPillPnlText.value}` : ` · Ord(${o})`}`
  }
  if (!hasActivePositionsOrOrders.value) return isZh.value ? '我的仓位 · 0' : 'Positions · 0'
  return isZh.value
    ? `我的仓位 (${p}) · ${posPillPnlText.value} | 挂单 (${o})`
    : `Positions (${p}) · ${posPillPnlText.value} | Orders (${o})`
})

function openPositionsDock() {
  const tab = positionCount.value > 0 ? 'positions' : openOrders.value.length > 0 ? 'orders' : 'positions'
  window.dispatchEvent(new CustomEvent('hc:open-positions-dock', { detail: { tab } }))
}

watch(isAuthenticated, (authed) => {
  if (authed) {
    void loadFavorites(true)
    void loadTraderNotes(true)
  }
}, { immediate: true })
</script>

<template>
  <el-container
    class="app-container"
    :class="{
      'rice-light': theme === ThemeEnum.Light,
      light: theme === ThemeEnum.Light,
      'ops-page': route.path.startsWith('/admin'),
    }"
  >
    <el-header class="app-header">
      <div class="header-content safe-container">
        <div class="left-content">
          <div class="brand-wrap">
            <router-link to="/leaderboard" class="brand">
              <img :src="logo" alt="HyperCoco" class="brand-logo" />
              <span class="brand-word">HyperCoco</span>
            </router-link>
            <span class="version-tag mono">{{ appVersion }}</span>
          </div>
          <span v-if="!isCompactHeader" class="nav-divider" aria-hidden="true" />
          <nav v-if="!isCompactHeader" class="main-nav">
            <router-link to="/leaderboard" class="nav-link" :class="{ 'is-active': isNavActive('/leaderboard') }">
              {{ isZh ? '精选跟单' : 'Copy' }}
            </router-link>
            <router-link to="/trade" class="nav-link" :class="{ 'is-active': isNavActive('/trade') }">
              {{ isZh ? '市场' : 'Markets' }}
            </router-link>
            <router-link to="/assets" class="nav-link" :class="{ 'is-active': isNavActive('/assets') }">
              {{ isZh ? '资产' : 'Portfolio' }}
            </router-link>
          </nav>
        </div>

        <div class="header-actions">
          <el-button v-if="entry.show && route.path !== '/onboard'" type="primary" size="small" class="entry-btn" @click="router.push(entry.to)">
            {{ entry.label }}
          </el-button>
          <button
            v-if="walletAddress"
            type="button"
            class="pos-pill mono tnum"
            :class="`pos-pill--${posPillTone}`"
            data-testid="navbar-positions-pill"
            @click="openPositionsDock"
          >
            <span class="pos-dot" aria-hidden="true" />
            <span>{{ posPillLabel }}</span>
          </button>
          <WsHeartbeat v-if="!isCompactHeader" />
          <button type="button" class="lead-btn mono" :aria-label="isZh ? '申请成为 TG 群主合伙人，赚取 50% 返佣' : 'Apply as TG Group Partner for 50% rebate'" @click="openLeadApply">
            {{ isZh ? '[群主 50%]' : '[TG PARTNER 50%]' }}
          </button>
          <button type="button" class="palette-btn mono" :aria-label="isZh ? '打开命令面板' : 'Open command palette'" @click="showPalette">
            {{ isMac ? '[⌘K]' : '[Ctrl K]' }}
          </button>
          <SwitchTheme />
          <SwitchLanguage />
          <WalletConnect />
        </div>
      </div>
    </el-header>

    <LiveTickerBar />

    <nav v-if="isCompactHeader" class="mobile-nav">
      <router-link to="/leaderboard" class="m-tab" exact-active-class="m-noop" :class="{ 'm-on': isNavActive('/leaderboard') }">
        {{ isZh ? '精选跟单' : 'Copy' }}
      </router-link>
      <router-link to="/trade" class="m-tab" exact-active-class="m-noop" :class="{ 'm-on': isNavActive('/trade') }">
        {{ isZh ? '市场' : 'Markets' }}
      </router-link>
      <router-link to="/assets" class="m-tab" exact-active-class="m-noop" :class="{ 'm-on': isNavActive('/assets') }">
        {{ isZh ? '资产' : 'Portfolio' }}
      </router-link>
    </nav>

    <el-main class="app-main">
      <div class="safe-container">
        <div class="router-view-container">
          <router-view />
        </div>
      </div>
    </el-main>

    <footer class="hl-footer">
      <div class="hl-footer-inner safe-container">
        <div class="hl-footer-line mono">
          <span class="hl-dot" aria-hidden="true" /><a class="hl-built" href="https://hyperliquid.xyz" target="_blank" rel="noopener noreferrer">BUILT ON HYPERLIQUID</a><span class="hl-sep" aria-hidden="true"> · </span><span class="hl-ver">HYPERCOCO {{ appVersion }}</span>
        </div>
      </div>
    </footer>
  </el-container>
  <CommandPalette />
  <MyPositionsDock />
  <PartnerReviewNoticeDialog v-model:open="partnerNoticeOpen" :notice="partnerNotice" :is-zh="isZh" @open-apply="openLeadApply" />
</template>

<style lang="scss" scoped>
.app-container { height: 100vh; height: 100dvh; display: flex; flex-direction: column; background: var(--hc-bg); color: var(--hc-ink); overflow-y: auto; overflow-x: hidden; }
.app-header { --el-header-height: 48px; position: sticky; top: 0; z-index: 50; padding: env(safe-area-inset-top) 0 0; background: var(--hc-bg); border-bottom: 1px solid var(--hc-line); flex-shrink: 0; }
.header-content { display: flex; align-items: center; justify-content: space-between; height: 48px; gap: 12px; @include mobile { padding: 0 12px; } }
.left-content { display: flex; align-items: center; gap: 18px; min-width: 0; flex: 1 1 auto; @include mobile { gap: 10px; } }
.brand-wrap, .brand { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; text-decoration: none; color: var(--hc-ink); }
.brand-logo { width: 24px; height: 24px; object-fit: contain; display: block; }
.brand-word { font-size: 14.5px; font-weight: 700; letter-spacing: -0.02em; color: var(--hc-ink); }
.version-tag { display: inline-flex; align-items: center; font-size: 10px; font-weight: 500; line-height: 1; padding: 3px 6px; border-radius: var(--hc-radius-sm); color: var(--hc-muted); border: 1px solid var(--hc-line); letter-spacing: 0.03em; }
.nav-divider { width: 1px; height: 18px; background: var(--hc-line); flex-shrink: 0; }
.main-nav { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
.nav-link {
  position: relative; padding: 15px 14px 14px; color: var(--hc-muted); text-decoration: none; font-family: var(--hc-font-ui); font-size: 13px; font-weight: 500; white-space: nowrap; transition: color 120ms ease;
  &:hover { color: var(--hc-ink); }
  &.is-active { color: var(--hc-ink); font-weight: 600; &::after { content: ""; position: absolute; left: 6px; right: 6px; bottom: -1px; height: 2px; background: var(--hc-accent); } }
}
.header-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.header-actions :deep(.wallet-connect .el-button--primary), .header-actions :deep(.entry-btn) { height: 30px; padding: 0 11px; font-size: 12px; font-family: var(--hc-font-ui); font-weight: 600; border-radius: var(--hc-radius); }
.pos-pill {
  display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; font-size: 11.5px; font-weight: 600; color: var(--hc-muted); background: var(--hc-surface-2); border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); cursor: pointer; white-space: nowrap; transition: border-color 120ms ease, background-color 120ms ease;
  &:hover { border-color: var(--hc-accent); color: var(--hc-ink); }
  .pos-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-faint); flex-shrink: 0; }
  &.pos-pill--up { color: var(--hc-up); background: var(--hc-up-soft); border-color: color-mix(in srgb, var(--hc-up) 55%, var(--hc-line)); .pos-dot { background: var(--hc-up); animation: hc-pulse 1.6s ease-in-out infinite; } }
  &.pos-pill--down { color: var(--hc-down); background: var(--hc-down-soft); border-color: color-mix(in srgb, var(--hc-down) 55%, var(--hc-line)); .pos-dot { background: var(--hc-down); } }
  &.pos-pill--active { color: var(--hc-accent); background: var(--hc-accent-soft); border-color: color-mix(in srgb, var(--hc-accent) 55%, var(--hc-line)); .pos-dot { background: var(--hc-accent); } }
}
.lead-btn { height: 30px; padding: 0 8px; font-size: 11px; font-weight: 600; color: var(--hc-accent); background: var(--hc-accent-soft); border: 1px solid color-mix(in srgb, var(--hc-accent) 45%, var(--hc-line)); border-radius: var(--hc-radius); cursor: pointer; white-space: nowrap; &:hover { border-color: var(--hc-accent); } }
.palette-btn { height: 30px; padding: 0 8px; font-size: 11px; color: var(--hc-muted); background: transparent; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); cursor: pointer; &:hover { color: var(--hc-ink); border-color: var(--hc-line-strong); } }
.header-actions :deep(.wallet-display) { height: 30px; padding: 0 9px; border-radius: var(--hc-radius); font-size: 11.5px; font-family: var(--hc-font-mono); }
.header-actions :deep(.language-select) { width: 74px; }
.header-actions :deep(.el-select__wrapper) { min-height: 30px; height: 30px; padding: 0 7px; border-radius: var(--hc-radius); }
.mobile-nav { position: sticky; top: 48px; z-index: 40; display: flex; padding: 0 12px; background: var(--hc-bg); border-bottom: 1px solid var(--hc-line); flex-shrink: 0; }
.m-tab { position: relative; flex: 1; text-align: center; padding: 9px 4px; text-decoration: none; font-family: var(--hc-font-ui); font-size: 12.5px; font-weight: 500; color: var(--hc-muted); white-space: nowrap; &.m-on { color: var(--hc-ink); font-weight: 600; &::after { content: ""; position: absolute; left: 16%; right: 16%; bottom: -1px; height: 2px; background: var(--hc-accent); } } }
.app-main { flex: 1 0 auto; overflow: visible; padding: 0; }
.hl-footer { flex-shrink: 0; border-top: 1px solid var(--hc-line); background: var(--hc-bg); padding-bottom: env(safe-area-inset-bottom); }
.hl-footer-inner { display: flex; align-items: center; height: 34px; font-size: 10.5px; letter-spacing: 0.05em; color: var(--hc-muted); }
.hl-footer-line { display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }
.hl-built { color: var(--hc-muted); text-decoration: none; &:hover { color: var(--hc-accent); } }
.hl-sep { color: var(--hc-faint); }
.hl-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--hc-accent); flex-shrink: 0; }
.router-view-container { position: relative; }
@media (max-width: 480px) { .brand-word { display: none; } .header-content { gap: 4px; } .header-actions { gap: 4px; } }
@media (max-width: 640px) { .palette-btn, .lead-btn, .version-tag { display: none; } .brand-word { font-size: 13.5px; } }
</style>
