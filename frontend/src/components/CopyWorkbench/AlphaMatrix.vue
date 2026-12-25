<script setup lang="ts">
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import CodeBadge from '@/components/Terminal/CodeBadge.vue'
import { useFavorites } from '@/composables/useFavorites'
import { useTraderNotes } from '@/composables/useTraderNotes'
import { copyToClipboard, fmtFreq, fmtHoldTime, fmtPf, fmtSharpe } from '@/utils/format'
import { type ScoredTrader, type TraderSortKey, formatCompactUsd, formatSignedPct } from '@/utils/smartMoneyAgent'

defineProps<{
  traders: ScoredTrader[]
  totalCount: number
  boutiqueMode?: boolean
  hasActiveQuery?: boolean
  loading: boolean
  error: string | null
  sortBy: TraderSortKey
  sortDir: 'desc' | 'asc'
  copied: Set<string>
  isZh: boolean
}>()
const emit = defineEmits<{
  (e: 'retry'): void
  (e: 'reset'): void
  (e: 'switch-all'): void
  (e: 'sort', key: TraderSortKey): void
  (e: 'open', trader: ScoredTrader, mode: 'copy' | 'positions'): void
  (e: 'note', address: string, defaultLabel: string): void
}>()

const router = useRouter()
const { isFavorite, toggleFavorite } = useFavorites()
const { getTraderNote, getTraderAlias } = useTraderNotes()

function goRwaCoin(raw: string) {
  const sym = raw.includes(':') ? raw.split(':')[1] : raw
  router.push(`/trade/xyz/${encodeURIComponent(sym)}`)
}

function highlightLabel(code: string, isZh: boolean): string {
  const map: Record<string, { zh: string; en: string }> = {
    LOW_DD: { zh: '低回撤稳健', en: 'Low DD' },
    MULTI_TF_PROFIT: { zh: '多周期盈利', en: 'Multi-TF Profit' },
    LOW_LEVERAGE: { zh: '低杠杆', en: 'Low Lev' },
    VERIFIED_KOL: { zh: '认证 KOL', en: 'Verified KOL' },
    STOCKS_SPECIALIST: { zh: '美股专精', en: 'Stocks Pro' },
    HIGH_SHARPE: { zh: '高夏普', en: 'High Sharpe' },
  }
  const hit = map[code]
  return hit ? (isZh ? hit.zh : hit.en) : code
}

async function copyAddress(addr: string) {
  if (await copyToClipboard(addr)) ElMessage.success('Copied')
}
</script>

