<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import useLeaderboard, { type KolLiveEntry } from '@/hooks/useLeaderboard'
import { displayCoin } from '@/hooks/usePerpList'
import { useFavorites } from '@/composables/useFavorites'
import { useTraderNotes } from '@/composables/useTraderNotes'
import { formatCompactUsd, formatSignedPct, scoreWallet, type ScoredTrader } from '@/utils/smartMoneyAgent'

const props = defineProps<{ traders: ScoredTrader[]; isZh: boolean }>()
const emit = defineEmits<{ (e: 'open', trader: ScoredTrader, mode: 'copy' | 'positions'): void; (e: 'note', address: string, defaultLabel: string): void }>()

const router = useRouter()
const { kols, kolUpdatedAt, kolLoading, kolError, fetchKolPositions } = useLeaderboard()
const { isFavorite, toggleFavorite } = useFavorites()
const { getTraderNote, getTraderAlias } = useTraderNotes()
const filterMode = ref<'live' | 'all'>('live')

onMounted(() => { if (kols.value.length === 0) void fetchKolPositions() })

const liveCount = computed(() => kols.value.filter((k) => k.openPositionsCount > 0).length)
const visibleKols = computed(() => {
  if (filterMode.value === 'live') {
    const withPos = kols.value.filter((k) => k.openPositionsCount > 0)
    return withPos.length > 0 ? withPos : kols.value
  }
  return kols.value
})

function styleLabel(style: string): string {
  const map: Record<string, [string, string]> = {
    STEADY_COMPOUNDER: ['稳健复利', 'Steady Compounder'], STEADY_ALPHA: ['稳健 Alpha', 'Steady Alpha'],
    MACRO_SWING: ['宏观波段', 'Macro Swing'], CONCENTRATED_SWING: ['集中持仓', 'Concentrated'],
    DIRECTIONAL_ALPHA: ['趋势方向', 'Directional'], HIGH_LEV_DEGEN: ['高杠杆博弈', 'High-Lev Degen'],
    HIGH_RISK_SWING: ['高风险激进', 'High-Risk Swing'], WHALE_SWING: ['巨鲸波段', 'Whale Swing'], DORMANT_WHALE: ['历史大户', 'Legacy Whale'],
  }
  const hit = map[style]
  return hit ? (props.isZh ? hit[0] : hit[1]) : style.replace(/_/g, ' ')
}

const riskLabel = (tier: 'low' | 'medium' | 'high') =>
  tier === 'high' ? (props.isZh ? '高风险 · 高杠杆' : 'High Risk · Degen') : tier === 'medium' ? (props.isZh ? '进取波动' : 'Active Swing') : (props.isZh ? '稳健低风险' : 'Steady Low-Risk')

