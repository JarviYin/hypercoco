<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElCheckbox, ElDrawer, ElInputNumber, ElMessage, ElSwitch } from 'element-plus'
import useAuth from '@/hooks/useAuth'
import useApi from '@/hooks/useApi'
import useFollows, { type AssetScope, type FollowPreflight } from '@/hooks/useFollows'
import useI18n from '@/hooks/useI18n'
import useLeaderboard, { type LeadRichPositionsResponse } from '@/hooks/useLeaderboard'
import { useFavorites } from '@/composables/useFavorites'
import { useTraderNotes } from '@/composables/useTraderNotes'
import CodeBadge from '@/components/Terminal/CodeBadge.vue'
import ShareCardModal from '@/components/ShareCardModal.vue'
import TraderNoteModal from '@/components/CopyWorkbench/TraderNoteModal.vue'
import type { ShareCardPayload } from '@/utils/shareCard'
import { getPublicSiteHost } from '@/utils/pageMeta'
import { copyToClipboard, fmtHoldTime, fmtPf, fmtSharpe } from '@/utils/format'
import { simulateCopySizing } from '@/utils/copySizing'
import {
  DEFAULT_GUARDRAILS,
  estimateMaxLossPerTradeUsd,
  evaluateSlLeverageGuard,
  resolveDefaultAssetScope,
  shouldRecommendFixedMode,
} from '@/utils/copyGuardrails'
import { type ScoredTrader, formatCompactUsd, formatSignedPct } from '@/utils/smartMoneyAgent'

type DrawerMode = 'copy' | 'positions'
const props = defineProps<{ open: boolean; trader: ScoredTrader | null; mode: DrawerMode; initial?: { ratio?: number; lev?: number; sl?: number } }>()
const emit = defineEmits<{ (e: 'update:open', v: boolean): void; (e: 'copied'): void }>()

const router = useRouter()
const { locale } = useI18n()
const { isAuthenticated } = useAuth()
const { api } = useApi()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { createFollow, preflightFollow } = useFollows()
const { isFavorite, toggleFavorite } = useFavorites()
const { getTraderNote, getTraderAlias } = useTraderNotes()
const { fetchLeadPositions } = useLeaderboard()

const noteModalOpen = ref(false)
const richPositionsData = ref<LeadRichPositionsResponse | null>(null)
const richPositionsLoading = ref(false)
const richPositionsError = ref<string | null>(null)
let richPosSeq = 0
let preflightSeq = 0

async function loadRichPositions(addr: string) {
  const seq = ++richPosSeq
  const targetAddr = addr.toLowerCase()
  richPositionsLoading.value = true
  richPositionsError.value = null
  try {
    const res = await fetchLeadPositions(addr)
    if (seq !== richPosSeq || activeTrader.value?.address.toLowerCase() !== targetAddr) return
    richPositionsData.value = res
    if (!userEditedAssetScope.value) assetScope.value = resolveDefaultAssetScope(activeTrader.value, res?.positions)
  } catch (err) {
    if (seq !== richPosSeq || activeTrader.value?.address.toLowerCase() !== targetAddr) return
    richPositionsData.value = null
    richPositionsError.value = (err as Error)?.message || (isZh.value ? '持仓加载失败' : 'Failed to load positions')
  } finally {
    if (seq === richPosSeq) richPositionsLoading.value = false
  }
}

