<template>
  <section class="ob-tape" :aria-label="isZh ? '订单簿与实时成交' : 'Order Book and Trades'">
    <header class="ob-tabs" role="tablist">
      <button type="button" role="tab" class="ob-tab" :class="{ active: activeTab === 'book' }" :aria-selected="activeTab === 'book'" @click="activeTab = 'book'">{{ isZh ? '订单簿' : 'Order Book' }}</button>
      <button type="button" role="tab" class="ob-tab" :class="{ active: activeTab === 'trades' }" :aria-selected="activeTab === 'trades'" @click="activeTab = 'trades'">{{ isZh ? '最新成交' : 'Trades' }}</button>
    </header>

    <div v-if="activeTab === 'book'" class="ob-body">
      <div class="ob-cols mono">
        <span>{{ isZh ? '价格' : 'Price' }}</span>
        <span class="r">{{ isZh ? '数量' : 'Size' }} ({{ coinSymbol }})</span>
        <span class="r">{{ isZh ? '累计' : 'Total' }}</span>
      </div>
      <div v-if="asks.length === 0 && bids.length === 0" class="ob-empty">
        <span class="ob-dot" :class="{ live: wsConnected }" /><span>{{ isZh ? '等待盘口推送…' : 'Syncing L2 book…' }}</span>
      </div>
      <template v-else>
        <div class="ob-asks">
          <button v-for="row in asks" :key="`a-${row.pxStr}`" type="button" class="ob-row mono tnum" :class="{ 'is-flash-down': row.flash }" @click="emit('select-price', row.px)">
            <span class="depth-bar depth-bar--ask" :style="{ width: `${row.depthPct}%` }" />
            <span class="px is-down">{{ fmtBookPx(row.px) }}</span>
            <span class="sz r">{{ fmtBookSz(row.sz) }}</span>
            <span class="tot r">{{ fmtBookSz(row.total) }}</span>
          </button>
        </div>
        <div class="ob-spread mono tnum" :class="{ 'is-flash-up': priceDirection === 'up', 'is-flash-down': priceDirection === 'down' }">
          <span class="spread-lbl">{{ isZh ? '价差' : 'Spread' }}</span>
          <span class="spread-val">{{ spreadUsd !== null ? fmtSpread(spreadUsd) : '—' }}</span>
          <span class="spread-pct">{{ spreadPct !== null ? `${spreadPct.toFixed(3)}%` : '' }}</span>
        </div>
        <div class="ob-bids">
          <button v-for="row in bids" :key="`b-${row.pxStr}`" type="button" class="ob-row mono tnum" :class="{ 'is-flash-up': row.flash }" @click="emit('select-price', row.px)">
            <span class="depth-bar depth-bar--bid" :style="{ width: `${row.depthPct}%` }" />
            <span class="px is-up">{{ fmtBookPx(row.px) }}</span>
            <span class="sz r">{{ fmtBookSz(row.sz) }}</span>
            <span class="tot r">{{ fmtBookSz(row.total) }}</span>
          </button>
        </div>
      </template>
    </div>

    <div v-else class="ob-body">
      <div class="ob-cols mono">
        <span>{{ isZh ? '价格' : 'Price' }}</span>
        <span class="r">{{ isZh ? '数量' : 'Size' }} ({{ coinSymbol }})</span>
        <span class="r">{{ isZh ? '时间' : 'Time' }}</span>
      </div>
      <div v-if="recentTrades.length === 0" class="ob-empty">
        <span class="ob-dot" :class="{ live: wsConnected }" /><span>{{ isZh ? '等待成交推送…' : 'Listening for trades…' }}</span>
      </div>
      <div v-else class="trades-list">
        <button v-for="tr in recentTrades" :key="tr.tid" type="button" class="ob-row mono tnum" :class="{ 'is-flash-up': tr.isNew && tr.side === 'buy', 'is-flash-down': tr.isNew && tr.side === 'sell' }" @click="emit('select-price', tr.px)">
          <span class="px" :class="tr.side === 'buy' ? 'is-up' : 'is-down'">{{ fmtBookPx(tr.px) }}</span>
          <span class="sz r">{{ fmtBookSz(tr.sz) }}</span>
          <span class="tm r">{{ fmtTradeTime(tr.time) }}</span>
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import useI18n from '@/hooks/useI18n'
import type { BookLevel, LiveTrade } from '@/hooks/useOrderBookWs'

