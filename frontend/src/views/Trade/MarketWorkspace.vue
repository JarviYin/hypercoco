<template>
  <main class="hl-workspace">
    <div v-if="!market && marketIsLoading" class="workspace__loading" aria-live="polite"><el-skeleton :rows="7" animated /></div>

    <section v-else-if="!market" class="workspace__missing" aria-live="polite">
      <p class="workspace__eyebrow">{{ t('chartMarketUnavailable') }}</p>
      <h1>{{ t('chartMarketNotFound') }}</h1>
      <p>{{ t('chartMarketNotFoundHint') }}</p>
      <el-button type="primary" @click="backToMarkets">{{ t('chartBrowseMarkets') }}</el-button>
    </section>

    <template v-else>
      <header class="hl-topbar">
        <div class="hl-topbar__left">
          <button class="hl-back-btn" type="button" :title="t('chartBackToMarkets')" @click="backToMarkets">←</button>
          <div class="coin-switcher-wrap">
            <button type="button" class="coin-switcher" @click="switcherOpen = !switcherOpen">
              <span class="coin-switcher__sym mono">{{ displayCoin(market.universe.name) }}-USD</span>
              <span class="coin-switcher__lev mono tnum">{{ market.universe.maxLeverage }}x</span>
              <span class="coin-switcher__caret">▾</span>
            </button>
            <div v-if="switcherOpen" class="coin-dropdown">
              <div class="coin-dropdown__head">
                <input v-model="switcherSearch" type="text" class="coin-dropdown__input mono" :placeholder="isZh ? '搜索美股 / 加密…' : 'Search Stocks / Crypto…'" />
                <div class="coin-dropdown__tabs">
                  <button type="button" :class="{ active: switcherTab === 'stocks' }" @click="switcherTab = 'stocks'">{{ t('marketStocks') }}</button>
                  <button type="button" :class="{ active: switcherTab === 'crypto' }" @click="switcherTab = 'crypto'">{{ t('marketCrypto') }}</button>
                </div>
              </div>
              <div class="coin-dropdown__list">
                <button v-for="item in switcherList" :key="item.universe.name" type="button" class="coin-dropdown__row mono tnum" @click="selectMarket(item)">
                  <span class="cd-sym">{{ displayCoin(item.universe.name) }}-USD</span>
                  <span class="cd-lev">{{ item.universe.maxLeverage }}x</span>
                  <span class="cd-px">${{ item.assetCtx.midPx }}</span>
                  <span class="cd-chg" :class="Number(item.change24hPercent) >= 0 ? 'is-up' : 'is-down'">{{ formatChange(Number(item.change24hPercent)) }}</span>
                </button>
              </div>
            </div>
          </div>
          <span class="hl-venue-tag mono">{{ venue === 'xyz' ? (isZh ? '美股·商品' : 'STOCKS · XYZ') : 'PERP' }}</span>
        </div>

        <div class="hl-metrics-strip">
          <div class="hl-metric">
            <span class="hm-lbl">{{ t('chartMarkPrice') }}</span>
            <TickNumber class="hm-val hm-val--lg" :class="priceDirection === 'up' ? 'is-up' : priceDirection === 'down' ? 'is-down' : ''" :value="liveMarkPx" :formatted="formatPrice(liveMarkPx)" />
          </div>
          <div class="hl-metric"><span class="hm-lbl">{{ t('chartOraclePrice') }}</span><span class="hm-val mono tnum">{{ formatPrice(market.assetCtx.oraclePx) }}</span></div>
          <div class="hl-metric"><span class="hm-lbl">{{ isZh ? '24h 涨跌' : '24h Change' }}</span><span class="hm-val mono tnum" :class="changeClass">{{ formatChangeUsd(market) }} / {{ formatChange(Number(market.change24hPercent)) }}</span></div>
          <div class="hl-metric"><span class="hm-lbl">{{ t('24hVolume') }}</span><span class="hm-val mono tnum">${{ formatVolume(Number(market.assetCtx.dayNtlVlm)) }}</span></div>
          <div class="hl-metric"><span class="hm-lbl">{{ t('openInterest') }}</span><span class="hm-val mono tnum">${{ formatOpenInterest(market) }}</span></div>
          <div class="hl-metric">
            <span class="hm-lbl">{{ t('chartFunding') }} / {{ isZh ? '倒计时' : 'Countdown' }}</span>
            <span class="hm-val mono tnum"><span :class="fundingClass">{{ formatFunding(market.assetCtx.funding) }}</span><span class="hm-countdown"> {{ fundingCountdown }}</span></span>
          </div>
        </div>
      </header>

      <nav class="mobile-workspace-tabs" role="tablist" :aria-label="t('chartMobileNavigation')">
        <button role="tab" type="button" :class="{ 'is-active': mobilePane === 'chart' }" @click="mobilePane = 'chart'">{{ isZh ? 'K线图表' : 'Chart' }}</button>
        <button role="tab" type="button" :class="{ 'is-active': mobilePane === 'book' }" @click="mobilePane = 'book'">{{ isZh ? '订单簿' : 'Order Book' }}</button>
        <button role="tab" type="button" :class="{ 'is-active': mobilePane === 'trade' }" @click="mobilePane = 'trade'">{{ t('chartTabOrder') }}</button>
        <button role="tab" type="button" :class="{ 'is-active': mobilePane === 'account' }" @click="mobilePane = 'account'">{{ isZh ? '仓位' : 'Positions' }}</button>
      </nav>

      <section class="hl-terminal-grid" :class="{ 'is-mobile-hidden': mobilePane === 'account' }">
        <div class="hl-left-col" :class="{ 'is-mobile-hidden': mobilePane !== 'chart' }">
          <div class="chart-pane">
            <header class="chart-toolbar">
              <div class="chart-intervals" :aria-label="t('chartTimeframe')">
                <button v-for="option in CANDLE_INTERVALS" :key="option" type="button" class="mono tnum" :class="{ 'is-active': interval === option }" :aria-pressed="interval === option" @click="setInterval(option)">{{ option }}</button>
              </div>
              <div class="chart-status" :class="`is-${connectionState}`" aria-live="polite">
                <span class="chart-status-dot" aria-hidden="true" />
                <span>{{ statusLabel }}</span>
                <span v-if="wsConnected" class="mono tnum hl-ws-pill">WS</span>
                <span v-if="lastUpdatedLabel" class="chart-updated mono tnum">· {{ lastUpdatedLabel }}</span>
              </div>
            </header>
            <div v-if="error" class="chart-error" role="alert">
              <div><strong>{{ t('chartLoadFailed') }}</strong><p>{{ readableError }}</p></div>
              <button type="button" @click="reload">{{ t('commonRetry') }}</button>
            </div>
            <MarketChart v-else :coin="displayCoin(market.universe.name)" :interval="interval" :candles="candles" :loading="isChartLoading" />
          </div>
        </div>

        <div class="hl-mid-col" :class="{ 'is-mobile-hidden': mobilePane !== 'book' }">
          <OrderBookTape :coinSymbol="displayCoin(market.universe.name)" :asks="asks" :bids="bids" :spreadUsd="spreadUsd" :spreadPct="spreadPct" :priceDirection="priceDirection" :recentTrades="recentTrades" :wsConnected="wsConnected" @select-price="selectedBookPrice = $event" />
        </div>

        <aside class="hl-right-col" :class="{ 'is-mobile-hidden': mobilePane !== 'trade' }">
          <PlaceOrder :coin="market" :embedded="true" :externalPrice="selectedBookPrice" />
        </aside>
      </section>

      <section class="account-pane hl-account-section" :class="{ 'is-mobile-hidden': mobilePane !== 'account' }" :aria-label="t('positions')">
        <header class="acct-tabs" role="tablist">
          <button type="button" role="tab" class="acct-tab" :class="{ active: accountTab === 'positions' }" @click="accountTab = 'positions'">{{ t('positions') }} <span class="mono tnum">({{ assetPositions.length }})</span></button>
          <button type="button" role="tab" class="acct-tab" :class="{ active: accountTab === 'orders' }" @click="accountTab = 'orders'">{{ t('openOrders') }} <span class="mono tnum">({{ openOrders.length }})</span></button>
          <button type="button" role="tab" class="acct-tab" :class="{ active: accountTab === 'history' }" @click="accountTab = 'history'">{{ t('tradesHistory') }}</button>
          <button type="button" role="tab" class="acct-tab" :class="{ active: accountTab === 'balances' }" @click="accountTab = 'balances'">{{ isZh ? '资产余额' : 'Balances' }}</button>
        </header>
        <div class="acct-body">
          <AssetPositions v-if="accountTab === 'positions'" @viewTpLsOrders="accountTab = 'orders'" />
          <OpenOrders v-else-if="accountTab === 'orders'" />
          <UserFills v-else-if="accountTab === 'history'" />
          <div v-else class="balances-grid mono tnum">
            <div class="bal-cell"><span>{{ t('accountValue') }}</span><b>${{ summaryInfo.accountValue.toFixed(2) }}</b></div>
            <div class="bal-cell"><span>{{ t('availableMargin') }}</span><b>${{ summaryInfo.availableMargin.toFixed(2) }}</b></div>
            <div class="bal-cell"><span>{{ t('withdrawable') }}</span><b>${{ summaryInfo.withdrawable.toFixed(2) }}</b></div>
            <div class="bal-cell"><span>{{ t('pfSpotTokens') }} (USDC)</span><b>${{ spotUsdcBalance.toFixed(2) }}</b></div>
            <div v-if="stockAccountValue > 0" class="bal-cell"><span>{{ t('stockAccount') }}</span><b>${{ stockAccountValue.toFixed(2) }}</b></div>
            <div v-if="vaultTotalEquity > 0" class="bal-cell"><span>{{ t('vaultAccount') }}</span><b>${{ vaultTotalEquity.toFixed(2) }}</b></div>
          </div>
        </div>
      </section>
    </template>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import MarketChart from '@/components/chart/MarketChart.vue'