function formatPx(v: number): string {
  if (!Number.isFinite(v)) return '—'
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
  return v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`
}

function formatHoldDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return ''
  const mins = Math.floor(ms / 60_000)
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60)
  return h < 24 ? (mins % 60 > 0 ? `${h}h ${mins % 60}m` : `${h}h`) : `${Math.floor(h / 24)}d ${h % 24}h`
}

function openTradeCoin(coin: string) {
  const venue = coin.includes(':') ? 'xyz' : 'core'
  router.push(`/trade/${venue}/${encodeURIComponent(displayCoin(coin))}`)
}

function resolveTrader(k: KolLiveEntry): ScoredTrader {
  return props.traders.find((t) => t.address.toLowerCase() === k.address.toLowerCase()) ?? scoreWallet({
    address: k.address, source: 'kol_live', cohort: null, htRank: null, walletAgeAt: null,
    perpEquity: String(k.equityUsd ?? 0), openValue: String(k.totalExposureUsd ?? 0), bias: null,
    pnlDay: null, pnlWeek: k.pnl7d != null ? String(k.pnl7d) : null, pnlMonth: k.pnl30d != null ? String(k.pnl30d) : null,
    pnlAllTime: null, pnlPercentAllTime: null, volumeAllTime: null,
    lastSyncedAt: kolUpdatedAt.value ?? new Date().toISOString(),
    kolName: k.displayName, kolHandle: k.handle, kol: { riskTier: k.riskTier, style: k.style },
  })
}
</script>

<template>
  <section class="kol-board">
    <div class="kol-bar">
      <div class="kol-bar-left">
        <div class="kol-pills" role="tablist">
          <button type="button" class="pill-btn" :class="{ active: filterMode === 'live' }" @click="filterMode = 'live'">{{ isZh ? '当前持仓中' : 'Live Positions' }} <span class="mono tnum">{{ liveCount }}</span></button>
          <button type="button" class="pill-btn" :class="{ active: filterMode === 'all' }" @click="filterMode = 'all'">{{ isZh ? '全部认证 KOL' : 'All KOLs' }} <span class="mono tnum">{{ kols.length }}</span></button>
        </div>
        <span class="kol-note">{{ isZh ? '链上实时同步 Hyperliquid 知名交易员持仓，高杠杆博弈地址已自动标注风险' : 'Live Hyperliquid positions from verified KOLs. High-leverage degens are risk-badged.' }}</span>
      </div>
      <button type="button" class="wire-btn" :disabled="kolLoading" @click="fetchKolPositions">{{ kolLoading ? (isZh ? '同步中…' : 'Syncing…') : (isZh ? '刷新实盘' : 'Refresh Live') }}</button>
    </div>

    <div v-if="kolError" class="term-alert"><span>{{ kolError }}</span><button type="button" class="wire-btn" @click="fetchKolPositions">{{ isZh ? '重试' : 'Retry' }}</button></div>
    <div v-else-if="kolLoading && kols.length === 0" class="kol-grid"><div v-for="n in 6" :key="n" class="kol-skel" /></div>
    <div v-else-if="visibleKols.length === 0" class="term-alert"><span>{{ isZh ? '暂无符合条件的 KOL 实盘数据' : 'No KOL positions available right now' }}</span></div>

    <div v-else class="kol-grid">
      <article v-for="k in visibleKols" :key="k.address" class="kol-card" :class="{ 'is-high-risk': k.riskTier === 'high' }" @click="emit('open', resolveTrader(k), 'positions')">
        <header class="kc-head">
          <div class="kc-id">
            <span class="kc-avatar mono">{{ k.displayName.slice(0, 2).toUpperCase() }}</span>
            <div class="kc-names">
              <div class="kc-name-row">
                <span class="kc-name" :title="getTraderNote(k.address)?.note || undefined">{{ getTraderAlias(k.address) || k.displayName }}</span>
                <span v-if="getTraderAlias(k.address)" class="note-tag mono">{{ isZh ? '备注' : 'NOTE' }}</span>
                <a v-if="k.twitterUrl" :href="k.twitterUrl" target="_blank" rel="noopener noreferrer" class="kc-handle mono" @click.stop>𝕏 {{ k.handle || 'X ↗' }}</a>
                <span v-else-if="k.handle" class="kc-handle mono">{{ k.handle }}</span>
              </div>
              <div class="kc-tags">
                <span class="style-tag">{{ styleLabel(k.style) }}</span>
                <span class="risk-tag" :class="`risk-${k.riskTier}`">{{ riskLabel(k.riskTier) }}</span>
              </div>
            </div>
          </div>
          <div class="kc-head-actions">
            <button type="button" class="note-edit-btn" :title="isZh ? '编辑备注' : 'Edit note'" @click.stop="emit('note', k.address, k.displayName)">✎</button>
            <button type="button" class="star-btn" :class="{ active: isFavorite(k.address) }" @click.stop="toggleFavorite(k.address, k.displayName)">{{ isFavorite(k.address) ? '★' : '☆' }}</button>
          </div>
        </header>
        <p v-if="getTraderNote(k.address)?.note" class="kc-note-preview">{{ getTraderNote(k.address)!.note }}</p>

        <div class="kc-stats mono tnum">
          <div><span>{{ isZh ? '账户净值' : 'Equity' }}</span><b>{{ formatCompactUsd(k.equityUsd) }}</b></div>
          <div><span>{{ isZh ? '30D 盈亏' : '30D PnL' }}</span><b :class="(k.pnl30d ?? 0) >= 0 ? 'is-up' : 'is-down'">{{ k.pnl30d != null ? formatCompactUsd(k.pnl30d, true) : '—' }}</b></div>
          <div><span>{{ isZh ? '30D 收益率' : '30D ROI' }}</span><b :class="(k.roi30d ?? 0) >= 0 ? 'is-up' : 'is-down'">{{ formatSignedPct(k.roi30d) }}</b></div>
          <div><span>{{ isZh ? '当前浮盈' : 'Live uPnL' }}</span><b :class="k.totalUnrealizedPnlUsd >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(k.totalUnrealizedPnlUsd, true) }}</b></div>
        </div>

        <div class="kc-pos-box">
          <div class="kc-pos-head">
            <span>{{ isZh ? '实时持仓' : 'Live Positions' }} ({{ k.openPositionsCount }})</span>
            <span v-if="k.totalExposureUsd > 0" class="mono tnum is-muted">{{ isZh ? '总敞口' : 'Exposure' }} {{ formatCompactUsd(k.totalExposureUsd) }}</span>
          </div>
          <div v-if="k.positions.length === 0" class="kc-flat">{{ isZh ? '当前空仓观望中' : 'Currently flat (no open positions)' }}</div>
          <div v-else class="kc-pos-list">
            <div v-for="p in k.positions.slice(0, 4)" :key="`${p.coin}-${p.side}`" class="kc-pos-item">
              <div class="kc-pos-row mono tnum">
                <button type="button" class="pos-coin" @click.stop="openTradeCoin(p.coin)">{{ p.coin.replace(/^xyz:/i, '') }}</button>
                <span class="pos-side" :class="p.side === 'long' ? 'is-up' : 'is-down'">{{ p.side.toUpperCase() }} {{ p.leverage }}x{{ p.marginMode === 'isolated' ? ' Iso' : '' }}</span>
                <span class="pos-px is-muted">{{ formatPx(p.entryPx) }} → {{ formatPx(p.markPx) }}</span>
                <span class="pos-pnl" :class="p.unrealizedPnlUsd >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(p.unrealizedPnlUsd, true) }} ({{ p.roePct >= 0 ? '+' : '' }}{{ p.roePct.toFixed(1) }}%)</span>
              </div>
              <div class="kc-pos-sub mono tnum is-faint">
                <span v-if="p.liquidationPx">{{ isZh ? '强平' : 'Liq' }} {{ formatPx(p.liquidationPx) }}</span>
                <span v-if="p.holdDurationMs">{{ isZh ? '持仓' : 'Held' }} {{ formatHoldDuration(p.holdDurationMs) }}</span>
                <span>{{ isZh ? '价值' : 'Val' }} {{ formatCompactUsd(p.positionValueUsd) }}</span>
              </div>
            </div>
            <div v-if="k.positions.length > 4" class="kc-more is-faint">{{ isZh ? `+ 还有 ${k.positions.length - 4} 个持仓，点击查看详情` : `+ ${k.positions.length - 4} more positions` }}</div>
          </div>
        </div>

        <footer class="kc-actions">
          <button type="button" class="kc-btn" @click.stop="emit('open', resolveTrader(k), 'positions')">{{ isZh ? '查看详情' : 'Inspect' }}</button>
          <button type="button" class="kc-btn kc-btn--primary" @click.stop="emit('open', resolveTrader(k), 'copy')">{{ isZh ? '跟单' : 'Copy' }}</button>
        </footer>
      </article>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use './shared.scss';
.kol-board { display: flex; flex-direction: column; gap: 12px; padding-top: 10px; font-family: var(--hc-font-ui); }
.kol-bar, .kol-bar-left { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
.kol-pills { display: inline-flex; gap: 6px; }
.pill-btn { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-muted); font-size: 12px; cursor: pointer; &.active { border-color: var(--hc-accent); color: var(--hc-accent); background: var(--hc-surface-2); font-weight: 600; } }
.kol-note { font-size: 11.5px; color: var(--hc-faint); }
.kol-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.kol-skel { height: 210px; border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); border: 1px solid var(--hc-line); }
.kol-card { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); cursor: pointer; &:hover { border-color: var(--hc-accent); } &.is-high-risk { border-left: 2px solid var(--hc-warn); } }
.kc-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.kc-id { display: flex; align-items: center; gap: 10px; min-width: 0; }
.kc-avatar { width: 34px; height: 34px; border-radius: var(--hc-radius, 3px); border: 1px solid var(--hc-line-strong); background: var(--hc-bg); color: var(--hc-accent); font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.kc-names { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.kc-name-row, .kc-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.kc-name { font-size: 14px; font-weight: 700; color: var(--hc-ink); }
.kc-handle { font-size: 11.5px; color: var(--hc-accent); text-decoration: none; &:hover { text-decoration: underline; } }
.style-tag, .risk-tag { font-size: 10.5px; padding: 1px 6px; border-radius: 2px; }
.style-tag { color: var(--hc-muted); border: 1px solid var(--hc-line); background: var(--hc-bg); }
.risk-tag { font-weight: 600; &.risk-low { color: var(--hc-up); background: rgba(16, 185, 129, 0.1); } &.risk-medium { color: var(--hc-accent); background: rgba(59, 130, 246, 0.1); } &.risk-high { color: var(--hc-warn); background: rgba(245, 158, 11, 0.12); } }
.kc-head-actions { display: inline-flex; align-items: center; gap: 4px; }
.note-edit-btn { border: none; background: transparent; padding: 2px 4px; font-size: 13px; color: var(--hc-faint); cursor: pointer; &:hover { color: var(--hc-accent); } }
.note-tag { padding: 0 5px; border-radius: 2px; font-size: 9.5px; font-weight: 600; color: var(--hc-accent); background: var(--hc-accent-soft); }
.kc-note-preview { margin: 0; font-size: 11.5px; color: var(--hc-muted); padding: 4px 8px; border-left: 2px solid var(--hc-accent); background: var(--hc-bg); }
.star-btn { border: none; background: transparent; padding: 2px 4px; font-size: 16px; color: var(--hc-faint); cursor: pointer; &:hover, &.active { color: var(--hc-warn); } }
.kc-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; padding: 8px 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-bg); > div { display: flex; flex-direction: column; gap: 2px; span { font-size: 10px; color: var(--hc-faint); } b { font-size: 12.5px; } } }
.kc-pos-box { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-bg); }
.kc-pos-head { display: flex; justify-content: space-between; font-size: 11px; font-weight: 600; color: var(--hc-muted); }
.kc-flat { font-size: 11.5px; color: var(--hc-faint); }
.kc-pos-list { display: flex; flex-direction: column; gap: 4px; }
.kc-pos-item { display: flex; flex-direction: column; gap: 2px; padding-top: 5px; border-top: 1px solid var(--hc-line); &:first-child { border-top: none; padding-top: 0; } }
.kc-pos-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.kc-pos-sub { display: flex; gap: 10px; font-size: 10.5px; }
.pos-coin { border: none; background: transparent; padding: 0; font-weight: 700; color: var(--hc-ink); cursor: pointer; min-width: 54px; text-align: left; &:hover { color: var(--hc-accent); } }
.pos-side { font-weight: 600; min-width: 68px; } .pos-px { flex: 1; font-size: 11px; text-align: center; } .pos-pnl { font-weight: 600; text-align: right; }
.kc-more { font-size: 11px; padding-top: 2px; }
.kc-actions { display: flex; gap: 8px; margin-top: auto; }
.kc-btn { flex: 1; height: 28px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-ink); font-size: 12px; font-weight: 600; cursor: pointer; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } &.kc-btn--primary { border-color: var(--hc-accent); background: var(--hc-accent); color: var(--hc-accent-ink, #061019); &:hover { opacity: 0.92; color: var(--hc-accent-ink, #061019); } } }
@media (max-width: 900px) { .kol-grid { grid-template-columns: 1fr; } .kc-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } .pos-px { display: none; } }
</style>