<template>
  <div v-if="error" class="term-alert">
    <span>{{ isZh ? '加载失败：' : 'ERR: ' }}{{ error }}</span>
    <button type="button" class="wire-btn" @click="emit('retry')">{{ isZh ? '重试' : 'Retry' }}</button>
  </div>

  <div v-else-if="loading && totalCount === 0" class="term-loading">
    <div v-for="n in 10" :key="n" class="term-skel" />
  </div>

  <div v-else-if="traders.length === 0" class="term-alert term-alert--empty">
    <div class="empty-copy">
      <div class="empty-title">{{ boutiqueMode ? (isZh ? '当前筛选下暂无稳健精选交易员' : '0 Boutique Steady traders match') : (isZh ? '无匹配交易员' : 'No matching traders') }}</div>
      <div v-if="boutiqueMode" class="empty-sub">
        {{ isZh ? '我们已严格过滤高杠杆/高回撤及负模拟收益地址，不会在精选稳健榜中混入高风险交易员。' : 'Strict anti-gambler filters exclude high-drawdown or negative-sim-ROI wallets — we never backfill gamblers into Boutique Steady.' }}
      </div>
    </div>
    <div class="empty-actions">
      <button v-if="boutiqueMode" type="button" class="exec-btn" @click="emit('switch-all')">{{ isZh ? '切换至全部可跟单' : 'Switch to All Copyable' }}</button>
      <button type="button" class="wire-btn" @click="emit('reset')">{{ isZh ? '重置筛选' : 'Reset' }}</button>
    </div>
  </div>

  <template v-else>
    <div class="grid-wrap desktop-only">
      <table class="term-table">
        <thead>
          <tr>
            <th class="c-rk">#</th>
            <th class="c-tr">{{ isZh ? '交易员' : 'Trader' }}</th>
            <th class="c-sc sortable" @click="emit('sort', 'rwaAlphaScore')">{{ isZh ? '稳健分' : 'Score' }}<i v-if="sortBy === 'rwaAlphaScore' || sortBy === 'copyableAlphaScore'" class="s-arr">{{ sortDir === 'desc' ? '▼' : '▲' }}</i></th>
            <th class="c-cv">{{ isZh ? '24H/7D/30D' : '24H / 7D / 30D' }}</th>
            <th class="c-num sortable" @click="emit('sort', 'pnlDay')">24H<i v-if="sortBy === 'pnlDay'" class="s-arr">{{ sortDir === 'desc' ? '▼' : '▲' }}</i></th>
            <th class="c-num sortable" @click="emit('sort', 'pnlWeek')">7D<i v-if="sortBy === 'pnlWeek'" class="s-arr">{{ sortDir === 'desc' ? '▼' : '▲' }}</i></th>
            <th class="c-num sortable" @click="emit('sort', 'followerSimRoi30dPct')">{{ isZh ? '30D 跟单收益 / 盈亏' : '30D Copy ROI / PnL' }}<i v-if="sortBy === 'followerSimRoi30dPct'" class="s-arr">{{ sortDir === 'desc' ? '▼' : '▲' }}</i></th>
            <th class="c-num sortable" @click="emit('sort', 'perpEquity')">{{ isZh ? '账户净值' : 'Equity' }}<i v-if="sortBy === 'perpEquity'" class="s-arr">{{ sortDir === 'desc' ? '▼' : '▲' }}</i></th>
            <th class="c-num sortable" @click="emit('sort', 'effectiveLeverage')">{{ isZh ? '敞口 / 杠杆' : 'Exposure / Lev' }}<i v-if="sortBy === 'effectiveLeverage'" class="s-arr">{{ sortDir === 'desc' ? '▼' : '▲' }}</i></th>
            <th class="c-num">{{ isZh ? '夏普 / 盈亏比' : 'Sharpe / PF' }}</th>
            <th class="c-num">{{ isZh ? '最大回撤' : 'Max Drawdown' }}</th>
            <th class="c-num">{{ isZh ? '平均持仓 / 频率' : 'Avg Hold / Freq' }}</th>
            <th class="c-act">{{ isZh ? '操作' : 'Actions' }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(tr, idx) in traders" :key="tr.address" class="trader-row" @click="emit('open', tr, 'positions')">
            <td class="c-rk mono tnum">{{ idx + 1 }}</td>
            <td class="c-tr">
              <div class="tr-top">
                <button type="button" class="star-btn" :class="{ active: isFavorite(tr.address) }" :title="isFavorite(tr.address) ? (isZh ? '取消收藏' : 'Unstar') : (isZh ? '收藏' : 'Star')" @click.stop="toggleFavorite(tr.address, tr.leadProfile?.displayName ?? tr.kol?.name ?? tr.shortAddress)">
                  {{ isFavorite(tr.address) ? '★' : '☆' }}
                </button>
                <span class="grade-pill mono" :class="`g-${tr.steadyGrade.replace('+', 'p').toLowerCase()}`">{{ tr.steadyGrade }}</span>
                <span class="addr mono" :title="getTraderNote(tr.address)?.note || undefined">{{ getTraderAlias(tr.address) || tr.leadProfile?.displayName || tr.shortAddress }}</span>
                <span v-if="getTraderAlias(tr.address)" class="note-tag mono">{{ isZh ? '备注' : 'NOTE' }}</span>
                <button type="button" class="note-edit-btn" :title="isZh ? '编辑备注' : 'Edit note'" @click.stop="emit('note', tr.address, tr.leadProfile?.displayName ?? tr.kol?.name ?? tr.shortAddress)">✎</button>
                <button type="button" class="copy-ico" :title="isZh ? '复制' : 'Copy'" @click.stop="copyAddress(tr.address)">
                  <svg viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="8" height="8" stroke="currentColor" stroke-width="1.3" /><path d="M3 10.5V3h7.5" stroke="currentColor" stroke-width="1.3" /></svg>
                </button>
                <span v-if="copied.has(tr.address.toLowerCase())" class="live-tag mono">LIVE</span>
                <CodeBadge v-if="tr.leadProfile" :label="isZh ? '认证带单' : 'Verified Lead'" tone="accent" />
                <CodeBadge v-if="tr.isRwaSpecialist" :label="isZh ? '美股·大宗' : 'Stocks/Oil'" :value="tr.rwaVolumeSharePct ? `${Math.round(tr.rwaVolumeSharePct)}%` : undefined" tone="up" />
                <CodeBadge v-if="tr.kol" label="KOL" tone="kol" />
                <a v-if="tr.kol?.twitterUrl || tr.raw.kol?.twitterUrl" :href="(tr.kol?.twitterUrl || tr.raw.kol?.twitterUrl)!" target="_blank" rel="noopener noreferrer" class="x-pill mono" @click.stop>
                  𝕏 {{ tr.kol?.xHandle || tr.raw.kol?.xHandle || tr.kol?.handle || 'X' }}
                </a>
                <CodeBadge v-if="tr.flags.includes('HFT_MM')" :label="isZh ? '高频 · 易跳过' : 'HFT · Skip Risk'" tone="warn" />
                <CodeBadge v-else-if="tr.flags.includes('IDLE')" :label="isZh ? '休眠' : 'Idle'" tone="faint" />
              </div>
              <div class="tr-meta mono">
                <span>{{ tr.cohortLabel }}</span>
                <span v-if="tr.ageDays != null">· {{ tr.ageDays }}d</span>
                <span v-for="h in tr.steadyHighlights.slice(0, 2)" :key="h" class="hl-chip">{{ highlightLabel(h, isZh) }}</span>
                <template v-if="tr.rwaTopCoins.length">
                  <button v-for="c in tr.rwaTopCoins.slice(0, 3)" :key="c" type="button" class="rwa-coin-chip mono" @click.stop="goRwaCoin(c)">{{ c.replace(/^xyz:/i, '') }}</button>
                </template>
              </div>
            </td>
            <td class="c-sc">
              <div class="sc-inline mono tnum">
                <span :class="tr.rwaAlphaScore >= 75 ? 'is-accent' : tr.rwaAlphaScore >= 55 ? 'is-ink' : 'is-muted'">{{ tr.rwaAlphaScore }}</span>
                <span class="rk-ch" :class="`rk-${tr.riskTier.toLowerCase()}`">{{ tr.riskTier[0] }}</span>
              </div>
              <div class="sc-track"><span :class="tr.rwaAlphaScore >= 75 ? 'bg-accent' : 'bg-muted'" :style="{ width: `${tr.rwaAlphaScore}%` }" /></div>
            </td>
            <td class="c-cv">
              <div class="roi-bars-cell" :title="`${tr.roiWindowBars.map((b) => `${b.window}: ${formatSignedPct(b.roiPct)}`).join(' · ')}${tr.maxDrawdown30d != null ? ` · 30D Max DD: -${tr.maxDrawdown30d.toFixed(1)}%` : ''}`">
                <div class="roi-bars" aria-label="Real 24H / 7D / 30D ROI">
                  <div v-for="bar in tr.roiWindowBars" :key="bar.window" class="roi-bar-col">
                    <div class="roi-bar-half roi-bar-half--pos"><span v-if="bar.tone === 'up'" class="roi-bar-fill is-bar-up" :style="{ height: `${bar.heightPct}%` }" /></div>
                    <div class="roi-bar-zero" />
                    <div class="roi-bar-half roi-bar-half--neg"><span v-if="bar.tone === 'down'" class="roi-bar-fill is-bar-down" :style="{ height: `${bar.heightPct}%` }" /></div>
                    <span class="roi-bar-lbl mono">{{ bar.window === '24H' ? '1D' : bar.window }}</span>
                  </div>
                </div>
                <span v-if="tr.maxDrawdown30d != null" class="roi-dd-pill mono tnum" :class="tr.maxDrawdown30d > 20 ? 'is-warn' : 'is-faint'">DD -{{ tr.maxDrawdown30d.toFixed(0) }}%</span>
              </div>
            </td>
            <td class="c-num mono tnum" :class="tr.pnlDay >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(tr.pnlDay, true) }}</td>
            <td class="c-num mono tnum" :class="tr.pnlWeek >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(tr.pnlWeek, true) }}</td>
            <td class="c-num mono tnum">
              <div class="v-main" :class="(tr.rwaSimRoi30dPct ?? tr.followerSimRoi30dPct ?? tr.roi30dPct) >= 0 ? 'is-up' : 'is-down'">{{ formatSignedPct(tr.rwaSimRoi30dPct ?? tr.followerSimRoi30dPct ?? tr.roi30dPct) }}</div>
              <div class="v-sub" :class="tr.pnlMonth >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(tr.pnlMonth, true) }}</div>
            </td>
            <td class="c-num mono tnum v-main">{{ formatCompactUsd(tr.perpEquity) }}</td>
            <td class="c-num mono tnum">
              <div class="v-main">{{ formatCompactUsd(tr.openValue) }}</div>
              <div class="v-sub" :class="tr.effectiveLeverage != null && tr.effectiveLeverage > 8 ? 'is-down' : 'is-muted'">{{ tr.effectiveLeverage != null ? `${tr.effectiveLeverage.toFixed(1)}x` : (isZh ? '空仓' : 'Flat') }}</div>
            </td>
            <td class="c-num mono tnum">
              <div class="v-main">{{ fmtSharpe(tr.sharpeRatio) }}</div>
              <div class="v-sub is-muted">PF {{ fmtPf(tr.profitFactor30d) }}</div>
            </td>
            <td class="c-num mono tnum">
              <span :class="tr.maxDrawdown30d != null && tr.maxDrawdown30d > 20 ? 'is-warn' : 'is-muted'">{{ tr.maxDrawdown30d != null ? `-${tr.maxDrawdown30d.toFixed(1)}%` : '—' }}</span>
            </td>
            <td class="c-num mono tnum">
              <div class="v-main">{{ fmtHoldTime(tr.avgHoldMinutes, isZh ? 'zh' : 'en') }}</div>
              <div class="v-sub is-muted">{{ fmtFreq(tr.tradesPerDay) }}</div>
            </td>
            <td class="c-act">
              <button type="button" class="exec-btn" @click.stop="emit('open', tr, 'copy')">{{ isZh ? '跟单' : 'Copy' }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="mobile-blotter mobile-only">
      <article v-for="(tr, idx) in traders" :key="tr.address" class="m-row" @click="emit('open', tr, 'positions')">
        <div class="m-top">
          <div class="m-id mono">
            <button type="button" class="star-btn" :class="{ active: isFavorite(tr.address) }" @click.stop="toggleFavorite(tr.address, tr.leadProfile?.displayName ?? tr.kol?.name ?? tr.shortAddress)">{{ isFavorite(tr.address) ? '★' : '☆' }}</button>
            <span class="is-faint">{{ idx + 1 }}</span>
            <span class="addr">{{ getTraderAlias(tr.address) || (tr.kol ? tr.kol.name : tr.shortAddress) }}</span>
            <span class="rk-ch" :class="`rk-${tr.riskTier.toLowerCase()}`">{{ tr.riskTier[0] }}</span>
          </div>
          <div class="m-right mono tnum">
            <span class="is-faint">α</span>
            <span :class="tr.copyableAlphaScore >= 75 ? 'is-accent' : ''">{{ tr.copyableAlphaScore }}</span>
            <button type="button" class="exec-btn" @click.stop="emit('open', tr, 'copy')">{{ isZh ? '跟单' : 'Copy' }}</button>
          </div>
        </div>
        <div class="m-grid mono tnum">
          <div><span class="m-k">30D</span><span :class="tr.pnlMonth >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(tr.pnlMonth, true) }}</span></div>
          <div><span class="m-k">7D</span><span :class="tr.pnlWeek >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(tr.pnlWeek, true) }}</span></div>
          <div><span class="m-k">ALL</span><span :class="tr.pnlAllTime >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(tr.pnlAllTime, true) }}</span></div>
          <div><span class="m-k">EQ / LEV</span><span class="m-eq">{{ formatCompactUsd(tr.perpEquity) }} <i class="is-faint">{{ tr.effectiveLeverage != null ? `${tr.effectiveLeverage.toFixed(1)}x` : '—' }}</i></span></div>
        </div>
      </article>
    </div>
  </template>
</template>

<style scoped lang="scss">
@use './shared.scss';
.star-btn { border: none; background: transparent; padding: 0 2px; font-size: 13.5px; line-height: 1; color: var(--hc-faint); cursor: pointer; &:hover, &.active { color: var(--hc-warn); } }
.grade-pill { padding: 0 5px; border-radius: 2px; font-size: 10px; font-weight: 700; line-height: 16px; &.g-s { color: var(--hc-up); background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.35); } &.g-ap { color: var(--hc-accent); background: rgba(59, 130, 246, 0.14); border: 1px solid rgba(59, 130, 246, 0.35); } &.g-a { color: var(--hc-ink); background: var(--hc-surface-2); border: 1px solid var(--hc-line-strong); } &.g-b { color: var(--hc-faint); border: 1px solid var(--hc-line); } }
.note-edit-btn { border: none; background: transparent; padding: 0 2px; font-size: 11.5px; line-height: 1; color: var(--hc-faint); cursor: pointer; &:hover { color: var(--hc-accent); } }
.note-tag { padding: 0 4px; border-radius: 2px; font-size: 9.5px; font-weight: 600; color: var(--hc-accent); background: var(--hc-accent-soft); }
.hl-chip { padding: 0 5px; border-radius: 2px; font-size: 10px; color: var(--hc-accent); background: rgba(59, 130, 246, 0.08); }
.x-pill { padding: 0 5px; border-radius: 2px; font-size: 10px; color: var(--hc-accent); border: 1px solid var(--hc-line); text-decoration: none; &:hover { border-color: var(--hc-accent); text-decoration: underline; } }
.term-alert--empty { flex-wrap: wrap; gap: 12px; padding: 20px 12px; border: 1px dashed var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); margin-top: 8px; }
.empty-copy { display: flex; flex-direction: column; gap: 4px; }
.empty-title { font-size: 13px; font-weight: 600; color: var(--hc-ink); }
.empty-sub { font-size: 11.5px; color: var(--hc-muted); max-width: 560px; line-height: 1.45; }
.empty-actions { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.roi-bars-cell { display: inline-flex; flex-direction: column; align-items: center; gap: 2px; min-width: 72px; }
.roi-bars { display: inline-flex; align-items: stretch; gap: 6px; }
.roi-bar-col { display: flex; flex-direction: column; align-items: center; width: 16px; }
.roi-bar-half { width: 8px; height: 11px; display: flex; justify-content: center; &--pos { align-items: flex-end; } &--neg { align-items: flex-start; } }
.roi-bar-zero { width: 12px; height: 1px; background: var(--hc-line-strong); }
.roi-bar-fill { width: 6px; border-radius: 1px; &.is-bar-up { background: var(--hc-up); } &.is-bar-down { background: var(--hc-down); } }
.roi-bar-lbl { margin-top: 2px; font-size: 8.5px; line-height: 1; color: var(--hc-faint); }
.roi-dd-pill { font-size: 9px; line-height: 1.1; }
.rwa-coin-chip { margin-left: 4px; padding: 0 5px; border: 1px solid var(--hc-line); border-radius: 2px; background: var(--hc-bg); color: var(--hc-ink); font-size: 10px; cursor: pointer; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } }
</style>