import OrderBookTape from '@/components/Terminal/OrderBookTape.vue'
import TickNumber from '@/components/Terminal/TickNumber.vue'
import AssetPositions from '@/components/Foot/AssetPositions.vue'
import OpenOrders from '@/components/Foot/OpenOrders.vue'
import UserFills from '@/components/Foot/UserFills.vue'
import PlaceOrder from '@/views/Home/PlaceOrder.vue'
import { displayCoin, STOCK_DEX, useAccount, useCandles, useOrder, usePerpList } from '@/hooks'
import { useOrderBookWs } from '@/hooks/useOrderBookWs'
import useI18n from '@/hooks/useI18n'
import type { PerpItem } from '@/types'
import { formatChange, formatVolume } from '@/utils/format'
import { CANDLE_INTERVALS, isCandleInterval, type CandleInterval } from '@/utils/candles'

const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))

const { perpList, stockList, allPerpList, allStockList, isLoading, isInitialized } = usePerpList()
const { assetPositions, summaryInfo, spotUsdcBalance, stockAccountValue, vaultTotalEquity } = useAccount()
const { openOrders } = useOrder()

const venue = computed<'core' | 'xyz'>(() => (route.params.venue === STOCK_DEX ? 'xyz' : 'core'))
const routeSymbol = computed(() => String(route.params.symbol ?? '').trim().toUpperCase())
const canonicalCoin = computed(() => (venue.value === 'xyz' ? `${STOCK_DEX}:${routeSymbol.value}` : routeSymbol.value))
const interval = ref<CandleInterval>(isCandleInterval(route.query.interval) ? route.query.interval : '1h')