defineProps<{
  coinSymbol: string; asks: BookLevel[]; bids: BookLevel[]
  spreadUsd: number | null; spreadPct: number | null
  priceDirection: 'up' | 'down' | 'flat'; recentTrades: LiveTrade[]; wsConnected: boolean
}>()
const emit = defineEmits<{ (e: 'select-price', px: number): void }>()
const { locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const activeTab = ref<'book' | 'trades'>('book')

function fmtBookPx(px: number): string {
  if (!Number.isFinite(px)) return '—'
  if (px >= 10_000) return px.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  if (px >= 100) return px.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (px >= 1) return px.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 4 })
  return px.toPrecision(5)
}
function fmtBookSz(sz: number): string {
  if (!Number.isFinite(sz)) return '—'
  if (sz >= 1000) return sz.toLocaleString('en-US', { maximumFractionDigits: 1 })
  return sz >= 1 ? sz.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) : sz.toFixed(4)
}
const fmtSpread = (sp: number) => !Number.isFinite(sp) ? '—' : sp >= 1 ? `$${sp.toFixed(2)}` : sp >= 0.01 ? `$${sp.toFixed(3)}` : `$${sp.toFixed(4)}`
function fmtTradeTime(ms: number): string {
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
</script>

<style scoped lang="scss">
.ob-tape { display: flex; flex-direction: column; height: 100%; min-width: 0; background: var(--hc-bg); font-family: var(--hc-font-ui); }
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.ob-tabs { display: grid; grid-template-columns: 1fr 1fr; height: 36px; border-bottom: 1px solid var(--hc-line); flex-shrink: 0; }
.ob-tab { position: relative; border: 0; background: transparent; color: var(--hc-muted); font-size: 12px; font-weight: 600; cursor: pointer; &:hover, &.active { color: var(--hc-ink); } &.active::after { content: ''; position: absolute; left: 12px; right: 12px; bottom: 0; height: 2px; background: var(--hc-accent); } }
.ob-body { display: flex; flex-direction: column; flex: 1; min-height: 0; padding: 6px 0; }
.ob-cols { display: grid; grid-template-columns: 1.05fr 1fr 1fr; padding: 2px 10px 6px; font-size: 10.5px; color: var(--hc-faint); border-bottom: 1px solid var(--hc-line); }
.r { text-align: right; }
.ob-asks, .ob-bids { display: flex; flex-direction: column; }
.ob-row { position: relative; display: grid; grid-template-columns: 1.05fr 1fr 1fr; align-items: center; width: 100%; height: 22px; padding: 0 10px; border: 0; background: transparent; color: var(--hc-ink); font-size: 11.5px; text-align: left; cursor: pointer; overflow: hidden; &:hover { background: var(--hc-hover); } > span { position: relative; z-index: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } }
.depth-bar { position: absolute !important; top: 1px; bottom: 1px; right: 0; z-index: 0 !important; pointer-events: none; transition: width 160ms ease-out; &--ask { background: rgba(246, 70, 93, 0.14); } &--bid { background: rgba(0, 212, 170, 0.14); } }
.is-up { color: #00d4aa; } .is-down { color: #f6465d; }
:global(.app-container.rice-light) .is-up, :global(html[data-theme='light']) .is-up { color: #059669; }
:global(.app-container.rice-light) .is-down, :global(html[data-theme='light']) .is-down { color: #dc2626; }
.tm { color: var(--hc-muted); }
.ob-spread { display: flex; align-items: center; justify-content: space-between; gap: 6px; height: 26px; margin: 3px 0; padding: 0 10px; background: var(--hc-surface-2); border-top: 1px solid var(--hc-line); border-bottom: 1px solid var(--hc-line); font-size: 11px; }
.spread-lbl { color: var(--hc-faint); } .spread-val { font-weight: 600; } .spread-pct { color: var(--hc-muted); }
.trades-list { display: flex; flex-direction: column; overflow-y: auto; max-height: 520px; }
.ob-empty { display: flex; align-items: center; justify-content: center; gap: 8px; flex: 1; min-height: 220px; color: var(--hc-faint); font-size: 12px; }
.ob-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-warn); &.live { background: #00d4aa; } }
@keyframes ob-flash-up { 0% { background-color: rgba(0, 212, 170, 0.24); } 100% { background-color: transparent; } }
@keyframes ob-flash-down { 0% { background-color: rgba(246, 70, 93, 0.24); } 100% { background-color: transparent; } }
.is-flash-up { animation: ob-flash-up 380ms ease-out; } .is-flash-down { animation: ob-flash-down 380ms ease-out; }
</style>