function formatOpenedTime(iso?: string | null, holdMs?: number | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  let dur = ''
  if (holdMs && holdMs > 0) {
    const mins = Math.floor(holdMs / 60_000)
    const h = Math.floor(mins / 60)
    dur = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`
  }
  const base = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  return dur ? `${base} · ${dur}` : base
}

const drawerOpen = computed({ get: () => props.open, set: (v: boolean) => emit('update:open', v) })
const activeTrader = computed(() => props.trader)
const drawerMode = ref<DrawerMode>(props.mode)
const assetScope = ref<AssetScope>('all')
const userEditedAssetScope = ref(false)
const sizingMode = ref<'fixed_notional' | 'proportional'>('fixed_notional')
const fixedOrderUsd = ref(30)
const maxOpenPositions = ref(5)
const syncFreshPositions = ref(false)
const ratioPct = ref(25)
const maxLeverage = ref(5)
const stopLossPct = ref(5)
const guardrailsExpanded = ref(false)
const takeProfitPct = ref<number | undefined>(undefined)
const maxDailyLossUsd = ref<number | undefined>(undefined)
const maxEntryDriftPct = ref<number>(DEFAULT_GUARDRAILS.maxEntryDriftPct)
const slCooldownMinutes = ref<number>(DEFAULT_GUARDRAILS.slCooldownMinutes)
const autoPauseOnLeadDrift = ref<boolean>(DEFAULT_GUARDRAILS.autoPauseOnLeadDrift)
const consentChecked = ref(false)
const submittingCopy = ref(false)
const preflightLoading = ref(false)
const preflightData = ref<FollowPreflight | null>(null)
const preflightError = ref<string | null>(null)
const myRefCode = ref<string | null>(null)
const shareModalOpen = ref(false)
const sharePayload = ref<ShareCardPayload | null>(null)
let preflightTimer: ReturnType<typeof setTimeout> | null = null

const selectAssetScope = (next: AssetScope) => { userEditedAssetScope.value = true; assetScope.value = next }
const slGuard = computed(() => evaluateSlLeverageGuard(stopLossPct.value, maxLeverage.value))
const marginPerOrderUsd = computed(() => (maxLeverage.value > 0 ? fixedOrderUsd.value / maxLeverage.value : fixedOrderUsd.value))
const perTradeNotionalUsd = computed(() =>
  sizingMode.value === 'fixed_notional' ? fixedOrderUsd.value : preflightEstNotional.value ?? ((preflightFreeUsdc.value ?? 0) * (ratioPct.value / 100)),
)
const estMaxLossPerTradeUsd = computed(() => estimateMaxLossPerTradeUsd(perTradeNotionalUsd.value, stopLossPct.value))
const maxNotionalAtRiskUsd = computed(() =>
  sizingMode.value === 'fixed_notional' ? fixedOrderUsd.value * maxOpenPositions.value : (preflightFreeUsdc.value ?? 0) * (ratioPct.value / 100) * maxLeverage.value,
)
const maxMarginAtRiskUsd = computed(() => (maxLeverage.value > 0 ? maxNotionalAtRiskUsd.value / maxLeverage.value : maxNotionalAtRiskUsd.value))

const guardrailPayload = computed(() => ({
  takeProfitPct: takeProfitPct.value != null && Number.isFinite(takeProfitPct.value) && takeProfitPct.value >= 1 ? Number((Math.min(500, takeProfitPct.value) / 100).toFixed(4)) : null,
  maxDailyLossUsd: maxDailyLossUsd.value != null && Number.isFinite(maxDailyLossUsd.value) && maxDailyLossUsd.value >= 5 ? Number(maxDailyLossUsd.value.toFixed(2)) : null,
  maxEntryDriftPct: Number((Math.min(10, Math.max(0.2, maxEntryDriftPct.value || DEFAULT_GUARDRAILS.maxEntryDriftPct)) / 100).toFixed(4)),
  slCooldownMinutes: Math.min(1440, Math.max(0, Math.round(slCooldownMinutes.value ?? DEFAULT_GUARDRAILS.slCooldownMinutes))),
  autoPauseOnLeadDrift: autoPauseOnLeadDrift.value,
}))

function formatPrice(px: number | null | undefined): string {
  if (px == null || !Number.isFinite(px)) return '—'
  if (px >= 1000) return `$${px.toLocaleString('en-US', { maximumFractionDigits: 1 })}`
  if (px >= 1) return `$${px.toLocaleString('en-US', { maximumFractionDigits: 3 })}`
  return `$${px.toPrecision(4)}`
}

async function copyAddressText(addr: string) {
  if (await copyToClipboard(addr)) ElMessage.success(isZh.value ? '已复制' : 'Copied')
}

watch(() => [props.open, props.trader?.address] as const, ([open, addr]) => {
  if (!open || !addr || !props.trader) {
    if (preflightTimer) clearTimeout(preflightTimer)
    richPosSeq += 1; preflightSeq += 1
    richPositionsLoading.value = false; richPositionsError.value = null; preflightLoading.value = false
    return
  }
  drawerMode.value = props.mode
  userEditedAssetScope.value = false
  assetScope.value = resolveDefaultAssetScope(props.trader)
  guardrailsExpanded.value = false
  takeProfitPct.value = undefined
  maxDailyLossUsd.value = undefined
  maxEntryDriftPct.value = DEFAULT_GUARDRAILS.maxEntryDriftPct
  slCooldownMinutes.value = DEFAULT_GUARDRAILS.slCooldownMinutes
  autoPauseOnLeadDrift.value = DEFAULT_GUARDRAILS.autoPauseOnLeadDrift
  if (props.initial?.ratio) ratioPct.value = props.initial.ratio
  if (props.initial?.lev) maxLeverage.value = props.initial.lev
  if (props.initial?.sl) stopLossPct.value = props.initial.sl
  consentChecked.value = false
  preflightData.value = null; preflightError.value = null; richPositionsData.value = null
  void loadRichPositions(addr)
  if (isAuthenticated.value) { schedulePreflight(); void ensureMyRefCode() }
})
watch(() => props.mode, (m) => { drawerMode.value = m })
onBeforeUnmount(() => { if (preflightTimer) clearTimeout(preflightTimer) })

let refCodeFetched = false
async function ensureMyRefCode(): Promise<string | null> {
  if (!isAuthenticated.value) return null
  if (myRefCode.value || refCodeFetched) return myRefCode.value
  refCodeFetched = true
  try { const res = await api.get<{ code?: string }>('/api/referral'); if (res?.code) myRefCode.value = res.code } catch { /* optional */ }
  return myRefCode.value
}

async function shareTraderLink(addr: string) {
  const code = await ensureMyRefCode()
  const params = new URLSearchParams({ trader: addr, drawer: 'copy' })
  if (code) params.set('ref', code)
  const siteOrigin = ((import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined)?.trim() || (typeof window !== 'undefined' ? window.location.origin : 'https://hypercoco.com')).replace(/\/+$/, '')
  const tr = activeTrader.value
  const roi = tr ? (tr.rwaSimRoi30dPct ?? tr.followerSimRoi30dPct ?? tr.roi30dPct) : null
  const name = tr?.leadProfile?.displayName ?? tr?.kol?.name ?? tr?.shortAddress ?? addr.slice(0, 8)
  sharePayload.value = {
    kind: 'trader',
    kicker: isZh.value ? '链上金融 · 交易员战绩' : 'ON-CHAIN FINANCE · TRADER',
    title: name,
    subtitle: `${tr?.shortAddress ?? addr.slice(0, 8)} · α ${tr?.rwaAlphaScore ?? '—'}`,
    heroLabel: isZh.value ? '30D 跟单净收益' : '30D COPY ROI',
    heroValue: formatSignedPct(roi),
    heroTone: (roi ?? 0) >= 0 ? 'up' : 'down',
    stats: [
      { label: 'SHARPE', value: tr?.sharpeRatio != null ? tr.sharpeRatio.toFixed(1) : '—' },
      { label: isZh.value ? '净值' : 'EQUITY', value: tr ? formatCompactUsd(tr.perpEquity) : '—' },
      { label: 'MAX DD', value: tr?.maxDrawdown30d != null ? `-${tr.maxDrawdown30d.toFixed(1)}%` : '—', tone: 'warn' },
    ],
    tags: tr?.rwaTopCoins?.length ? tr.rwaTopCoins.slice(0, 4).map((c) => c.replace(/^xyz:/i, '')) : ['US STOCKS', 'OIL & GOLD'],
    url: `${siteOrigin}/?${params.toString()}`,
    displayUrl: getPublicSiteHost(),
    shareText: isZh.value ? `在 HyperCoco 发现链上美股/大宗高手 ${name}（30D 跟单收益 ${formatSignedPct(roi)}），支持一键非托管跟单：` : `Check out ${name} on HyperCoco On-Chain Finance (${formatSignedPct(roi)} 30D copy ROI) — copy-trade US Stocks, Oil & Gold:`,
  }
  shareModalOpen.value = true
}

const currentTraderReturnPath = (mode: DrawerMode = 'copy') => activeTrader.value ? `/leaderboard?trader=${activeTrader.value.address}&drawer=${mode}` : '/leaderboard'

function goTradeCoin(rawCoin: string) {
  if (!rawCoin) return
  const venue = rawCoin.includes(':') ? 'xyz' : 'core'
  const sym = rawCoin.includes(':') ? rawCoin.split(':')[1] : rawCoin
  drawerOpen.value = false
  router.push(`/trade/${venue}/${encodeURIComponent(sym)}`)
}

function schedulePreflight() {
  if (preflightTimer) clearTimeout(preflightTimer)
  if (!isAuthenticated.value || !activeTrader.value) return
  preflightTimer = setTimeout(() => { void runPreflight() }, 200)
}

async function runPreflight() {
  if (!isAuthenticated.value || !activeTrader.value) return
  if (slGuard.value.exceedsLiquidationBuffer) { preflightLoading.value = false; preflightError.value = null; return }
  const seq = ++preflightSeq
  const targetAddr = activeTrader.value.address.toLowerCase()
  preflightLoading.value = true; preflightError.value = null
  try {
    const res = await preflightFollow({
      leadAddress: activeTrader.value.address,
      notionalRatio: Number((ratioPct.value / 100).toFixed(2)),
      maxLeverage: maxLeverage.value,
      stopLossPct: Number((stopLossPct.value / 100).toFixed(3)),
      sizingMode: sizingMode.value,
      fixedOrderUsd: sizingMode.value === 'fixed_notional' ? fixedOrderUsd.value : undefined,
      maxOpenPositions: sizingMode.value === 'fixed_notional' ? maxOpenPositions.value : undefined,
      assetScope: assetScope.value,
      ...guardrailPayload.value,
    })
    if (seq !== preflightSeq || activeTrader.value?.address.toLowerCase() !== targetAddr) return
    preflightData.value = res
  } catch (err) {
    if (seq !== preflightSeq || activeTrader.value?.address.toLowerCase() !== targetAddr) return
    preflightError.value = (err as Error).message
  } finally {
    if (seq === preflightSeq) preflightLoading.value = false
  }
}

watch([assetScope, sizingMode, fixedOrderUsd, maxOpenPositions, ratioPct, maxLeverage, stopLossPct, takeProfitPct, maxDailyLossUsd, maxEntryDriftPct, slCooldownMinutes, autoPauseOnLeadDrift], () => {
  if (drawerOpen.value && isAuthenticated.value) schedulePreflight()
})

const preflightBlockers = computed(() => (preflightData.value?.reasons ?? []).map((r) => (typeof r === 'string' ? r : r.message || r.code)))
const preflightSizingWarning = computed<string | null>(() => {
  const est = preflightData.value?.estimate
  return !est || est.shouldCopy ? null : est.reason || 'target notional < $10 HL min'
})
const preflightFreeUsdc = computed<number | null>(() => preflightData.value?.availableEquityUsd ?? preflightData.value?.followerEquityUsd ?? null)
const preflightEstNotional = computed<number | null>(() => preflightData.value?.estimatedNotionalUsd ?? preflightData.value?.estimate?.notionalUsd ?? null)
const resolvedLeadEquityUsd = computed(() => preflightData.value?.leadEquityUsd ?? richPositionsData.value?.equityUsd ?? activeTrader.value?.perpEquity ?? 0)

const sizingSim = computed(() => {
  if (sizingMode.value !== 'proportional') return null
  const preflightPositions = preflightData.value?.leadThemeExposure?.positions
  const richFallback = richPositionsData.value?.positions?.map((p) => ({ coin: p.coin, side: p.side, notionalUsd: p.positionValueUsd, leverage: p.leverage })) ?? []
  const leadPositions = preflightPositions && preflightPositions.length > 0 ? preflightPositions : richFallback
  return simulateCopySizing({ leadPositions, leadEquityUsd: resolvedLeadEquityUsd.value, followerEquityUsd: preflightFreeUsdc.value ?? 0, notionalRatio: ratioPct.value / 100 })
})

const whaleFixedRecommendation = computed(() => shouldRecommendFixedMode(resolvedLeadEquityUsd.value, preflightFreeUsdc.value, sizingMode.value))
const canApplyRecommendedRatio = computed(() => {
  const simRes = sizingSim.value
  return Boolean(simRes && simRes.recommendedRatioPct != null && simRes.recommendedRatioPct !== ratioPct.value && simRes.recommendedEligibleCount > simRes.eligibleCount)
})
const drawerPositionCount = computed<number | null>(() => richPositionsData.value?.positions?.length ?? preflightData.value?.leadThemeExposure?.positions?.length ?? null)

// Deterministic top held positions computed directly from loaded live positions (zero LLM / fabricated data).
const topHeldPositions = computed(() =>
  [...(richPositionsData.value?.positions ?? [])]
    .sort((a, b) => b.positionValueUsd - a.positionValueUsd)
    .slice(0, 5),
)

const preflightStatus = computed<'READY' | 'SIZING_WARN' | 'BLOCKED' | null>(() => {
  if (!preflightData.value) return null
  if (preflightBlockers.value.length > 0) return 'BLOCKED'
  const propSimWarn = sizingMode.value === 'proportional' && sizingSim.value != null && sizingSim.value.totalCount > 0 && sizingSim.value.eligibleCount === 0
  if (propSimWarn || preflightSizingWarning.value || (preflightFreeUsdc.value != null && preflightFreeUsdc.value < 10)) return 'SIZING_WARN'
  return 'READY'
})
const needsOnboarding = computed(() => preflightBlockers.value.some((msg) => /agent|builder|onboard|approv|授权/i.test(msg)))
const needsFunding = computed(() => preflightData.value?.readiness?.funded === false || preflightBlockers.value.some((msg) => /fund|deposit|balance|margin|入金|余额/i.test(msg)))

async function submitCopy() {
  if (!activeTrader.value) return
  if (!isAuthenticated.value) return void router.push({ path: '/login', query: { redirect: currentTraderReturnPath('copy') } })
  if (slGuard.value.exceedsLiquidationBuffer) {
    return void ElMessage.error(isZh.value ? `止损 ${stopLossPct.value}% × ${maxLeverage.value}x 杠杆 = ${slGuard.value.marginRoeLossPct}% > 70% 安全上限` : `SL ${stopLossPct.value}% × ${maxLeverage.value}x = ${slGuard.value.marginRoeLossPct}% exceeds 70% buffer`)
  }
  if (!consentChecked.value) return void ElMessage.warning(isZh.value ? '请先确认参数' : 'Confirm execution limits')
  submittingCopy.value = true
  try {
    await createFollow(
      activeTrader.value.address,
      Number((ratioPct.value / 100).toFixed(2)),
      maxLeverage.value,
      Number((stopLossPct.value / 100).toFixed(3)),
      undefined,
      {
        sizingMode: sizingMode.value,
        fixedOrderUsd: sizingMode.value === 'fixed_notional' ? fixedOrderUsd.value : undefined,
        maxOpenPositions: sizingMode.value === 'fixed_notional' ? maxOpenPositions.value : undefined,
        syncFreshPositions: syncFreshPositions.value,
        assetScope: assetScope.value,
        ...guardrailPayload.value,
      },
    )
    ElMessage.success(isZh.value ? '跟单已激活' : 'Copy active')
    emit('copied')
  } catch (err) {
    ElMessage.error((err as Error).message)
  } finally {
    submittingCopy.value = false
  }
}
</script>

<template>
  <el-drawer v-model="drawerOpen" direction="rtl" size="min(520px, 100vw)" :show-close="true">
    <template #header>
      <div v-if="activeTrader" class="d-head">
        <div class="d-head-row">
          <div class="d-title mono">
            <span>{{ getTraderAlias(activeTrader.address) || activeTrader.leadProfile?.displayName || activeTrader.kol?.name || activeTrader.shortAddress }}</span>
            <span v-if="getTraderAlias(activeTrader.address)" class="note-tag mono">{{ isZh ? '备注' : 'NOTE' }}</span>
            <button type="button" class="copy-ico" :title="isZh ? '复制地址' : 'Copy address'" @click="copyAddressText(activeTrader.address)">
              <svg viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="8" height="8" stroke="currentColor" stroke-width="1.3" /><path d="M3 10.5V3h7.5" stroke="currentColor" stroke-width="1.3" /></svg>
            </button>
            <span class="is-accent">α {{ activeTrader.steadyAlphaScore }}</span>
            <CodeBadge v-if="activeTrader.kol" label="KOL" :value="activeTrader.kol.archetype" tone="kol" />
            <span class="rk-ch" :class="`rk-${activeTrader.riskTier.toLowerCase()}`">{{ activeTrader.riskTier }}</span>
          </div>
          <div class="d-head-actions">
            <button type="button" class="wire-btn star-wire-btn" @click="noteModalOpen = true"><span>✎</span><span>{{ isZh ? '备注' : 'Note' }}</span></button>
            <button type="button" class="wire-btn star-wire-btn" :class="{ active: isFavorite(activeTrader.address) }" @click="toggleFavorite(activeTrader.address, activeTrader.leadProfile?.displayName ?? activeTrader.kol?.name ?? activeTrader.shortAddress)">
              <span>{{ isFavorite(activeTrader.address) ? '★' : '☆' }}</span>
              <span>{{ isFavorite(activeTrader.address) ? (isZh ? '已收藏' : 'Starred') : (isZh ? '收藏' : 'Star') }}</span>
            </button>
            <button type="button" class="wire-btn share-btn" @click="shareTraderLink(activeTrader.address)"><span>{{ isZh ? '分享' : 'Share' }}</span></button>
          </div>
        </div>
        <div class="d-sub mono">
          <span>{{ activeTrader.shortAddress }}</span>
          <span>· {{ activeTrader.cohortLabel }}</span>
          <span v-if="activeTrader.ageDays != null">· {{ activeTrader.ageDays }}d</span>
          <a v-if="activeTrader.kol?.twitterUrl || activeTrader.raw.kol?.twitterUrl" :href="(activeTrader.kol?.twitterUrl || activeTrader.raw.kol?.twitterUrl)!" target="_blank" rel="noopener noreferrer">
            𝕏 {{ activeTrader.kol?.xHandle || activeTrader.raw.kol?.xHandle || activeTrader.kol?.handle || 'X' }} ↗
          </a>
          <a :href="`https://app.hyperliquid.xyz/explorer/address/${activeTrader.address}`" target="_blank" rel="noopener noreferrer">HL EXPLORER ↗</a>
        </div>
        <p v-if="getTraderNote(activeTrader.address)?.note" class="d-note-preview">{{ getTraderNote(activeTrader.address)!.note }}</p>
      </div>
    </template>

    <div v-if="activeTrader" class="d-body">
      <div class="stab-board">
        <div class="stab-head">
          <div class="stab-title-row">
            <span class="stab-title">{{ isZh ? '稳健度记分卡' : 'Stability Scoreboard' }}</span>
            <span class="grade-pill mono" :class="`g-${activeTrader.steadyGrade.replace('+', 'p').toLowerCase()}`">{{ isZh ? `稳健评级 ${activeTrader.steadyGrade}` : `Grade ${activeTrader.steadyGrade}` }}</span>
            <span v-if="activeTrader.dataStaleHours != null && activeTrader.dataStaleHours >= 24" class="stale-pill mono">{{ isZh ? `数据延迟 ${Math.round(activeTrader.dataStaleHours)}h` : `Stale ${Math.round(activeTrader.dataStaleHours)}h` }}</span>
          </div>
          <span class="stab-sub is-faint">{{ isZh ? '扣费后真实统计' : 'Net of fees · real API' }}</span>
        </div>
        <div class="stab-grid mono tnum">
          <div><span>{{ isZh ? '30D 跟单净收益' : '30D Sim ROI' }}</span><b :class="activeTrader.followerSimRoi30dPct != null ? (activeTrader.followerSimRoi30dPct >= 0 ? 'is-up' : 'is-down') : 'is-faint'">{{ activeTrader.followerSimRoi30dPct != null ? formatSignedPct(activeTrader.followerSimRoi30dPct) : '—' }}</b></div>
          <div><span>{{ isZh ? '30D 最大回撤' : '30D Max DD' }}</span><b :class="activeTrader.maxDrawdown30d != null && activeTrader.maxDrawdown30d > 25 ? 'is-down' : activeTrader.maxDrawdown30d != null && activeTrader.maxDrawdown30d > 15 ? 'is-warn' : ''">{{ activeTrader.maxDrawdown30d != null ? `-${activeTrader.maxDrawdown30d.toFixed(1)}%` : '—' }}</b></div>
          <div><span>{{ isZh ? '夏普比率' : 'Sharpe' }}</span><b>{{ fmtSharpe(activeTrader.sharpeRatio) }}</b></div>
          <div><span>{{ isZh ? '盈亏比 PF' : 'Profit Factor' }}</span><b>{{ fmtPf(activeTrader.profitFactor30d) }}</b></div>
          <div><span>{{ isZh ? '平均持仓' : 'Avg Hold' }}</span><b>{{ fmtHoldTime(activeTrader.avgHoldMinutes, isZh ? 'zh' : 'en') }}</b></div>
          <div><span>{{ isZh ? '单笔最大占比' : 'Max 1-Trade %' }}</span><b :class="activeTrader.singleTradeOutlier != null && activeTrader.singleTradeOutlier > 45 ? 'is-warn' : ''">{{ activeTrader.singleTradeOutlier != null ? `${activeTrader.singleTradeOutlier.toFixed(1)}%` : '—' }}</b></div>
        </div>
      </div>

      <div class="d-matrix mono tnum">
        <div><span>24H</span><b :class="activeTrader.pnlDay >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(activeTrader.pnlDay, true) }}</b></div>
        <div><span>7D</span><b :class="activeTrader.pnlWeek >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(activeTrader.pnlWeek, true) }}</b></div>
        <div><span>30D</span><b :class="activeTrader.pnlMonth >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(activeTrader.pnlMonth, true) }}</b></div>
        <div><span>ALL</span><b :class="activeTrader.pnlAllTime >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(activeTrader.pnlAllTime, true) }}</b></div>
        <div><span>EQUITY</span><b>{{ formatCompactUsd(activeTrader.perpEquity) }}</b></div>
        <div><span>EXPOSURE</span><b>{{ formatCompactUsd(activeTrader.openValue) }}</b></div>
        <div><span>EFF. LEV</span><b :class="activeTrader.effectiveLeverage != null && activeTrader.effectiveLeverage > 8 ? 'is-down' : ''">{{ activeTrader.effectiveLeverage != null ? `${activeTrader.effectiveLeverage.toFixed(1)}x` : (isZh ? '空仓' : 'Flat') }}</b></div>
        <div><span>VOLUME</span><b>{{ formatCompactUsd(activeTrader.volumeAllTime) }}</b></div>
      </div>

      <!-- Deterministic On-Chain Position Summary (computed strictly from live positions) -->
      <div v-if="drawerPositionCount != null || topHeldPositions.length > 0" class="ai-brief">
        <div class="ai-brief-head">
          <span class="ai-brief-lbl">{{ isZh ? '链上持仓集中度' : 'Live Position Profile' }}</span>
          <span v-if="drawerPositionCount != null" class="conc-badge" :class="drawerPositionCount >= 15 ? 'conc-warn' : drawerPositionCount > 0 && drawerPositionCount <= 5 ? 'conc-good' : 'conc-muted'">
            <span class="mono tnum">{{ drawerPositionCount }}</span>
            <span>{{ drawerPositionCount >= 15 ? (isZh ? '分散持仓' : 'Positions · Spray') : drawerPositionCount > 0 && drawerPositionCount <= 5 ? (isZh ? '集中持仓' : 'Positions · Focused') : (isZh ? '当前持仓' : 'Positions') }}</span>
          </span>
        </div>
        <div v-if="topHeldPositions.length > 0" class="top-coins">
          <span class="top-coins-k">{{ isZh ? '主仓标的' : 'Top Held' }}</span>
          <button v-for="pos in topHeldPositions" :key="`${pos.coin}-${pos.side}`" type="button" class="coin-chip mono tnum" @click="goTradeCoin(pos.coin)">
            <span :class="pos.side === 'long' ? 'is-up' : 'is-down'">{{ pos.side === 'long' ? 'L' : 'S' }}</span>
            <span>{{ pos.coin }}</span>
            <span class="is-faint">{{ formatCompactUsd(pos.positionValueUsd) }}</span>
          </button>
        </div>
      </div>

      <div class="d-tabs">
        <button type="button" :class="{ active: drawerMode === 'copy' }" @click="drawerMode = 'copy'"><span>{{ isZh ? '跟单执行' : 'Execution' }}</span></button>
        <button type="button" :class="{ active: drawerMode === 'positions' }" @click="drawerMode = 'positions'">
          <span>{{ isZh ? '实时持仓' : 'Positions' }}</span>
          <span v-if="drawerPositionCount != null" class="mono tnum tab-cnt">({{ drawerPositionCount }})</span>
        </button>
      </div>

      <div v-if="drawerMode === 'copy'" class="d-ticket">
        <div class="t-row">
          <div class="t-lbl">
            <span>{{ isZh ? '跟单资产范围' : 'Asset Scope' }}</span>
            <span class="scope-pill mono" :class="assetScope === 'hip3_rwa' ? 'is-up' : 'is-accent'">{{ assetScope === 'hip3_rwa' ? (isZh ? '仅美股 / RWA' : 'US Stocks / RWA Only') : (isZh ? '全品种永续 (含加密)' : 'All Perps') }}</span>
          </div>
          <div class="mode-tabs">
            <button type="button" class="wire-opt" :class="{ active: assetScope === 'all' }" @click="selectAssetScope('all')">{{ isZh ? '全资产 (含加密)' : 'All Perps (incl. Crypto)' }}</button>
            <button type="button" class="wire-opt" :class="{ active: assetScope === 'hip3_rwa' }" @click="selectAssetScope('hip3_rwa')">{{ isZh ? '仅跟美股·原油·黄金' : 'US Stocks / RWA Only' }}</button>
          </div>
        </div>

        <div class="t-row">
          <div class="t-lbl">
            <span>{{ isZh ? '下单模式' : 'Sizing Mode' }}</span>
            <span class="mono is-accent">{{ sizingMode === 'fixed_notional' ? 'FIXED_ORDER' : 'PROPORTIONAL' }}</span>
          </div>
          <div class="mode-tabs">
            <button type="button" class="wire-opt" :class="{ active: sizingMode === 'fixed_notional' }" @click="sizingMode = 'fixed_notional'">{{ isZh ? '固定单笔金额 (推荐)' : 'Fixed Order ($)' }}</button>
            <button type="button" class="wire-opt" :class="{ active: sizingMode === 'proportional' }" @click="sizingMode = 'proportional'">{{ isZh ? '等比镜像 (%)' : 'Proportional (%)' }}</button>
          </div>
        </div>

        <template v-if="sizingMode === 'fixed_notional'">
          <div class="t-row">
            <div class="t-lbl">
              <span>{{ isZh ? '单笔固定金额' : 'Fixed Order Size' }}</span>
              <span class="mono tnum"><b class="is-accent">${{ fixedOrderUsd }}</b><span class="is-faint"> · {{ isZh ? '单笔保证金' : 'Margin' }} ~${{ marginPerOrderUsd.toFixed(1) }}</span></span>
            </div>
            <div class="t-opts">
              <button v-for="v in [20, 30, 50, 100]" :key="v" type="button" class="wire-opt mono tnum" :class="{ active: fixedOrderUsd === v }" @click="fixedOrderUsd = v">${{ v }}</button>
              <el-input-number v-model="fixedOrderUsd" :min="10" :max="50000" :step="10" size="small" controls-position="right" />
            </div>
          </div>
          <div class="t-row">
            <div class="t-lbl"><span>{{ isZh ? '最多同时持仓数' : 'Max Open Positions' }}</span><b class="mono tnum">{{ maxOpenPositions }}</b></div>
            <div class="t-opts">
              <button v-for="v in [3, 5, 8]" :key="v" type="button" class="wire-opt mono tnum" :class="{ active: maxOpenPositions === v }" @click="maxOpenPositions = v">{{ v }}</button>
              <el-input-number v-model="maxOpenPositions" :min="1" :max="20" :step="1" size="small" controls-position="right" />
            </div>
          </div>
        </template>
        <div v-else class="t-row">
          <div class="t-lbl"><span>{{ isZh ? '资金比例' : 'Copy Ratio' }}</span><b class="mono tnum is-accent">{{ ratioPct }}%</b></div>
          <div class="t-opts">
            <button v-for="v in [10, 25, 50, 100]" :key="v" type="button" class="wire-opt mono tnum" :class="{ active: ratioPct === v }" @click="ratioPct = v">{{ v }}%</button>
            <el-input-number v-model="ratioPct" :min="1" :max="100" :step="5" size="small" controls-position="right" />
          </div>
        </div>

        <div class="t-row">
          <div class="t-lbl"><span>{{ isZh ? '杠杆上限' : 'Max Leverage' }}</span><b class="mono tnum">{{ maxLeverage }}x</b></div>
          <div class="t-opts">
            <button v-for="v in [2, 3, 5, 10]" :key="v" type="button" class="wire-opt mono tnum" :class="{ active: maxLeverage === v }" @click="maxLeverage = v">{{ v }}x</button>
            <el-input-number v-model="maxLeverage" :min="1" :max="20" :step="1" size="small" controls-position="right" />
          </div>
        </div>

        <div class="t-row">
          <div class="t-lbl">
            <span>{{ isZh ? '价格波动止损线 (%)' : 'Price-Move Stop-Loss (%)' }}</span>
            <span class="mono tnum"><b class="is-down">-{{ stopLossPct }}%</b><span class="is-faint"> · ROE </span><b :class="slGuard.exceedsLiquidationBuffer ? 'is-down' : 'is-warn'">-{{ slGuard.marginRoeLossPct }}%</b></span>
          </div>
          <div class="t-opts">
            <button v-for="v in [3, 5, 10, 15]" :key="v" type="button" class="wire-opt mono tnum" :class="{ active: stopLossPct === v }" @click="stopLossPct = v">{{ v }}%</button>
            <el-input-number v-model="stopLossPct" :min="0.5" :max="50" :step="0.5" size="small" controls-position="right" />
          </div>
          <div v-if="slGuard.exceedsLiquidationBuffer" class="sl-danger-box">
            <div class="sl-danger-text">
              {{ isZh ? `强平风险拦截：${stopLossPct}% × ${maxLeverage}x = -${slGuard.marginRoeLossPct}% ROE（超过 70% 安全缓冲）。安全上限为 ${slGuard.maxSafeStopLossPct}%。` : `Liquidation buffer exceeded: ${stopLossPct}% × ${maxLeverage}x = -${slGuard.marginRoeLossPct}% ROE (>70% cap). Max safe SL: ${slGuard.maxSafeStopLossPct}%.` }}
            </div>
            <button type="button" class="sl-fix-btn" @click="stopLossPct = slGuard.maxSafeStopLossPct">{{ isZh ? `一键调至安全上限 ${slGuard.maxSafeStopLossPct}%` : `Set safe SL (${slGuard.maxSafeStopLossPct}%)` }}</button>
          </div>
        </div>

        <div class="guardrails-card">
          <button type="button" class="gr-toggle" @click="guardrailsExpanded = !guardrailsExpanded">
            <div class="gr-toggle-left">
              <span class="gr-title">{{ isZh ? '资金保护护栏' : 'Capital Protection Guardrails' }}</span>
              <span class="gr-summary mono tnum">{{ isZh ? '防追高' : 'Drift' }} {{ maxEntryDriftPct }}% · {{ isZh ? '冷却' : 'CD' }} {{ slCooldownMinutes }}m · {{ autoPauseOnLeadDrift ? 'Drift-Pause ON' : 'OFF' }}<template v-if="takeProfitPct"> · TP +{{ takeProfitPct }}%</template><template v-if="maxDailyLossUsd"> · Cap ${{ maxDailyLossUsd }}</template></span>
            </div>
            <span class="gr-chev">{{ guardrailsExpanded ? '▴' : '▾' }}</span>
          </button>
          <div v-if="guardrailsExpanded" class="gr-body">
            <div class="gr-row"><div class="gr-lbl"><span>{{ isZh ? '止盈线 (% · 可选)' : 'Take-Profit % (opt.)' }}</span></div><div class="gr-ctrl"><el-input-number v-model="takeProfitPct" :min="1" :max="500" :step="1" size="small" controls-position="right" :placeholder="isZh ? '不限' : 'None'" /><span class="mono">%</span></div></div>
            <div class="gr-row"><div class="gr-lbl"><span>{{ isZh ? '单日最大亏损熔断 ($ · 可选)' : 'Max Daily Loss $ (opt.)' }}</span></div><div class="gr-ctrl"><el-input-number v-model="maxDailyLossUsd" :min="5" :max="100000" :step="10" size="small" controls-position="right" :placeholder="isZh ? '不限' : 'None'" /><span class="mono">$</span></div></div>
            <div class="gr-row"><div class="gr-lbl"><span>{{ isZh ? '防追高入场偏离上限 (%)' : 'Anti-Chase Drift (%)' }}</span></div><div class="gr-ctrl"><el-input-number v-model="maxEntryDriftPct" :min="0.2" :max="10" :step="0.5" :precision="1" size="small" controls-position="right" /><span class="mono">%</span></div></div>
            <div class="gr-row"><div class="gr-lbl"><span>{{ isZh ? '止损后单币冷却期 (分钟)' : 'Post-SL Cooldown (m)' }}</span></div><div class="gr-ctrl"><el-input-number v-model="slCooldownMinutes" :min="0" :max="1440" :step="15" size="small" controls-position="right" /><span class="mono">m</span></div></div>
            <div class="gr-row"><div class="gr-lbl"><span>{{ isZh ? '带单员风格漂移自动暂停' : 'Auto-Pause on Lead Drift' }}</span></div><div class="gr-ctrl"><el-switch v-model="autoPauseOnLeadDrift" size="small" /></div></div>
          </div>
        </div>

        <div v-if="isAuthenticated" class="pf-box">
          <div class="pf-top">
            <span class="pf-title">{{ isZh ? '实盘预检' : 'Preflight Check' }}</span>
            <span v-if="preflightLoading" class="mono is-faint">{{ isZh ? '检测中…' : 'CHECKING…' }}</span>
            <span v-else-if="preflightStatus" class="mono pf-badge" :class="preflightStatus === 'READY' ? 'is-up' : preflightStatus === 'SIZING_WARN' ? 'is-warn' : 'is-down'">
              <i class="status-dot" />{{ preflightStatus === 'READY' ? 'READY' : preflightStatus === 'SIZING_WARN' ? 'MIN SIZE WARN' : 'BLOCKED' }}
            </span>
          </div>

          <div v-if="preflightData && sizingMode === 'fixed_notional'" class="pf-grid mono tnum">
            <div><span>{{ isZh ? '可用 USDC' : 'FREE USDC' }}</span><b>{{ preflightFreeUsdc != null ? formatCompactUsd(preflightFreeUsdc) : '—' }}</b></div>
            <div><span>{{ isZh ? '单笔 × 仓位' : 'ORDER × SLOTS' }}</span><b>${{ fixedOrderUsd }} × {{ maxOpenPositions }}</b></div>
            <div><span>{{ isZh ? '最大敞口' : 'MAX EXPOSURE' }}</span><b class="is-accent">{{ formatCompactUsd(fixedOrderUsd * maxOpenPositions) }}</b></div>
            <div><span>{{ isZh ? '轮询周期' : 'POLL' }}</span><b>{{ preflightData.pollIntervalSeconds ?? preflightData.executionPollSeconds ?? 120 }}s</b></div>
          </div>

          <template v-else-if="preflightData && sizingMode === 'proportional'">
            <div class="pf-grid mono tnum">
              <div><span>{{ isZh ? '可用 USDC' : 'FREE USDC' }}</span><b>{{ preflightFreeUsdc != null ? formatCompactUsd(preflightFreeUsdc) : '—' }}</b></div>
              <div><span>{{ isZh ? '总缩放额' : 'AGG. SIZE' }}</span><b>{{ preflightEstNotional != null ? formatCompactUsd(preflightEstNotional) : '—' }}</b></div>
              <div><span>{{ isZh ? '建议最低资金' : 'MIN VIABLE' }}</span><b>{{ sizingSim?.minViableUsdc != null ? formatCompactUsd(sizingSim.minViableUsdc) : '—' }}</b></div>
              <div><span>{{ isZh ? '轮询周期' : 'POLL' }}</span><b>{{ preflightData.pollIntervalSeconds ?? preflightData.executionPollSeconds ?? 120 }}s</b></div>
            </div>
            <div v-if="whaleFixedRecommendation.recommend" class="pf-warn">
              <div class="pf-warn-line"><i class="status-dot dot-warn" /><span>{{ isZh ? `带单员净值约为您的 ${whaleFixedRecommendation.multiple} 倍（>50x），建议切换固定单笔金额。` : `Lead equity is ~${whaleFixedRecommendation.multiple}x your balance (>50x). Switch to Fixed Order USD.` }}</span></div>
              <div class="pf-actions"><button type="button" class="rec-pill" @click="sizingMode = 'fixed_notional'; fixedOrderUsd = 30">{{ isZh ? '一键切换固定单笔 ($30/笔)' : 'Switch to Fixed ($30)' }}</button></div>
            </div>
            <div v-if="sizingSim && sizingSim.totalCount > 0" class="pf-sim">
              <div class="pf-sim-row">
                <span class="pf-sim-stat" :class="sizingSim.eligibleSharePct >= 50 ? 'is-up' : sizingSim.eligibleCount > 0 ? 'is-warn' : 'is-down'">
                  <b class="mono tnum">{{ sizingSim.eligibleCount }} / {{ sizingSim.totalCount }}</b>
                  <span>{{ isZh ? '持仓达标 (≥ $10)' : 'positions ≥ $10 HL min' }}</span>
                </span>
                <span class="pf-sim-med mono tnum is-muted">{{ isZh ? '中位仓' : 'MED' }} {{ formatCompactUsd(sizingSim.medianScaledNotionalUsd) }}</span>
              </div>
              <div v-if="canApplyRecommendedRatio" class="pf-rec-row">
                <span class="pf-hint">{{ isZh ? `调至 ${sizingSim.recommendedRatioPct}% 可覆盖 ${sizingSim.recommendedEligibleCount}/${sizingSim.totalCount} 笔持仓` : `${sizingSim.recommendedRatioPct}% unlocks ${sizingSim.recommendedEligibleCount}/${sizingSim.totalCount} positions` }}</span>
                <button type="button" class="rec-pill" @click="ratioPct = sizingSim.recommendedRatioPct!">{{ isZh ? `应用推荐 ${sizingSim.recommendedRatioPct}%` : `Apply ${sizingSim.recommendedRatioPct}%` }}</button>
              </div>
            </div>
          </template>

          <div v-if="preflightSizingWarning" class="pf-warn"><div class="pf-warn-line"><i class="status-dot dot-warn" /><span class="mono">{{ preflightSizingWarning }}</span></div></div>
          <div v-if="preflightBlockers.length > 0" class="pf-warn pf-warn--err">
            <div v-for="(b, idx) in preflightBlockers" :key="idx" class="pf-warn-line"><i class="status-dot dot-down" /><span>{{ b }}</span></div>
            <div class="pf-actions">
              <button v-if="needsFunding" type="button" class="exec-btn" @click="drawerOpen = false; router.push({ path: '/assets', query: { action: 'deposit' } })">{{ isZh ? '充值 USDC →' : 'Deposit USDC →' }}</button>
              <button v-if="needsOnboarding" type="button" class="exec-btn" @click="drawerOpen = false; router.push({ path: '/onboard', query: { redirect: currentTraderReturnPath('copy') } })">{{ isZh ? '完成授权 →' : 'Authorize →' }}</button>
            </div>
          </div>
          <div v-else-if="preflightError" class="pf-warn pf-warn--err"><div class="pf-warn-line"><i class="status-dot dot-down" /><span>{{ preflightError }}</span></div></div>
        </div>

        <div class="risk-preview-card" :class="{ 'is-danger': slGuard.exceedsLiquidationBuffer }">
          <div class="rp-head">
            <span class="rp-title">{{ isZh ? '杠杆与止损风控预演' : 'Leverage-Safe Risk Preview' }}</span>
            <span v-if="slGuard.exceedsLiquidationBuffer" class="rp-danger-badge mono">{{ isZh ? '超 70% 强平红线' : 'EXCEEDS 70% LIQ CAP' }}</span>
            <span v-else-if="maxLeverage > 5" class="rp-warn-badge mono">{{ isZh ? `高杠杆预警 ${maxLeverage}x` : `HIGH_LEV ${maxLeverage}x` }}</span>
            <span v-else class="rp-ok-badge mono">SL -{{ stopLossPct }}% · ROE -{{ slGuard.marginRoeLossPct }}%</span>
          </div>
          <div class="rp-grid mono tnum">
            <div><span>{{ isZh ? '预计单笔最大亏损' : 'EST. MAX LOSS / TRADE' }}</span><b class="is-down">-{{ formatCompactUsd(estMaxLossPerTradeUsd) }}</b></div>
            <div><span>{{ isZh ? '预计保证金 ROE 亏损' : 'EST. MARGIN ROE LOSS' }}</span><b :class="slGuard.exceedsLiquidationBuffer ? 'is-down' : slGuard.marginRoeLossPct >= 40 ? 'is-warn' : ''">-{{ slGuard.marginRoeLossPct }}%</b></div>
            <div><span>{{ isZh ? '最大敞口上限' : 'MAX EXPOSURE' }}</span><b>{{ formatCompactUsd(maxNotionalAtRiskUsd) }}</b></div>
            <div><span>{{ isZh ? '最大占用保证金' : 'MAX MARGIN' }}</span><b :class="preflightFreeUsdc != null && maxMarginAtRiskUsd > preflightFreeUsdc ? 'is-warn' : ''">{{ formatCompactUsd(maxMarginAtRiskUsd) }}<i v-if="preflightFreeUsdc != null" class="is-faint"> / {{ formatCompactUsd(preflightFreeUsdc) }}</i></b></div>
          </div>
        </div>

        <div class="t-meta is-faint">{{ isZh ? '默认仅跟单后续新开/加仓 · 最小 $10 · 非托管' : 'Future signals by default · Min $10 HL notional · Non-custodial' }}</div>
        <el-checkbox v-if="isAuthenticated" v-model="syncFreshPositions" class="consent-wire">
          <span>{{ isZh ? '同步领头人当前新鲜仓位（仅限偏离入场价 < 3%，防高位接盘）' : 'Sync fresh lead positions (< 3% drift from entry, avoids chasing)' }}</span>
        </el-checkbox>

        <button v-if="!isAuthenticated" type="button" class="primary-exec" @click="drawerOpen = false; router.push({ path: '/login', query: { redirect: currentTraderReturnPath('copy') } })">
          {{ isZh ? '连接钱包开启跟单' : 'Connect Wallet to Copy' }}
        </button>
        <template v-else>
          <el-checkbox v-model="consentChecked" class="consent-wire">
            <span>{{ sizingMode === 'fixed_notional' ? (isZh ? `确认实盘跟单：固定 $${fixedOrderUsd}/笔 · 最多 ${maxOpenPositions} 仓 · 杠杆 ≤${maxLeverage}x · 止损 -${stopLossPct}%` : `Confirm live copy: $${fixedOrderUsd}/order · max ${maxOpenPositions} pos · max ${maxLeverage}x · SL -${stopLossPct}%`) : (isZh ? `确认实盘跟单：比例 ${ratioPct}% · 杠杆 ≤${maxLeverage}x · 止损 -${stopLossPct}%` : `Confirm live copy: ${ratioPct}% ratio · max ${maxLeverage}x · SL -${stopLossPct}%`) }}</span>
          </el-checkbox>
          <button type="button" class="primary-exec" :disabled="submittingCopy || !consentChecked || slGuard.exceedsLiquidationBuffer" @click="submitCopy">
            {{ submittingCopy ? (isZh ? '提交中…' : 'Submitting…') : (isZh ? '开启实盘跟单' : 'Execute Live Copy') }}
          </button>
        </template>
      </div>

      <div v-else class="d-positions">
        <div v-if="richPositionsLoading && !richPositionsData" class="term-loading"><div v-for="n in 4" :key="n" class="term-skel" /></div>
        <div v-else-if="richPositionsError && !richPositionsData" class="term-alert">
          <span>{{ richPositionsError }}</span>
          <button type="button" class="wire-btn" @click="loadRichPositions(activeTrader.address)">{{ isZh ? '重试' : 'Retry' }}</button>
        </div>
        <template v-else>
          <div v-if="richPositionsData && richPositionsData.positions.length > 0" class="rich-pos-list">
            <article v-for="rp in richPositionsData.positions" :key="`${rp.coin}-${rp.side}`" class="rich-pos-card">
              <div class="rpc-head mono tnum">
                <div class="rpc-left">
                  <button type="button" class="coin-link" @click="goTradeCoin(rp.coin)">{{ rp.coin }} ↗</button>
                  <span class="rpc-side" :class="rp.side === 'long' ? 'is-up' : 'is-down'">{{ rp.side.toUpperCase() }} {{ rp.leverage }}x {{ rp.marginMode === 'isolated' ? (isZh ? '逐仓' : 'Iso') : (isZh ? '全仓' : 'Cross') }}</span>
                </div>
                <span class="rpc-pnl" :class="rp.unrealizedPnlUsd >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(rp.unrealizedPnlUsd, true) }} ({{ rp.roePct >= 0 ? '+' : '' }}{{ rp.roePct.toFixed(2) }}%)</span>
              </div>
              <div class="rpc-grid mono tnum">
                <div><span>{{ isZh ? '开仓价' : 'Entry Px' }}</span><b>{{ formatPrice(rp.entryPx) }}</b></div>
                <div><span>{{ isZh ? '标记价' : 'Mark Px' }}</span><b>{{ formatPrice(rp.markPx) }}</b></div>
                <div><span>{{ isZh ? '强平价' : 'Liq Px' }}</span><b class="is-warn">{{ formatPrice(rp.liquidationPx) }}</b></div>
                <div><span>{{ isZh ? '仓位价值' : 'Value' }}</span><b>{{ formatCompactUsd(rp.positionValueUsd) }}</b></div>
                <div><span>{{ isZh ? '占用保证金' : 'Margin' }}</span><b>{{ rp.marginUsedUsd != null ? formatCompactUsd(rp.marginUsedUsd) : '—' }}</b></div>
                <div><span>{{ isZh ? '资金费' : 'Funding' }}</span><b :class="rp.fundingUsd >= 0 ? 'is-up' : 'is-down'">{{ formatCompactUsd(rp.fundingUsd, true) }}</b></div>
              </div>
              <div class="rpc-foot mono tnum is-faint">
                <span>{{ isZh ? '开仓时间' : 'Opened' }}: {{ formatOpenedTime(rp.openedAt, rp.holdDurationMs) }}</span>
                <span>{{ isZh ? '数量' : 'Size' }}: {{ rp.size.toFixed(4).replace(/\.?0+$/, '') }}</span>
              </div>
            </article>
          </div>
          <div v-else class="term-alert">{{ isZh ? '当前空仓 / 无活跃持仓' : 'Flat / no open positions' }}</div>

          <div v-if="richPositionsData" class="open-orders-box">
            <div class="oob-head"><span>{{ isZh ? '当前挂单 / 止盈止损委托' : 'Open Orders / TP-SL' }}</span><span class="mono tnum is-faint">({{ richPositionsData.openOrders.length }})</span></div>
            <div v-if="richPositionsData.openOrders.length === 0" class="oob-empty">{{ isZh ? '当前无挂单委托' : 'No open resting or trigger orders' }}</div>
            <div v-else class="grid-wrap">
              <table class="term-table term-table--compact mono tnum">
                <thead><tr><th>{{ isZh ? '标的' : 'Coin' }}</th><th>{{ isZh ? '方向' : 'Side' }}</th><th>{{ isZh ? '类型' : 'Type' }}</th><th class="c-num">{{ isZh ? '委托/触发价' : 'Px / Trigger' }}</th><th class="c-num">{{ isZh ? '数量' : 'Size' }}</th></tr></thead>
                <tbody>
                  <tr v-for="ord in richPositionsData.openOrders" :key="ord.oid">
                    <td>{{ ord.coin }}</td>
                    <td :class="ord.side === 'buy' ? 'is-up' : 'is-down'">{{ ord.side.toUpperCase() }}{{ ord.reduceOnly ? ' (RO)' : '' }}</td>
                    <td class="is-muted">{{ ord.isTrigger ? `TP/SL ${ord.orderType}` : ord.orderType }}</td>
                    <td class="c-num">{{ ord.triggerPx != null ? formatPrice(ord.triggerPx) : formatPrice(ord.limitPx) }}</td>
                    <td class="c-num">{{ ord.size.toFixed(4).replace(/\.?0+$/, '') }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <button type="button" class="primary-exec" @click="drawerMode = 'copy'">{{ isZh ? '配置参数并跟单' : 'Configure Copy' }}</button>
        </template>
      </div>
    </div>
  </el-drawer>

  <ShareCardModal v-model="shareModalOpen" :payload="sharePayload" filename="hypercoco-trader-card.png" />
  <TraderNoteModal v-model:open="noteModalOpen" :address="activeTrader?.address ?? null" :default-label="activeTrader?.leadProfile?.displayName ?? activeTrader?.kol?.name ?? activeTrader?.shortAddress" :is-zh="isZh" />
</template>

<style scoped lang="scss">
@use './shared.scss';
@use './drawer.scss';
</style>