const market = computed<PerpItem | null>(() => {
  const list = venue.value === 'xyz' ? allStockList.value : allPerpList.value
  return list.find((item) => item.universe.name.toUpperCase() === canonicalCoin.value.toUpperCase()) ?? null
})
const marketIsLoading = computed(() => !isInitialized.value || isLoading.value)

const switcherOpen = ref(false)
const switcherSearch = ref('')
const switcherTab = ref<'stocks' | 'crypto'>(venue.value === 'xyz' ? 'stocks' : 'crypto')
watch(venue, (v) => { switcherTab.value = v === 'xyz' ? 'stocks' : 'crypto' })

const switcherList = computed(() => {
  const list = switcherTab.value === 'stocks' ? stockList.value : perpList.value
  const q = switcherSearch.value.trim().toLowerCase()
  return (q ? list.filter((i) => displayCoin(i.universe.name).toLowerCase().includes(q)) : list).slice(0, 40)
})

function selectMarket(item: PerpItem): void {
  switcherOpen.value = false; switcherSearch.value = ''
  void router.push({ name: 'MarketWorkspace', params: { venue: item.universe.name.startsWith('xyz:') ? 'xyz' : 'core', symbol: displayCoin(item.universe.name) } })
}

const { asks, bids, midPx: wsMidPx, spreadUsd, spreadPct, priceDirection, recentTrades, wsConnected } = useOrderBookWs(canonicalCoin)
const liveMarkPx = computed(() => wsMidPx.value ?? market.value?.assetCtx.midPx ?? null)
const selectedBookPrice = ref<number | null>(null)
const mobilePane = ref<'chart' | 'book' | 'trade' | 'account'>('chart')
const accountTab = ref<'positions' | 'orders' | 'history' | 'balances'>('positions')
const { candles, isLoading: isChartLoading, error, connectionState, lastUpdatedAt, reload } = useCandles(canonicalCoin, interval)

