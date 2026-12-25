<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElDrawer } from 'element-plus'
import { useAccount, useMobile, useOrder } from '@/hooks'
import { useUserFills } from '@/hooks/useUserFills'
import useI18n from '@/hooks/useI18n'
import { fmtCompactUsd } from '@/utils/format'
import AssetPositions from '@/components/Foot/AssetPositions.vue'
import OpenOrders from '@/components/Foot/OpenOrders.vue'
import UserFills from '@/components/Foot/UserFills.vue'

type DockTab = 'positions' | 'orders' | 'fills'
const router = useRouter()
const { locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { isMobile } = useMobile()
const { summaryInfo, assetPositions, positionCount, unrealizedPnl, getClearinghouseState } = useAccount()
const { openOrders, getOpenOrders } = useOrder()
const { userFills, getUserFills } = useUserFills()

const visible = ref(false)
const activeTab = ref<DockTab>('positions')
const refreshing = ref(false)
const totalExposure = computed(() => assetPositions.value.reduce((s, i) => s + Math.abs(Number(i.position.positionValue || 0)), 0))
const fmtSignedUsd = (v: number) => { const n = Number.isFinite(v) ? v : 0; return `${n > 0 ? '+' : n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }

function selectTab(tab: DockTab) {
  activeTab.value = tab
  if (tab === 'orders') void getOpenOrders({ silent: openOrders.value.length > 0 })
  else if (tab === 'fills') void getUserFills({ silent: userFills.value.length > 0 })
}

async function refresh() {
  refreshing.value = true
  try { await Promise.allSettled([getClearinghouseState({ force: true }), getOpenOrders({ force: true }), getUserFills({ force: true })]) }
  finally { refreshing.value = false }
}

function onGlobalOpen(ev: Event) {
  activeTab.value = (ev as CustomEvent<{ tab?: DockTab }>).detail?.tab ?? 'positions'
  visible.value = true
  void refresh()
}
onMounted(() => window.addEventListener('hc:open-positions-dock', onGlobalOpen))
onBeforeUnmount(() => window.removeEventListener('hc:open-positions-dock', onGlobalOpen))
const goTo = (path: string) => { visible.value = false; void router.push(path) }
</script>

<template>
  <el-drawer v-model="visible" :size="isMobile ? '96%' : 'min(940px, 72vw)'" direction="rtl" append-to-body class="positions-dock-drawer">
    <template #header>
      <div class="dock-head">
        <div class="dock-title-wrap"><span class="dock-title">{{ isZh ? '我的订单与仓位' : 'My Orders & Positions' }}</span><span class="dock-sub mono tnum">{{ isZh ? '实时账户快照' : 'LIVE ACCOUNT' }}</span></div>
        <button type="button" class="dock-refresh mono" :disabled="refreshing" @click="refresh">{{ refreshing ? (isZh ? '刷新中…' : 'SYNCING…') : (isZh ? '刷新' : 'REFRESH') }}</button>
      </div>
    </template>
    <div class="dock-body">
      <div class="dock-kpis">
        <div class="kpi-cell"><span class="kpi-l">{{ isZh ? '账户净值' : 'Account Equity' }}</span><strong class="kpi-v mono tnum">{{ fmtCompactUsd(summaryInfo.accountValue) }}</strong></div>
        <div class="kpi-cell"><span class="kpi-l">{{ isZh ? '可用 USDC' : 'Free USDC' }}</span><strong class="kpi-v mono tnum">{{ fmtCompactUsd(summaryInfo.withdrawable) }}</strong></div>
        <div class="kpi-cell"><span class="kpi-l">{{ isZh ? '总持仓敞口' : 'Total Exposure' }}</span><strong class="kpi-v mono tnum">{{ fmtCompactUsd(totalExposure) }}</strong></div>
        <div class="kpi-cell"><span class="kpi-l">{{ isZh ? '未实现盈亏' : 'Unrealized PnL' }}</span><strong class="kpi-v mono tnum" :class="unrealizedPnl > 0 ? 'up' : unrealizedPnl < 0 ? 'down' : ''">{{ fmtSignedUsd(unrealizedPnl) }}</strong></div>
      </div>
      <div class="dock-tabs" role="tablist">
        <button type="button" role="tab" class="dock-tab" :class="{ on: activeTab === 'positions' }" @click="selectTab('positions')">{{ isZh ? '当前持仓' : 'Positions' }} <span class="tab-cnt mono tnum">({{ positionCount }})</span></button>
        <button type="button" role="tab" class="dock-tab" :class="{ on: activeTab === 'orders' }" @click="selectTab('orders')">{{ isZh ? '当前挂单' : 'Open Orders' }} <span class="tab-cnt mono tnum">({{ openOrders.length }})</span></button>
        <button type="button" role="tab" class="dock-tab" :class="{ on: activeTab === 'fills' }" @click="selectTab('fills')">{{ isZh ? '历史成交' : 'Recent Fills' }}</button>
      </div>
      <div class="dock-content">
        <AssetPositions v-if="activeTab === 'positions'" @viewTpLsOrders="selectTab('orders')" />
        <OpenOrders v-else-if="activeTab === 'orders'" />
        <UserFills v-else />
      </div>
      <footer class="dock-foot">
        <button type="button" class="foot-link" @click="goTo('/assets')">{{ isZh ? '前往资产页 →' : 'Full Portfolio →' }}</button>
        <button type="button" class="foot-link primary" @click="goTo('/trade')">{{ isZh ? '前往交易 →' : 'Trade Markets →' }}</button>
      </footer>
    </div>
  </el-drawer>
</template>

<style scoped lang="scss">
.dock-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; padding-right: 12px; }
.dock-title-wrap { display: flex; align-items: center; gap: 10px; }
.dock-title { font-size: 15px; font-weight: 700; color: var(--hc-ink); }
.dock-sub { font-size: 10.5px; padding: 2px 6px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius-sm); color: var(--hc-accent); }
.dock-refresh { height: 28px; padding: 0 10px; font-size: 11px; color: var(--hc-muted); background: transparent; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); cursor: pointer; &:hover:not(:disabled) { color: var(--hc-ink); border-color: var(--hc-accent); } &:disabled { opacity: 0.55; } }
.dock-body { display: flex; flex-direction: column; gap: 14px; height: 100%; font-family: var(--hc-font-ui); }
.dock-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-surface-2); @media (max-width: 640px) { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.kpi-cell { padding: 10px 12px; border-right: 1px solid var(--hc-line); display: flex; flex-direction: column; gap: 3px; &:last-child { border-right: none; } @media (max-width: 640px) { &:nth-child(2n) { border-right: none; } &:nth-child(n + 3) { border-top: 1px solid var(--hc-line); } } }
.kpi-l { font-size: 11px; color: var(--hc-faint); }
.kpi-v { font-size: 15px; font-weight: 700; &.up { color: var(--hc-up); } &.down { color: var(--hc-down); } }
.dock-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--hc-line); }
.dock-tab { position: relative; padding: 8px 12px 10px; background: transparent; border: 0; color: var(--hc-muted); font-size: 13px; font-weight: 500; cursor: pointer; &:hover { color: var(--hc-ink); } &.on { color: var(--hc-ink); font-weight: 600; &::after { content: ''; position: absolute; left: 8px; right: 8px; bottom: -1px; height: 2px; background: var(--hc-accent); } } }
.tab-cnt { font-size: 11.5px; color: var(--hc-faint); margin-left: 3px; }
.dock-content { flex: 1; min-height: 220px; overflow-y: auto; }
.dock-foot { display: flex; align-items: center; justify-content: flex-end; gap: 10px; padding-top: 12px; border-top: 1px solid var(--hc-line); }
.foot-link { height: 32px; padding: 0 12px; font-size: 12.5px; font-weight: 600; color: var(--hc-ink); background: transparent; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); cursor: pointer; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } &.primary { background: var(--hc-accent); border-color: var(--hc-accent); color: var(--hc-accent-ink); } }
</style>