const fundingCountdown = ref('00:00:00')
let countdownTimer: number | null = null
function updateCountdown(): void {
  const now = new Date()
  const secsLeft = (59 - now.getMinutes()) * 60 + (60 - now.getSeconds())
  fundingCountdown.value = `00:${String(Math.floor(secsLeft / 60) % 60).padStart(2, '0')}:${String(secsLeft % 60).padStart(2, '0')}`
}
onMounted(() => { updateCountdown(); countdownTimer = window.setInterval(updateCountdown, 1000) })
onBeforeUnmount(() => { if (countdownTimer) window.clearInterval(countdownTimer) })

const changeClass = computed(() => { const v = Number(market.value?.change24hPercent ?? 0); return v > 0 ? 'is-up' : v < 0 ? 'is-down' : 'is-neutral' })
const fundingClass = computed(() => { const v = Number(market.value?.assetCtx.funding ?? 0); return v > 0 ? 'is-down' : v < 0 ? 'is-up' : '' })
const statusLabel = computed(() => connectionState.value === 'live' ? t('chartLive') : connectionState.value === 'degraded' ? t('chartDelayed') : connectionState.value === 'error' ? t('chartOffline') : t('chartConnecting'))
const lastUpdatedLabel = computed(() => lastUpdatedAt.value ? new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(lastUpdatedAt.value) : '')
const readableError = computed(() => error.value === 'NO_CANDLE_DATA' ? t('chartNoTrades') : t('chartLoadFailedHint'))

watch(() => route.query.interval, (v) => { if (isCandleInterval(v) && v !== interval.value) interval.value = v })
const setInterval = (v: CandleInterval) => { interval.value = v; void router.replace({ query: { ...route.query, interval: v } }) }
const backToMarkets = () => void router.push({ name: 'Trade', query: { market: venue.value === 'xyz' ? 'stocks' : 'crypto' } })

function formatPrice(value: string | number | null | undefined): string {
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return `$${n.toLocaleString(locale.value, { maximumFractionDigits: n >= 1000 ? 2 : n >= 1 ? 4 : 6 })}`
}
function formatChangeUsd(item: PerpItem): string {
  const px = Number(item.assetCtx.midPx), pctVal = Number(item.change24hPercent)
  if (!Number.isFinite(px) || !Number.isFinite(pctVal) || pctVal <= -100) return '—'
  const diff = px - px / (1 + pctVal / 100), abs = Math.abs(diff)
  return `${diff >= 0 ? '+' : '-'}$${abs.toFixed(abs >= 100 ? 2 : abs >= 1 ? 3 : 4)}`
}
function formatFunding(value: string | number | null | undefined): string {
  const n = Number(value)
  return Number.isFinite(n) ? `${n > 0 ? '+' : ''}${(n * 100).toFixed(4)}%` : '—'
}
const formatOpenInterest = (item: PerpItem) => formatVolume(Number(item.assetCtx.openInterest) * Number(item.assetCtx.midPx))
</script>

<style scoped lang="scss">
.hl-workspace { width: 100%; padding: 0 0 24px; color: var(--hc-ink); font-family: var(--hc-font-ui); }
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.is-up { color: #00d4aa; } .is-down { color: #f6465d; } .is-neutral { color: var(--hc-muted); }
:global(.app-container.rice-light) .is-up, :global(html[data-theme='light']) .is-up { color: #059669; }
:global(.app-container.rice-light) .is-down, :global(html[data-theme='light']) .is-down { color: #dc2626; }
.workspace__loading { padding: 28px 0; }
.workspace__missing { max-width: 560px; margin: 48px auto 0; padding: 24px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); h1 { margin: 6px 0 8px; font-size: 20px; } p:not(.workspace__eyebrow) { margin-bottom: 18px; color: var(--hc-muted); font-size: 13px; } }
.workspace__eyebrow { color: var(--hc-faint); font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }

.hl-topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 50px; padding: 6px 0; border-bottom: 1px solid var(--hc-line); flex-wrap: wrap; }
.hl-topbar__left { display: flex; align-items: center; gap: 10px; position: relative; }
.hl-back-btn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-muted); cursor: pointer; &:hover { color: var(--hc-accent); border-color: var(--hc-line-strong); } }
.coin-switcher-wrap { position: relative; }
.coin-switcher { display: inline-flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); color: var(--hc-ink); cursor: pointer; &:hover { border-color: var(--hc-accent); } }
.coin-switcher__sym { font-size: 15px; font-weight: 700; }
.coin-switcher__lev { padding: 1px 5px; border: 1px solid var(--hc-line); border-radius: 2px; background: var(--hc-bg); color: var(--hc-accent); font-size: 11px; font-weight: 600; }
.coin-switcher__caret { font-size: 11px; color: var(--hc-muted); }
.coin-dropdown { position: absolute; top: 38px; left: 0; z-index: 60; width: 340px; max-width: 90vw; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-bg); box-shadow: var(--hc-shadow-overlay, 0 12px 32px rgba(0, 0, 0, 0.45)); }
.coin-dropdown__head { padding: 8px; border-bottom: 1px solid var(--hc-line); display: flex; flex-direction: column; gap: 6px; }
.coin-dropdown__input { width: 100%; height: 28px; padding: 0 8px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); color: var(--hc-ink); font-size: 12px; outline: none; &:focus { border-color: var(--hc-accent); } }
.coin-dropdown__tabs { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; button { height: 24px; border: 1px solid var(--hc-line); border-radius: 2px; background: transparent; color: var(--hc-muted); font-size: 11.5px; font-weight: 600; cursor: pointer; &.active { background: var(--hc-accent-soft); border-color: var(--hc-accent); color: var(--hc-accent); } } }
.coin-dropdown__list { max-height: 280px; overflow-y: auto; }
.coin-dropdown__row { display: grid; grid-template-columns: 1.2fr 0.5fr 1fr 0.8fr; align-items: center; width: 100%; height: 30px; padding: 0 10px; border: 0; background: transparent; color: var(--hc-ink); font-size: 11.5px; text-align: left; cursor: pointer; &:hover { background: var(--hc-hover); } .cd-sym { font-weight: 600; } .cd-lev { color: var(--hc-faint); } .cd-px, .cd-chg { text-align: right; } }
.hl-venue-tag { padding: 2px 6px; border: 1px solid var(--hc-line); border-radius: 2px; color: var(--hc-faint); font-size: 10.5px; }
.hl-metrics-strip { display: flex; align-items: center; gap: 20px; flex-wrap: wrap; }
.hl-metric { display: flex; flex-direction: column; gap: 2px; }
.hm-lbl { font-size: 10.5px; color: var(--hc-faint); }
.hm-val { font-size: 12.5px; font-weight: 600; white-space: nowrap; &--lg { font-size: 15px; font-weight: 700; } }
.hm-countdown { color: var(--hc-muted); font-weight: 500; }

.hl-terminal-grid { display: grid; grid-template-columns: minmax(0, 63fr) minmax(240px, 17fr) minmax(275px, 20fr); border: 1px solid var(--hc-line); border-top: 0; background: var(--hc-bg); }
.hl-left-col { display: flex; flex-direction: column; min-width: 0; border-right: 1px solid var(--hc-line); }
.chart-pane { display: flex; flex-direction: column; flex: 1; min-height: 540px; :deep(.market-chart) { flex: 1; min-height: 540px; height: auto; } }
.chart-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 36px; padding: 4px 10px; border-bottom: 1px solid var(--hc-line); }
.chart-intervals { display: flex; gap: 3px; overflow-x: auto; scrollbar-width: none; button { min-width: 32px; height: 24px; padding: 0 7px; border: 1px solid transparent; border-radius: 2px; color: var(--hc-muted); background: transparent; font-size: 11.5px; font-weight: 600; cursor: pointer; &:hover { color: var(--hc-ink); background: var(--hc-hover); } &.is-active { color: var(--hc-accent); background: var(--hc-accent-soft); border-color: var(--hc-accent); } } }
.chart-status { display: flex; align-items: center; gap: 6px; flex-shrink: 0; color: var(--hc-muted); font-size: 11px; &.is-live .chart-status-dot { background: #00d4aa; } &.is-degraded .chart-status-dot { background: var(--hc-warn); } &.is-error .chart-status-dot { background: #f6465d; } }
.chart-status-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-faint); }
.hl-ws-pill { padding: 1px 4px; border: 1px solid var(--hc-line); border-radius: 2px; color: #00d4aa; font-size: 10px; }
.chart-updated { color: var(--hc-faint); }
.chart-error { min-height: 440px; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 14px; padding: 28px; text-align: center; p { margin-top: 6px; color: var(--hc-muted); font-size: 13px; } button { height: 32px; padding: 0 14px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-ink); cursor: pointer; } }

.account-pane { display: flex; flex-direction: column; min-height: 260px; }
.hl-account-section { margin-top: 16px; width: 100%; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 4px); background: var(--hc-bg); overflow: hidden; }
.acct-tabs { display: flex; align-items: center; gap: 6px; height: 40px; padding: 0 14px; background: var(--hc-surface-2); border-bottom: 1px solid var(--hc-line); overflow-x: auto; }
.acct-tab { position: relative; height: 40px; padding: 0 12px; border: 0; background: transparent; color: var(--hc-muted); font-size: 12.5px; font-weight: 600; white-space: nowrap; cursor: pointer; &:hover { color: var(--hc-ink); } &.active { color: var(--hc-ink); &::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--hc-accent); } } }
.acct-body { padding: 10px 14px 16px; }
.balances-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; padding: 6px 0; }
.bal-cell { display: flex; flex-direction: column; gap: 4px; padding: 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); span { font-size: 11px; color: var(--hc-faint); } b { font-size: 13.5px; } }
.hl-mid-col { min-width: 0; border-right: 1px solid var(--hc-line); }
.hl-right-col { min-width: 0; position: sticky; top: 48px; align-self: start; }
.mobile-workspace-tabs { display: none; }

@media (max-width: 1120px) { .hl-terminal-grid { grid-template-columns: minmax(0, 1fr) 260px 280px; } }
@media (max-width: 960px) { .hl-terminal-grid { grid-template-columns: minmax(0, 1fr) 290px; } .hl-mid-col { grid-column: 1 / -1; border-right: 0; border-top: 1px solid var(--hc-line); } }
@media (max-width: 768px) {
  .mobile-workspace-tabs { display: grid; grid-template-columns: repeat(4, 1fr); border-bottom: 1px solid var(--hc-line); background: var(--hc-bg); button { position: relative; height: 36px; border: 0; color: var(--hc-muted); background: transparent; font-size: 12px; font-weight: 600; cursor: pointer; &.is-active { color: var(--hc-ink); &::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--hc-accent); } } } }
  .hl-terminal-grid { grid-template-columns: minmax(0, 1fr); border-left: 0; border-right: 0; }
  .hl-left-col, .hl-mid-col { border-right: 0; }
  .hl-right-col { position: static; }
  .chart-pane { min-height: 340px; :deep(.market-chart) { min-height: 340px; height: 44vh; max-height: 430px; } }
  .hl-account-section { margin-top: 0; border-left: 0; border-right: 0; border-radius: 0; }
  .is-mobile-hidden { display: none !important; }
  .hl-metrics-strip { gap: 12px; }
}
</style>
