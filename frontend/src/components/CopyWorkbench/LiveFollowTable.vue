<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElButton, ElDialog, ElDropdown, ElDropdownItem, ElDropdownMenu, ElInputNumber, ElMessage, ElMessageBox, ElSwitch } from 'element-plus'
import useFollows, { type AssetScope, type FollowItem, type CopyTradeItem } from '@/hooks/useFollows'
import { displayCoin } from '@/hooks/usePerpList'
import useAuth from '@/hooks/useAuth'
import useI18n from '@/hooks/useI18n'
import { useTraderNotes } from '@/composables/useTraderNotes'
import ShareCardModal from '@/components/ShareCardModal.vue'
import TraderNoteModal from '@/components/CopyWorkbench/TraderNoteModal.vue'
import type { ShareCardPayload } from '@/utils/shareCard'
import { getPublicSiteHost, getPublicSiteUrl } from '@/utils/pageMeta'
import {
  DEFAULT_GUARDRAILS, estimateMaxLossPerTradeUsd, evaluateSlLeverageGuard,
  resolveFollowCounts, translateAutoPauseReason, translateFollowReason,
} from '@/utils/copyGuardrails'
import { normalizeDdPct } from '@/utils/smartMoneyAgent'

type StatusTab = 'active' | 'paused' | 'ended' | 'all'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const router = useRouter()
const route = useRoute()
const {
  follows, wsMirror, lastTickAt, loading, error,
  fetchFollows, stopFollow, stopAndCloseFollow, pauseFollow, resumeFollow,
  patchFollow, updateFollowAuthorization, retryCloseFollow,
} = useFollows()
const { isAuthenticated } = useAuth()
const { getTraderNote, getTraderAlias } = useTraderNotes()

const noteModal = ref<{ open: boolean; address: string | null; defaultLabel: string }>({ open: false, address: null, defaultLabel: '' })
const openNoteModal = (address: string, defaultLabel: string) => { noteModal.value = { open: true, address, defaultLabel } }
const statusTab = ref<StatusTab>('active')
const expandedIds = reactive<Record<string, boolean>>({})
const tapeFilter = reactive<Record<string, 'all' | 'important'>>({})
const shareModalOpen = ref(false)
const sharePayload = ref<ShareCardPayload | null>(null)

function openFollowShare(f: FollowItem) {
  const net = Number(f.netPnlUsd ?? 0)
  const sizingLabel = f.sizingMode === 'fixed_notional' && f.fixedOrderUsd ? `$${Number(f.fixedOrderUsd).toFixed(0)}/order` : pct(f.notionalRatio)
  sharePayload.value = {
    kind: 'trader',
    kicker: isZh.value ? '链上金融 · 跟单战绩' : 'ON-CHAIN FINANCE · LIVE COPY',
    title: `${isZh.value ? '跟单' : 'Copying'} ${shortAddr(f.smartMoney.address)}`,
    subtitle: `${f.assetScope === 'hip3_rwa' ? (isZh.value ? '美股·原油·黄金' : 'US Stocks, Oil & Gold') : (isZh.value ? '全资产' : 'All Assets')} · ${sizingLabel}`,
    heroLabel: isZh.value ? '累计净盈亏' : 'NET COPY PNL',
    heroValue: fmtCompactUsd(f.netPnlUsd, true),
    heroTone: net > 0 ? 'up' : net < 0 ? 'down' : 'neutral',
    stats: [
      { label: isZh.value ? '单笔/比例' : 'SIZING', value: sizingLabel },
      { label: isZh.value ? '最大杠杆' : 'MAX LEV', value: `${f.maxLeverage}x` },
      { label: isZh.value ? '成交笔数' : 'FILLS', value: String(signalCounts(f).ok) },
    ],
    tags: [f.assetScope === 'hip3_rwa' ? 'US STOCKS & OIL' : 'ALL ASSETS', 'NON-CUSTODIAL'],
    url: `${getPublicSiteUrl()}/?trader=${f.smartMoney.address}&drawer=copy`,
    displayUrl: getPublicSiteHost(),
    shareText: isZh.value ? `我在 HyperCoco 非托管跟单 ${shortAddr(f.smartMoney.address)}（累计净盈亏 ${fmtCompactUsd(f.netPnlUsd, true)}）：` : `Copying ${shortAddr(f.smartMoney.address)} on HyperCoco (${fmtCompactUsd(f.netPnlUsd, true)} net PnL):`,
  }
  shareModalOpen.value = true
}

onMounted(() => { if (isAuthenticated.value) fetchFollows() })

const isLiveAuthorized = (f: FollowItem) =>
  f.enabled && f.liveAuthorizedAt != null && (f.liveAuthorizationVersion === 1 || f.liveAuthorizationVersion === 2)

function followBucket(f: FollowItem): 'active' | 'paused' | 'ended' {
  if (f.closeProgress?.status === 'completed' || f.state === 'stopped' || !f.enabled) {
    if (f.state === 'close_requested' && f.closeProgress?.status !== 'completed') return 'active'
    return 'ended'
  }
  return f.state === 'paused' ? 'paused' : 'active'
}

const counts = computed(() => {
  let active = 0, paused = 0, ended = 0
  for (const f of follows.value) {
    const b = followBucket(f)
    if (b === 'active') active++; else if (b === 'paused') paused++; else ended++
  }
  return { active, paused, ended, all: follows.value.length }
})

watch(() => [counts.value.active, counts.value.all] as const, ([act, all]) => {
  if (statusTab.value === 'active' && act === 0 && all > 0) statusTab.value = 'all'
})

const filteredFollows = computed(() => statusTab.value === 'all' ? follows.value : follows.value.filter((f) => followBucket(f) === statusTab.value))

const deskStats = computed(() => {
  let exposure = 0, unrealizedPnl = 0, realizedPnl = 0, netPnl = 0, openPositionsCount = 0
  let atRiskCount = 0, warningCount = 0, okCount = 0, skipCount = 0, failCount = 0, minSizeSkips = 0
  for (const f of follows.value) {
    if (Number.isFinite(Number(f.exposureUsd))) exposure += Number(f.exposureUsd)
    if (Number.isFinite(Number(f.unrealizedPnlUsd))) unrealizedPnl += Number(f.unrealizedPnlUsd)
    if (Number.isFinite(Number(f.realizedPnlUsd))) realizedPnl += Number(f.realizedPnlUsd)
    if (Number.isFinite(Number(f.netPnlUsd))) netPnl += Number(f.netPnlUsd)
    openPositionsCount += Number(f.openPositionsCount ?? f.openPositions?.length ?? 0)
    if (f.riskStatus?.health === 'at_risk' || f.riskStatus?.health === 'degraded') atRiskCount++
    else if (f.riskStatus?.health === 'warning') warningCount++
    const fc = resolveFollowCounts(f)
    okCount += fc.ok; skipCount += fc.skipped; failCount += fc.failed
    for (const c of f.copyTrades) {
      if (c.orderActionStatus === 'skipped' && /sizing|min|incremental/i.test(`${c.reasonCode ?? ''} ${c.errorMessage ?? ''}`)) minSizeSkips++
    }
  }
  return { exposure, unrealizedPnl, realizedPnl, netPnl, openPositionsCount, atRiskCount, warningCount, okCount, skipCount, failCount, minSizeSkips }
})

const firstSkippedFollow = computed<FollowItem | null>(() => {
  const active = follows.value.filter((f) => followBucket(f) === 'active')
  return active.find((f) => f.copyTrades.some((c) => c.orderActionStatus === 'skipped' && /sizing|min|incremental/i.test(`${c.reasonCode ?? ''} ${c.errorMessage ?? ''}`))) ?? active[0] ?? null
})

const openLeadInspector = (address: string) => router.push({ path: '/leaderboard', query: { trader: address, drawer: 'positions' } })

function nextCheckLabel(iso: string | null | undefined, f: FollowItem): string {
  const b = followBucket(f)
  if (b === 'ended') return '—'
  if (b === 'paused') return isZh.value ? '暂停' : 'Paused'
  if (iso) {
    const ms = new Date(iso).getTime() - Date.now()
    if (Number.isFinite(ms)) return ms <= 0 ? (isZh.value ? '即将' : 'Due') : ms < 60_000 ? `${Math.ceil(ms / 1000)}s` : `${Math.ceil(ms / 60_000)}m`
  }
  return `${f.executionPollSeconds && f.executionPollSeconds > 0 ? f.executionPollSeconds : 120}s`
}

function lastSignalAgeLabel(f: FollowItem): string {
  if (followBucket(f) !== 'active') return ''
  if (f.lastSignalAt) return ago(f.lastSignalAt)
  let latest = 0
  for (const c of f.copyTrades) { const ts = new Date(c.triggeredAt).getTime(); if (Number.isFinite(ts) && ts > latest) latest = ts }
  return latest > 0 ? ago(new Date(latest).toISOString()) : ''
}

const engineTickLabel = (f: FollowItem) => {
  const tickIso = f.lastTickAt || lastTickAt.value || wsMirror.value?.lastEventAt
  return tickIso ? ago(tickIso) : (isZh.value ? '实时' : 'Live')
}

function formatPx(v: number): string {
  if (!Number.isFinite(v)) return '—'
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
  return v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`
}

function openTradeCoin(coin: string) {
  const venue = coin.includes(':') ? 'xyz' : 'core'
  router.push(`/trade/${venue}/${encodeURIComponent(displayCoin(coin))}`)
}

const skipCodeLabel = (code: string) => translateFollowReason({ reasonCode: code }, isZh.value) || code.replace(/_/g, ' ').toLowerCase()
const autoPauseReasonOf = (f: FollowItem) => f.v21Config?.lastAutoPauseReason ?? f.lastAutoPauseReason ?? f.leadHealth?.autoPausedReason ?? null

function leadHealthDetail(f: FollowItem): string {
  const parts: string[] = []
  const dd = normalizeDdPct(f.leadHealth?.maxDrawdown30d)
  if (dd != null) parts.push(isZh.value ? `带单员 30D 回撤 -${dd.toFixed(1)}%` : `Lead 30D DD -${dd.toFixed(1)}%`)
  if (f.leadHealth?.staleHours != null && f.leadHealth.staleHours >= 1) parts.push(isZh.value ? `数据延迟 ${Math.round(f.leadHealth.staleHours)}h` : `Data stale ${Math.round(f.leadHealth.staleHours)}h`)
  return parts.join(' · ')
}

function riskWarningLabel(code: string): string {
  const map: Record<string, [string, string]> = {
    SL_BREACHED: ['已触发止损线', 'SL BREACHED'], SL_APPROACHING: ['接近止损线', 'SL APPROACHING'],
    OWNERSHIP_UNVERIFIABLE: ['持仓归属待核验', 'OWNERSHIP CHECK'], EXECUTION_FAILURES: ['存在执行异常', 'EXEC FAILURES'],
    MARGIN_OR_SIZING_SKIPS: ['保证金/最小额跳过', 'MARGIN/SIZE SKIPS'],
  }
  const hit = map[code]
  return hit ? (isZh.value ? hit[0] : hit[1]) : code
}

function skipActionKind(code: string): 'deposit' | 'edit' | 'resume' | 'inspect' | null {
  if (code === 'INSUFFICIENT_MARGIN') return 'deposit'
  if (['MAX_OPEN_POSITIONS_REACHED', 'SIZING_SKIPPED', 'SCOPE_RWA_ONLY', 'ENTRY_PRICE_DRIFT_EXCEEDED', 'SL_COOLDOWN_ACTIVE'].includes(code)) return 'edit'
  if (['FOLLOW_PAUSED', 'DAILY_LOSS_LIMIT_REACHED', 'LEAD_STYLE_DRIFT_PAUSED'].includes(code)) return 'resume'
  if (['OWNERSHIP_DRIFT', 'POSITION_OWNERSHIP_DRIFT', 'SL_SKIPPED_OWNERSHIP_DRIFT', 'EXISTING_POSITION_CONFLICT'].includes(code)) return 'inspect'
  return null
}

function runSkipAction(f: FollowItem, code: string) {
  const k = skipActionKind(code)
  if (k === 'deposit') router.push({ path: '/assets', query: { action: 'deposit' } })
  else if (k === 'edit') openEdit(f)
  else if (k === 'resume') void onResume(f)
  else if (k === 'inspect') openLeadInspector(f.smartMoney.address)
}

const toggleExpand = (id: string) => { expandedIds[id] = !expandedIds[id]; if (!tapeFilter[id]) tapeFilter[id] = 'all' }
const copyAddress = (addr: string) => navigator.clipboard?.writeText(addr).then(() => ElMessage.success(isZh.value ? '地址已复制' : 'Copied'), () => {})
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

function fmtCompactUsd(v: string | number | null | undefined, signed = false): string {
  if (v == null || v === '') return '$0.00'
  const n = Number(v)
  if (!Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  const sign = signed ? (n > 0 ? '+' : n < 0 ? '-' : '') : n < 0 ? '-' : ''
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`
  if (abs >= 1e4) return `${sign}$${(abs / 1e3).toFixed(1)}K`
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const fmtUsd = (v: string | null) => { const n = v ? Number(v) : NaN; return Number.isFinite(n) ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '—' }
const pct = (v: string) => { const n = Number(v); return Number.isFinite(n) ? `${(n * 100).toFixed(0)}%` : '—' }
const formatCohort = (c: string | null) => c ? c.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ') : ''
const changeLabel = (ct: string) => ({ open: t('followChangeOpen'), increase: t('followChangeIncrease'), decrease: t('followChangeDecrease'), close: t('followChangeClose'), flip: t('followChangeFlip') }[ct] ?? ct)

function ago(iso: string): string {
  const ts = new Date(iso).getTime()
  if (!Number.isFinite(ts)) return ''
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000))
  if (m < 1) return t('followAgoJustNow')
  if (m < 60) return t('followAgoMinutes', { n: m })
  const h = Math.floor(m / 60)
  return h < 24 ? t('followAgoHours', { n: h }) : t('followAgoDays', { n: Math.floor(h / 24) })
}

function followStatusMeta(f: FollowItem): { label: string; cls: string } {
  const cs = f.closeProgress?.status
  if (cs === 'blocked') return { label: t('followCloseBlocked'), cls: 'down' }
  if (cs === 'failed') return { label: t('followCloseFailed'), cls: 'down' }
  if (cs === 'completed') return { label: isZh.value ? '已停跟' : 'Closed', cls: 'muted' }
  if (f.state === 'close_requested') return { label: t('followStatusClosing'), cls: 'warn' }
  if (f.state === 'paused') return { label: isZh.value ? '已暂停' : 'Paused', cls: 'warn' }
  if (f.copyRiskPauseCode === 'AGENT_NOT_REGISTERED') return { label: t('followAgentResign'), cls: 'down' }
  if (isLiveAuthorized(f)) return { label: isZh.value ? '跟单中' : 'Live', cls: 'up' }
  return f.enabled ? { label: isZh.value ? '待授权' : 'Auth', cls: 'warn' } : { label: isZh.value ? '已停跟' : 'Stopped', cls: 'muted' }
}

const signalCounts = (f: FollowItem) => resolveFollowCounts(f)
const visibleSignals = (f: FollowItem): CopyTradeItem[] => (tapeFilter[f.id] ?? 'all') === 'important' ? f.copyTrades.filter((c) => c.orderActionStatus !== 'skipped') : f.copyTrades

function copyStatus(c: CopyTradeItem) {
  if (c.orderActionStatus === 'ok') return { label: t('followCopyOk'), cls: 'ok' }
  if (c.orderActionStatus === 'skipped') return { label: t('followCopySkipped'), cls: 'skipped' }
  if (c.orderActionStatus === 'failed') return { label: t('followCopyFailed'), cls: 'failed' }
  return { label: t('followCopyPending'), cls: 'pending' }
}

const copyProof = (c: CopyTradeItem) => c.orderActionStatus !== 'ok' ? '' : [c.filledSizeCoin ? `${Number(c.filledSizeCoin).toLocaleString()} ${c.coin}` : '', c.copyOid ? `#${c.copyOid}` : ''].filter(Boolean).join(' · ')
const duration = (c: CopyTradeItem) => { if (!c.submittedAt || !c.executedAt) return '—'; const ms = new Date(c.executedAt).getTime() - new Date(c.submittedAt).getTime(); return Number.isFinite(ms) && ms >= 0 ? `${Math.round(ms / 1000)}s` : '—' }

function friendlyReason(c: CopyTradeItem): string {
  const tr = translateFollowReason(c, isZh.value)
  if (tr) return tr
  const m = `${c.reasonCode ?? ''} ${c.errorMessage ?? ''}`.toLowerCase()
  if (/mvp|scale-in|increase|flip/.test(m)) return t('followReasonHold')
  if (m.includes('allowlist')) return t('followReasonCoinClosed')
  if (m.includes('daily') && m.includes('cap')) return t('followReasonDailyCap')
  if (m.includes('outside authorized theme')) return t('followReasonOutsideTheme')
  return isZh.value ? '跳过执行（不符合当前风控或仓位条件）' : 'Skipped by risk or position constraints'
}

const needsCloseAlert = (f: FollowItem) => f.state === 'close_requested' || ['processing', 'blocked', 'failed'].includes(f.closeProgress?.status ?? '')
const closeStatusLabel = (f: FollowItem) => ({ processing: t('followCloseProcessing'), blocked: t('followCloseBlocked'), failed: t('followCloseFailed') } as Record<string, string>)[f.closeProgress?.status ?? ''] ?? t('followCloseRequested')
const closeOwnershipBlocked = (f: FollowItem) => f.closeProgress?.blockerCode === 'MANAGED_OWNERSHIP_UNVERIFIABLE'

function closeAdvice(f: FollowItem): string {
  const code = `${f.closeProgress?.blockerCode ?? ''} ${f.closeProgress?.errorMessage ?? ''}`.toLowerCase()
  if (code.includes('worker') || (f.closeProgress?.worker?.status && f.closeProgress.worker.status !== 'healthy')) return t('followCloseAdviceWorker')
  if (code.includes('margin') || code.includes('insufficient')) return t('followCloseAdviceMargin')
  if (/manual|ownership|legacy_close_request/.test(code)) return t('followCloseAdviceManual')
  return t('followCloseAdviceReview')
}

async function performAction(action: () => Promise<unknown>, successKey: string) {
  try { await action(); ElMessage.success(t(successKey)); await fetchFollows() } catch (e) { ElMessage.error((e as Error).message) }
}
const onRetryClose = (f: FollowItem) => performAction(() => retryCloseFollow(f.id), 'followCloseRetrySuccess')
const onPause = (f: FollowItem) => performAction(() => pauseFollow(f.id), 'followPauseSuccess')
const onResume = (f: FollowItem) => performAction(() => resumeFollow(f.id), 'followResumeSuccess')

const editing = ref<FollowItem | null>(null)
const editAssetScope = ref<AssetScope>('all')
const editSizingMode = ref<'fixed_notional' | 'proportional'>('fixed_notional')
const editFixedOrderUsd = ref(30)
const editMaxOpenPositions = ref(5)
const editRatio = ref(50)
const editLeverage = ref(5)
const editStopLoss = ref(5)
const editTakeProfit = ref<number | undefined>(undefined)
const editMaxDailyLossUsd = ref<number | undefined>(undefined)
const editMaxEntryDriftPct = ref<number>(DEFAULT_GUARDRAILS.maxEntryDriftPct)
const editSlCooldownMinutes = ref<number>(DEFAULT_GUARDRAILS.slCooldownMinutes)
const editAutoPauseOnLeadDrift = ref<boolean>(DEFAULT_GUARDRAILS.autoPauseOnLeadDrift)

const editSlGuard = computed(() => evaluateSlLeverageGuard(editStopLoss.value, editLeverage.value))
const editEstMaxLossPerTrade = computed(() => editSizingMode.value === 'fixed_notional' ? estimateMaxLossPerTradeUsd(editFixedOrderUsd.value, editStopLoss.value) : null)

function openEdit(f: FollowItem) {
  editing.value = f
  const v21 = f.v21Config
  editAssetScope.value = (v21?.assetScope ?? f.assetScope) === 'hip3_rwa' ? 'hip3_rwa' : 'all'
  editSizingMode.value = (v21?.sizingMode ?? f.sizingMode) === 'fixed_notional' ? 'fixed_notional' : 'proportional'
  const fixedVal = v21?.fixedOrderUsd ?? f.fixedOrderUsd
  editFixedOrderUsd.value = fixedVal != null && Number(fixedVal) >= 10 ? Number(fixedVal) : 30
  const maxPos = v21?.maxOpenPositions ?? f.maxOpenPositions
  editMaxOpenPositions.value = maxPos != null && maxPos >= 1 ? maxPos : 5
  editRatio.value = Math.round(Number(f.notionalRatio) * 100)
  editLeverage.value = f.maxLeverage
  editStopLoss.value = f.stopLossPct ? Number((Number(f.stopLossPct) * 100).toFixed(2)) : 5
  editTakeProfit.value = f.takeProfitPct != null && Number(f.takeProfitPct) > 0 ? Number((Number(f.takeProfitPct) * 100).toFixed(1)) : undefined
  const dailyLoss = v21?.maxDailyLossUsd ?? f.maxDailyLossUsd
  editMaxDailyLossUsd.value = dailyLoss != null && Number(dailyLoss) >= 5 ? Number(dailyLoss) : undefined
  const driftDec = v21?.maxEntryDriftPct ?? f.maxEntryDriftPct
  editMaxEntryDriftPct.value = driftDec != null && Number(driftDec) > 0 ? Number((Number(driftDec) * 100).toFixed(2)) : DEFAULT_GUARDRAILS.maxEntryDriftPct
  const cdMin = v21?.slCooldownMinutes ?? f.slCooldownMinutes
  editSlCooldownMinutes.value = cdMin != null && Number.isFinite(Number(cdMin)) ? Math.max(0, Math.round(Number(cdMin))) : DEFAULT_GUARDRAILS.slCooldownMinutes
  const autoPause = v21?.autoPauseOnLeadDrift ?? f.autoPauseOnLeadDrift
  editAutoPauseOnLeadDrift.value = typeof autoPause === 'boolean' ? autoPause : DEFAULT_GUARDRAILS.autoPauseOnLeadDrift
}

async function saveEdit() {
  if (!editing.value) return
  if (editSlGuard.value.exceedsLiquidationBuffer) {
    return void ElMessage.error(isZh.value ? `止损 ${editStopLoss.value}% × ${editLeverage.value}x 超过 70% 安全缓冲` : `SL ${editStopLoss.value}% × ${editLeverage.value}x exceeds 70% buffer`)
  }
  const target = editing.value
  const payload = {
    notionalRatio: Math.min(1, Math.max(0.01, Number((editRatio.value / 100).toFixed(4)))),
    maxLeverage: Math.max(1, Math.round(Number(editLeverage.value || 5))),
    stopLossPct: Math.min(0.5, Math.max(0.005, Number((editStopLoss.value / 100).toFixed(4)))),
    sizingMode: editSizingMode.value,
    fixedOrderUsd: editSizingMode.value === 'fixed_notional' ? Math.min(50000, Math.max(10, Math.round(Number(editFixedOrderUsd.value || 30)))) : null,
    maxOpenPositions: editSizingMode.value === 'fixed_notional' ? Math.min(20, Math.max(1, Math.round(Number(editMaxOpenPositions.value || 5)))) : null,
    assetScope: editAssetScope.value,
    takeProfitPct: editTakeProfit.value != null && editTakeProfit.value >= 1 ? Number((Math.min(500, editTakeProfit.value) / 100).toFixed(4)) : null,
    maxDailyLossUsd: editMaxDailyLossUsd.value != null && editMaxDailyLossUsd.value >= 5 ? Number(editMaxDailyLossUsd.value.toFixed(2)) : null,
    maxEntryDriftPct: Number((Math.min(10, Math.max(0.2, editMaxEntryDriftPct.value || DEFAULT_GUARDRAILS.maxEntryDriftPct)) / 100).toFixed(4)),
    slCooldownMinutes: Math.min(1440, Math.max(0, Math.round(editSlCooldownMinutes.value ?? DEFAULT_GUARDRAILS.slCooldownMinutes))),
    autoPauseOnLeadDrift: editAutoPauseOnLeadDrift.value,
  }
  const needsReAuth = target.riskConfigAvailable === false || target.copyRiskPauseCode === 'AGENT_NOT_REGISTERED' || !isLiveAuthorized(target)
  await performAction(() => (needsReAuth ? updateFollowAuthorization(target.id, payload) : patchFollow(target.id, payload)), 'followEditSuccess')
  editing.value = null
}

async function onStop(f: FollowItem, closeManagedPositions = false) {
  try {
    await ElMessageBox.confirm(
      closeManagedPositions ? t('followStopCloseConfirmMessage', { addr: shortAddr(f.smartMoney.address) }) : t('followStopConfirmMessage', { addr: shortAddr(f.smartMoney.address) }),
      t('followStopConfirmTitle'),
      { type: 'warning', confirmButtonText: t('followStopConfirmButton'), cancelButtonText: t('cancel') },
    )
  } catch { return }
  await performAction(() => (closeManagedPositions ? stopAndCloseFollow(f.id) : stopFollow(f.id)), 'followStopSuccess')
}

function handleMoreCommand(f: FollowItem, cmd: string) {
  if (cmd === 'pause') void onPause(f)
  else if (cmd === 'resume') void onResume(f)
  else if (cmd === 'stop') void onStop(f, false)
  else if (cmd === 'stop_close') void onStop(f, true)
}
</script>

<template>
  <div class="copy-desk">
    <div v-if="!isAuthenticated" class="desk-empty">
      <span>{{ t('followLoginPrompt') }}</span>
      <el-button type="primary" size="small" @click="router.push({ path: '/login', query: { redirect: route.fullPath } })">{{ t('followGoToLogin') }}</el-button>
    </div>
    <div v-else-if="follows.length === 0 && !loading" class="desk-empty">
      <span>{{ t('followEmptyHint') }}</span>
      <el-button type="primary" size="small" @click="router.push('/leaderboard')">{{ t('followGoToLeaderboard') }}</el-button>
    </div>

    <template v-else>
      <section class="my-kpi-strip" aria-label="My Copy Summary">
        <div class="kpi-item">
          <span class="kpi-k">{{ isZh ? '运行中跟单' : 'Active Copies' }}</span>
          <span class="kpi-v mono tnum"><b class="is-accent">{{ counts.active }}</b><span class="kpi-sub">/ {{ counts.all }}</span></span>
          <span class="kpi-detail mono tnum" :class="deskStats.atRiskCount > 0 ? 'is-down' : deskStats.warningCount > 0 ? 'is-warn' : 'is-up'">
            {{ deskStats.atRiskCount > 0 ? `${deskStats.atRiskCount} AT RISK` : deskStats.warningCount > 0 ? `${deskStats.warningCount} WARN` : (isZh ? '风控健康' : 'ALL HEALTHY') }}
          </span>
        </div>
        <div class="kpi-item">
          <span class="kpi-k">{{ isZh ? '当前跟单敞口' : 'Active Exposure' }}</span>
          <span class="kpi-v mono tnum">{{ fmtCompactUsd(deskStats.exposure) }}</span>
          <span class="kpi-detail mono tnum is-muted">{{ deskStats.openPositionsCount }} {{ isZh ? '个持仓中' : 'open positions' }}</span>
        </div>
        <div class="kpi-item">
          <span class="kpi-k">{{ isZh ? '累计净盈亏' : 'Net PnL' }}</span>
          <span class="kpi-v mono tnum" :class="deskStats.netPnl > 0 ? 'is-up' : deskStats.netPnl < 0 ? 'is-down' : ''">{{ fmtCompactUsd(deskStats.netPnl, true) }}</span>
          <span class="kpi-detail mono tnum is-muted">{{ isZh ? '浮盈' : 'uPnL' }} {{ fmtCompactUsd(deskStats.unrealizedPnl, true) }} · {{ isZh ? '已实现' : 'Realized' }} {{ fmtCompactUsd(deskStats.realizedPnl, true) }}</span>
        </div>
        <div class="kpi-item">
          <span class="kpi-k">{{ isZh ? '累计执行统计' : 'Lifetime Execution' }}</span>
          <span class="kpi-v mono tnum">
            <span class="is-up">{{ deskStats.okCount }}</span><span class="kpi-lbl">{{ isZh ? '成交' : 'ok' }}</span>
            <span class="kpi-sep">·</span>
            <span class="is-muted">{{ deskStats.skipCount }}</span><span class="kpi-lbl">{{ isZh ? '跳过' : 'skip' }}</span>
            <template v-if="deskStats.failCount > 0"><span class="kpi-sep">·</span><span class="is-down">{{ deskStats.failCount }}</span><span class="kpi-lbl">{{ isZh ? '异常' : 'err' }}</span></template>
          </span>
          <span v-if="lastTickAt" class="kpi-detail mono tnum is-faint">{{ isZh ? '引擎巡检' : 'Tick' }} {{ ago(lastTickAt) }}</span>
        </div>
      </section>

      <div class="desk-toolbar">
        <div class="status-pills" role="tablist">
          <button type="button" class="pill-btn" :class="{ active: statusTab === 'active' }" @click="statusTab = 'active'">{{ isZh ? '运行中' : 'Active' }} <span class="mono tnum">{{ counts.active }}</span></button>
          <button v-if="counts.paused > 0" type="button" class="pill-btn" :class="{ active: statusTab === 'paused' }" @click="statusTab = 'paused'">{{ isZh ? '已暂停' : 'Paused' }} <span class="mono tnum">{{ counts.paused }}</span></button>
          <button v-if="counts.ended > 0" type="button" class="pill-btn" :class="{ active: statusTab === 'ended' }" @click="statusTab = 'ended'">{{ isZh ? '历史记录' : 'History' }} <span class="mono tnum">{{ counts.ended }}</span></button>
          <button type="button" class="pill-btn" :class="{ active: statusTab === 'all' }" @click="statusTab = 'all'">{{ isZh ? '全部' : 'All' }} <span class="mono tnum">{{ counts.all }}</span></button>
        </div>
        <div class="desk-hint-row">
          <span v-if="wsMirror && (wsMirror.connected || wsMirror.latencyMode === 'realtime_ws')" class="ws-sync-badge mono"><i class="ws-dot" />{{ isZh ? 'WS 秒级同步' : 'WS REALTIME' }}</span>
          <span class="desk-hint">{{ isZh ? '点击任意行查看执行明细' : 'Click any row to inspect execution log' }}</span>
        </div>
      </div>

      <div v-if="deskStats.minSizeSkips >= 3 && deskStats.okCount === 0 && statusTab !== 'ended'" class="sizing-tip">
        <div class="sizing-tip-body"><span class="tip-dot" /><span>{{ isZh ? `近期 ${deskStats.minSizeSkips} 笔开仓信号因低于 Hyperliquid $10 最小下单额被跳过，建议调高比例或切换固定单笔金额。` : `${deskStats.minSizeSkips} recent signals skipped below HL $10 min. Consider raising ratio or switching to Fixed Order USD.` }}</span></div>
        <button v-if="firstSkippedFollow" type="button" class="act-btn act-btn--accent" @click="openEdit(firstSkippedFollow)">{{ isZh ? '调整比例' : 'Adjust' }}</button>
      </div>

      <div v-if="filteredFollows.length === 0" class="desk-empty"><span>{{ isZh ? '当前分组暂无跟单记录' : 'No copy positions in this view' }}</span></div>
      <div v-else v-loading="loading" class="desk-table-wrap">
        <table class="desk-table">
          <thead>
            <tr>
              <th>{{ isZh ? '状态' : 'Status' }}</th>
              <th>{{ isZh ? '交易员' : 'Lead Trader' }}</th>
              <th>{{ isZh ? '参数设置' : 'Parameters' }}</th>
              <th class="col-num">{{ isZh ? '敞口' : 'Exposure' }}</th>
              <th class="col-num">{{ isZh ? '净盈亏' : 'Net PnL' }}</th>
              <th>{{ isZh ? '执行记录' : 'Execution' }}</th>
              <th class="col-num col-poll">{{ isZh ? '同步' : 'Sync' }}</th>
              <th class="col-act">{{ isZh ? '操作' : 'Actions' }}</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="f in filteredFollows" :key="f.id">
              <tr class="follow-row" :class="{ 'is-expanded': expandedIds[f.id], 'is-ended': followBucket(f) === 'ended' }" @click="toggleExpand(f.id)">
                <td><span class="st-wrap" :class="`st-${followStatusMeta(f).cls}`"><i class="st-dot" /><span>{{ followStatusMeta(f).label }}</span></span></td>
                <td>
                  <div class="lead-main">
                    <button type="button" class="addr-link mono" :title="getTraderNote(f.smartMoney.address)?.note || undefined" @click.stop="openLeadInspector(f.smartMoney.address)">
                      <span>{{ getTraderAlias(f.smartMoney.address) || shortAddr(f.smartMoney.address) }}</span><span class="addr-arr">↗</span>
                    </button>
                    <button type="button" class="ico-copy" @click.stop="openNoteModal(f.smartMoney.address, shortAddr(f.smartMoney.address))">✎</button>
                    <button type="button" class="ico-copy" @click.stop="copyAddress(f.smartMoney.address)">
                      <svg viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="8" height="8" stroke="currentColor" stroke-width="1.3" /><path d="M3 10.5V3h7.5" stroke="currentColor" stroke-width="1.3" /></svg>
                    </button>
                  </div>
                  <div class="lead-sub"><span v-if="f.smartMoney.cohort">{{ formatCohort(f.smartMoney.cohort) }}</span><span v-if="f.smartMoney.perpEquity" class="mono tnum"> · {{ fmtCompactUsd(f.smartMoney.perpEquity) }}</span></div>
                </td>
                <td>
                  <div class="cfg-main mono tnum">
                    <span class="scope-badge" :class="f.assetScope === 'hip3_rwa' ? 'is-up' : 'is-muted'">[{{ f.assetScope === 'hip3_rwa' ? 'STOCKS/OIL' : 'ALL' }}]</span>
                    <span v-if="f.sizingMode === 'fixed_notional' && f.fixedOrderUsd" class="is-accent">[FIXED ${{ Number(f.fixedOrderUsd).toFixed(0) }} · MAX {{ f.maxOpenPositions ?? 5 }}]</span>
                    <span v-else>[RATIO {{ pct(f.notionalRatio) }}]</span>
                    <span class="cfg-sep">·</span><span>{{ f.maxLeverage }}x</span><span class="cfg-sep">·</span><span>SL {{ f.stopLossPct ? pct(f.stopLossPct) : '—' }}</span>
                  </div>
                </td>
                <td class="col-num mono tnum">
                  <div>{{ fmtCompactUsd(f.exposureUsd) }}</div>
                  <div class="cell-sub" :class="(f.openPositionsCount ?? f.openPositions?.length ?? 0) > 0 ? 'is-muted' : 'is-faint'">{{ f.openPositionsCount ?? f.openPositions?.length ?? 0 }} {{ isZh ? '持仓' : 'open' }}</div>
                </td>
                <td class="col-num mono tnum" :class="Number(f.netPnlUsd ?? 0) > 0 ? 'is-up' : Number(f.netPnlUsd ?? 0) < 0 ? 'is-down' : 'is-muted'">
                  <div>{{ fmtCompactUsd(f.netPnlUsd, true) }}</div>
                  <div class="cell-sub is-faint">{{ isZh ? '浮' : 'U' }} {{ fmtCompactUsd(f.unrealizedPnlUsd, true) }} · {{ isZh ? '实' : 'R' }} {{ fmtCompactUsd(f.realizedPnlUsd, true) }}</div>
                </td>
                <td>
                  <button type="button" class="sig-toggle" @click.stop="toggleExpand(f.id)">
                    <span v-if="signalCounts(f).total === 0" class="is-faint">{{ isZh ? '等待信号' : 'Waiting' }}</span>
                    <template v-else>
                      <span v-if="signalCounts(f).ok > 0" class="is-up mono tnum">{{ signalCounts(f).ok }} {{ isZh ? '成交' : 'ok' }}</span>
                      <span v-if="signalCounts(f).failed > 0" class="is-down mono tnum">{{ signalCounts(f).failed }} {{ isZh ? '异常' : 'err' }}</span>
                      <span v-if="signalCounts(f).skipped > 0" class="is-muted mono tnum">{{ signalCounts(f).skipped }} {{ isZh ? '跳过' : 'skip' }}</span>
                    </template>
                    <span class="chev" :class="{ open: expandedIds[f.id] }">▾</span>
                  </button>
                </td>
                <td class="col-num col-poll mono tnum">
                  <div v-if="followBucket(f) === 'active' && (f.wsConnected || f.syncMode === 'realtime_ws' || wsMirror?.connected)" class="poll-main is-up">WS LIVE · {{ engineTickLabel(f) }}</div>
                  <div v-else class="poll-main is-muted">{{ nextCheckLabel(f.nextCheckAt, f) }}</div>
                  <div v-if="lastSignalAgeLabel(f)" class="poll-sub is-faint">{{ isZh ? '末次信号' : 'Last sig' }} {{ lastSignalAgeLabel(f) }}</div>
                </td>
                <td class="col-act" @click.stop>
                  <div class="act-group">
                    <button type="button" class="act-btn" @click="openFollowShare(f)">{{ isZh ? '分享' : 'Share' }}</button>
                    <button v-if="(f.copyRiskPauseCode === 'AGENT_NOT_REGISTERED' || f.riskConfigAvailable === false) && f.state !== 'close_requested'" type="button" class="act-btn act-btn--accent" @click="openEdit(f)">{{ isZh ? '重新授权风控参数' : 'Re-authorize risk limits' }}</button>
                    <button v-else-if="f.enabled && f.state !== 'close_requested'" type="button" class="act-btn" @click="openEdit(f)">{{ isZh ? '调参' : 'Edit' }}</button>
                    <button v-if="f.state === 'paused' && f.riskConfigAvailable !== false" type="button" class="act-btn act-btn--accent" @click="onResume(f)">{{ isZh ? '恢复' : 'Resume' }}</button>
                    <button v-if="!isLiveAuthorized(f) && f.enabled && f.state !== 'close_requested'" type="button" class="act-btn act-btn--danger" @click="onStop(f, false)">{{ isZh ? '停跟' : 'Stop' }}</button>
                    <el-dropdown v-if="isLiveAuthorized(f) && f.state !== 'close_requested'" trigger="click" @command="(cmd: string) => handleMoreCommand(f, cmd)">
                      <button type="button" class="act-more" :aria-label="isZh ? '更多操作' : 'More actions'">···</button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item v-if="f.state !== 'paused'" command="pause">{{ t('followPauseButton') }}</el-dropdown-item>
                          <el-dropdown-item command="stop">{{ t('followStopButton') }}</el-dropdown-item>
                          <el-dropdown-item command="stop_close" divided><span class="is-down">{{ t('followStopAndCloseButton') }}</span></el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </div>
                </td>
              </tr>

              <tr v-if="f.state === 'paused' && autoPauseReasonOf(f)" class="alert-row">
                <td colspan="8">
                  <div class="autopause-banner">
                    <div class="ap-main">
                      <span class="ap-pill mono">{{ isZh ? '护栏自动暂停' : 'AUTO-PAUSED' }}</span>
                      <span>{{ translateAutoPauseReason(autoPauseReasonOf(f), isZh) }}</span>
                      <span v-if="leadHealthDetail(f)" class="ap-health mono tnum">· {{ leadHealthDetail(f) }}</span>
                    </div>
                    <div class="ap-actions">
                      <button type="button" class="act-btn act-btn--accent" @click.stop="onResume(f)">{{ isZh ? '恢复跟单' : 'Resume' }}</button>
                      <button type="button" class="act-btn" @click.stop="openEdit(f)">{{ isZh ? '调整护栏' : 'Edit' }}</button>
                    </div>
                  </div>
                </td>
              </tr>

              <tr v-if="f.riskConfigAvailable === false" class="alert-row"><td colspan="8"><div class="autopause-banner"><div class="ap-main"><span class="ap-pill mono">{{ isZh ? '需重新授权' : 'RE-AUTH REQUIRED' }}</span><span>{{ isZh ? '原风控参数不可用，已禁止新增仓位。请重新选择并确认参数。' : 'This legacy follow lacks confirmed risk limits. Choose new limits before resuming live execution.' }}</span></div><button type="button" class="act-btn act-btn--accent" @click.stop="openEdit(f)">{{ isZh ? '重新授权风控参数' : 'Re-authorize risk limits' }}</button></div></td></tr>

              <tr v-if="needsCloseAlert(f)" class="alert-row">
                <td colspan="8">
                  <div class="close-banner" :class="f.closeProgress?.status">
                    <div class="cb-main">
                      <b>{{ closeStatusLabel(f) }}</b>
                      <span v-if="f.closeProgress?.remainingPositions?.length" class="mono">· {{ t('followCloseRemaining') }} <template v-for="pos in f.closeProgress.remainingPositions" :key="`${pos.coin}-${pos.side}`">{{ pos.coin }} {{ pos.side }} {{ pos.size }} </template></span>
                      <span v-if="f.closeProgress?.status === 'blocked' || f.closeProgress?.status === 'failed'">· {{ closeOwnershipBlocked(f) ? t('followCloseOwnershipManual') : closeAdvice(f) }}</span>
                    </div>
                    <button v-if="f.closeProgress?.status === 'blocked' && !closeOwnershipBlocked(f)" type="button" class="act-btn" @click.stop="onRetryClose(f)">{{ t('followCloseRetry') }}</button>
                  </div>
                </td>
              </tr>

              <tr v-if="expandedIds[f.id]" class="detail-row">
                <td colspan="8">
                  <div class="tape-drawer">
                    <div class="risk-guard-bar">
                      <div class="rg-metrics mono tnum">
                        <span class="rg-health" :class="`is-${f.riskStatus?.health ?? 'healthy'}`">{{ (f.riskStatus?.health ?? 'healthy').replace('_', ' ').toUpperCase() }}</span>
                        <span>SL: <b>-{{ f.riskStatus?.slLimitPct ?? (Number(f.stopLossPct) * 100).toFixed(1) }}%</b></span>
                        <span>Slots: <b>{{ f.riskStatus?.openPositions ?? f.openPositionsCount ?? f.openPositions?.length ?? 0 }}/{{ f.riskStatus?.maxOpenPositions ?? f.maxOpenPositions ?? '∞' }}</b></span>
                        <span>Lev: <b>≤{{ f.maxLeverage }}x</b></span>
                        <span v-if="f.takeProfitPct">TP: <b class="is-up">+{{ (Number(f.takeProfitPct) * 100).toFixed(0) }}%</b></span>
                        <span>Drift: <b>{{ ((f.v21Config?.maxEntryDriftPct ?? f.maxEntryDriftPct ?? 0.015) * 100).toFixed(1) }}%</b></span>
                        <span>CD: <b>{{ f.v21Config?.slCooldownMinutes ?? f.slCooldownMinutes ?? 60 }}m</b></span>
                      </div>
                      <div v-if="(f.riskStatus?.warnings?.length ?? 0) > 0" class="rg-warns">
                        <span v-for="w in f.riskStatus!.warnings" :key="w" class="rg-warn-pill mono">{{ riskWarningLabel(w) }}</span>
                      </div>
                    </div>

                    <div class="open-pos-panel">
                      <div class="panel-subhead"><span>{{ isZh ? '当前跟单持仓' : 'Open Copied Positions' }}</span><span class="mono tnum is-faint">({{ f.openPositions?.length ?? 0 }})</span></div>
                      <div v-if="!f.openPositions?.length" class="pos-empty">{{ isZh ? '当前无持仓（空仓待信号）' : 'No open copied positions (flat)' }}</div>
                      <div v-else class="pos-table-wrap">
                        <table class="pos-table mono tnum">
                          <thead><tr><th>{{ isZh ? '合约' : 'Coin' }}</th><th>{{ isZh ? '方向' : 'Side' }}</th><th class="num">{{ isZh ? '数量' : 'Size' }}</th><th class="num">{{ isZh ? '开仓' : 'Entry' }}</th><th class="num">{{ isZh ? '标记' : 'Mark' }}</th><th class="num">{{ isZh ? '敞口' : 'Exposure' }}</th><th class="num">uPnL</th><th class="num">{{ isZh ? '资金费' : 'Funding' }}</th><th class="num">Lev</th></tr></thead>
                          <tbody>
                            <tr v-for="pos in f.openPositions" :key="`${pos.coin}-${pos.side}`">
                              <td><button type="button" class="coin-link mono" @click.stop="openTradeCoin(pos.coin)">{{ pos.coin }} ↗</button></td>
                              <td :class="pos.side === 'long' ? 'is-up' : 'is-down'">{{ pos.side.toUpperCase() }}</td>
                              <td class="num">{{ pos.size.toFixed(4).replace(/\.?0+$/, '') }}</td>
                              <td class="num">{{ formatPx(pos.entryPx) }}</td>
                              <td class="num">{{ formatPx(pos.markPx) }}</td>
                              <td class="num">{{ fmtCompactUsd(pos.exposureUsd) }}</td>
                              <td class="num" :class="pos.unrealizedPnlUsd >= 0 ? 'is-up' : 'is-down'">{{ fmtCompactUsd(pos.unrealizedPnlUsd, true) }} ({{ pos.roePct >= 0 ? '+' : '' }}{{ pos.roePct.toFixed(2) }}%)</td>
                              <td class="num" :class="pos.fundingUsd >= 0 ? 'is-up' : 'is-down'">{{ fmtCompactUsd(pos.fundingUsd, true) }}</td>
                              <td class="num">{{ pos.leverage }}x</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div v-if="(f.skipBreakdown?.length ?? 0) > 0" class="skip-diag-panel">
                      <div class="panel-subhead"><span>{{ isZh ? '跳过原因诊断' : 'Skip Diagnostics' }}</span></div>
                      <div class="skip-list">
                        <div v-for="sk in f.skipBreakdown" :key="sk.code" class="skip-row">
                          <span class="sk-code mono">{{ sk.code }}</span>
                          <span class="sk-desc">{{ skipCodeLabel(sk.code) }}</span>
                          <span class="sk-cnt mono tnum">×{{ sk.count }}</span>
                          <span class="is-faint mono tnum">{{ ago(sk.lastAt) }}</span>
                          <button v-if="skipActionKind(sk.code)" type="button" class="act-btn act-btn--accent" @click.stop="runSkipAction(f, sk.code)">
                            {{ skipActionKind(sk.code) === 'deposit' ? (isZh ? '去入金' : 'Deposit') : skipActionKind(sk.code) === 'resume' ? (isZh ? '恢复' : 'Resume') : skipActionKind(sk.code) === 'inspect' ? (isZh ? '查看' : 'Inspect') : (isZh ? '调参' : 'Adjust') }}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div class="tape-head">
                      <div class="tape-meta">
                        <span>{{ isZh ? '执行日志' : 'Execution Log' }}</span>
                        <span class="mono tnum is-faint">({{ f.copyTrades.length }})</span>
                        <span v-if="(f.totalFeesUsd ?? f.feesUsd) != null" class="tape-stat mono tnum">{{ isZh ? '手续费' : 'Fees' }} {{ fmtCompactUsd(f.totalFeesUsd ?? f.feesUsd) }}</span>
                        <span v-if="f.fundingUsd != null && Number(f.fundingUsd) !== 0" class="tape-stat mono tnum">{{ isZh ? '资金费' : 'Funding' }} {{ fmtCompactUsd(f.fundingUsd, true) }}</span>
                      </div>
                      <div class="tape-filters">
                        <button type="button" class="tf-btn" :class="{ active: (tapeFilter[f.id] ?? 'all') === 'all' }" @click="tapeFilter[f.id] = 'all'">{{ isZh ? '全部' : 'All' }}</button>
                        <button type="button" class="tf-btn" :class="{ active: tapeFilter[f.id] === 'important' }" @click="tapeFilter[f.id] = 'important'">{{ isZh ? '仅成交/异常' : 'Fills & Errors' }}</button>
                      </div>
                    </div>

                    <div v-if="visibleSignals(f).length === 0" class="tape-empty">{{ f.copyTrades.length === 0 ? (isZh ? '暂无信号 — 领头人下一次开仓或调仓时将自动同步。' : 'No signals yet.') : (isZh ? '暂无成交或异常记录。' : 'No fills or errors.') }}</div>
                    <div v-else class="tape-list">
                      <div v-for="c in visibleSignals(f).slice(0, 20)" :key="c.id" class="tape-line">
                        <span class="tl-side" :class="c.side === 'long' ? 'is-up' : 'is-down'">{{ c.side === 'long' ? (isZh ? '多' : 'L') : (isZh ? '空' : 'S') }}</span>
                        <span class="tl-coin mono">{{ c.coin }}</span>
                        <span class="tl-act">{{ changeLabel(c.triggerType) }}</span>
                        <span class="tl-badge" :class="copyStatus(c).cls">{{ copyStatus(c).label }}</span>
                        <span class="tl-desc">
                          <template v-if="c.orderActionStatus !== 'ok'">{{ friendlyReason(c) }}</template>
                          <template v-else><span class="mono tnum">{{ copyProof(c) }}</span><span v-if="c.fillPrice" class="is-faint mono tnum"> · @ {{ fmtUsd(c.fillPrice) }} · {{ duration(c) }}</span></template>
                        </span>
                        <span class="tl-time mono tnum">{{ ago(c.triggeredAt) }}</span>
                      </div>
                    </div>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>

    <p v-if="error" class="desk-err">{{ error }}</p>

    <el-dialog :model-value="!!editing" :title="t('followEditTitle')" width="94%" style="max-width: 440px" @update:model-value="(v: boolean) => { if (!v) editing = null }">
      <div class="edit-form">
        <p v-if="editing?.riskConfigAvailable === false">{{ isZh ? '原配置无法恢复。请逐项核对下方新参数，确认后将恢复真实跟单。' : 'Previous settings are unavailable. Review every new limit before authorizing live copying.' }}</p>
        <div class="ef-row"><label>{{ isZh ? '资产范围' : 'Asset Scope' }}</label><div class="ef-ctrl"><button type="button" class="tf-btn" :class="{ active: editAssetScope === 'all' }" @click="editAssetScope = 'all'">ALL</button><button type="button" class="tf-btn" :class="{ active: editAssetScope === 'hip3_rwa' }" @click="editAssetScope = 'hip3_rwa'">STOCKS & OIL</button></div></div>
        <div class="ef-row"><label>{{ isZh ? '下单模式' : 'Sizing Mode' }}</label><div class="ef-ctrl"><button type="button" class="tf-btn" :class="{ active: editSizingMode === 'fixed_notional' }" @click="editSizingMode = 'fixed_notional'">FIXED $</button><button type="button" class="tf-btn" :class="{ active: editSizingMode === 'proportional' }" @click="editSizingMode = 'proportional'">RATIO %</button></div></div>
        <template v-if="editSizingMode === 'fixed_notional'">
          <div class="ef-row"><label>{{ isZh ? '单笔固定金额' : 'Fixed Order' }}</label><div class="ef-ctrl"><el-input-number v-model="editFixedOrderUsd" :min="10" :max="50000" :step="10" size="small" /><span class="mono">$</span></div></div>
          <div class="ef-row"><label>{{ isZh ? '最多持仓数' : 'Max Open Pos' }}</label><div class="ef-ctrl"><el-input-number v-model="editMaxOpenPositions" :min="1" :max="20" size="small" /></div></div>
        </template>
        <div v-else class="ef-row"><label>{{ isZh ? '跟单比例' : 'Copy Ratio' }}</label><div class="ef-ctrl"><el-input-number v-model="editRatio" :min="1" :max="100" size="small" /><span class="mono">%</span></div></div>
        <div class="ef-row"><label>{{ isZh ? '最大杠杆' : 'Max Leverage' }}</label><div class="ef-ctrl"><el-input-number v-model="editLeverage" :min="1" :max="20" size="small" /><span class="mono">x</span></div></div>
        <div class="ef-row"><label>{{ isZh ? '价格波动止损 (%)' : 'Price-Move SL (%)' }}</label><div class="ef-ctrl"><el-input-number v-model="editStopLoss" :min="0.5" :max="50" :step="0.5" size="small" /><span class="mono">%</span></div></div>

        <div v-if="editSlGuard.exceedsLiquidationBuffer" class="edit-sl-danger">
          <span>{{ isZh ? `止损 ${editStopLoss}% × ${editLeverage}x = -${editSlGuard.marginRoeLossPct}% > 70% 上限` : `SL ${editStopLoss}% × ${editLeverage}x = -${editSlGuard.marginRoeLossPct}% > 70% cap` }}</span>
          <button type="button" class="act-btn act-btn--danger" @click="editStopLoss = editSlGuard.maxSafeStopLossPct">{{ isZh ? `设为 ${editSlGuard.maxSafeStopLossPct}%` : `Set ${editSlGuard.maxSafeStopLossPct}%` }}</button>
        </div>

        <div class="ef-divider">{{ isZh ? '资金保护护栏' : 'Capital Protection Guardrails' }}</div>
        <div class="ef-row"><label>{{ isZh ? '止盈线 (% · 可选)' : 'Take-Profit %' }}</label><div class="ef-ctrl"><el-input-number v-model="editTakeProfit" :min="1" :max="500" :step="1" size="small" :placeholder="isZh ? '不限' : 'None'" /><span class="mono">%</span></div></div>
        <div class="ef-row"><label>{{ isZh ? '单日最大亏损 ($ · 可选)' : 'Max Daily Loss $' }}</label><div class="ef-ctrl"><el-input-number v-model="editMaxDailyLossUsd" :min="5" :max="100000" :step="10" size="small" :placeholder="isZh ? '不限' : 'None'" /><span class="mono">$</span></div></div>
        <div class="ef-row"><label>{{ isZh ? '防追高偏离上限 (%)' : 'Anti-Chase Drift (%)' }}</label><div class="ef-ctrl"><el-input-number v-model="editMaxEntryDriftPct" :min="0.2" :max="10" :step="0.5" :precision="1" size="small" /><span class="mono">%</span></div></div>
        <div class="ef-row"><label>{{ isZh ? '止损后冷却 (分钟)' : 'Post-SL Cooldown (m)' }}</label><div class="ef-ctrl"><el-input-number v-model="editSlCooldownMinutes" :min="0" :max="1440" :step="15" size="small" /><span class="mono">m</span></div></div>
        <div class="ef-row"><label>{{ isZh ? '带单漂移自动暂停' : 'Auto-Pause on Drift' }}</label><div class="ef-ctrl"><el-switch v-model="editAutoPauseOnLeadDrift" size="small" /></div></div>

        <div class="edit-risk-preview">
          <div class="erp-head">
            <span class="erp-title">{{ isZh ? '风控预演' : 'Risk Preview' }}</span>
            <span v-if="editSlGuard.exceedsLiquidationBuffer" class="erp-badge is-down mono">EXCEEDS 70% CAP</span>
            <span v-else class="erp-badge is-ok mono">SL -{{ editStopLoss }}% · ROE -{{ editSlGuard.marginRoeLossPct }}%</span>
          </div>
          <div class="erp-grid mono tnum">
            <div><span>EST. ROE LOSS</span><b :class="editSlGuard.exceedsLiquidationBuffer ? 'is-down' : ''">-{{ editSlGuard.marginRoeLossPct }}%</b></div>
            <div v-if="editEstMaxLossPerTrade != null"><span>MAX LOSS / TRADE</span><b class="is-down">-{{ fmtCompactUsd(editEstMaxLossPerTrade) }}</b></div>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button size="small" @click="editing = null">{{ t('cancel') }}</el-button>
        <el-button size="small" type="primary" :disabled="editSlGuard.exceedsLiquidationBuffer" @click="saveEdit">{{ editing?.riskConfigAvailable === false ? (isZh ? '授权并恢复真实跟单' : 'Authorize live copy trading') : t('save') }}</el-button>
      </template>
    </el-dialog>

    <ShareCardModal v-model="shareModalOpen" :payload="sharePayload" filename="hypercoco-copy-performance.png" />
    <TraderNoteModal v-model:open="noteModal.open" :address="noteModal.address" :default-label="noteModal.defaultLabel" :is-zh="isZh" />
  </div>
</template>

<style scoped lang="scss">
.copy-desk { display: flex; flex-direction: column; font-family: var(--hc-font-ui); color: var(--hc-ink); }
.mono { font-family: var(--hc-font-mono); }
.tnum { font-variant-numeric: tabular-nums; }
.is-up { color: var(--hc-up); } .is-down { color: var(--hc-down); } .is-warn { color: var(--hc-warn); } .is-accent { color: var(--hc-accent); } .is-muted { color: var(--hc-muted); } .is-faint { color: var(--hc-faint); }
.desk-empty { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 24px 4px; border-bottom: 1px solid var(--hc-line); color: var(--hc-muted); font-size: 13px; }
.desk-err { color: var(--hc-down); font-size: 12.5px; padding: 12px 0; margin: 0; }
.my-kpi-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-bottom: 1px solid var(--hc-line); }
.kpi-item { display: flex; flex-direction: column; gap: 4px; padding: 12px 16px; border-right: 1px solid var(--hc-line); &:first-child { padding-left: 0; } &:last-child { border-right: none; padding-right: 0; } }
.kpi-k { font-size: 11.5px; font-weight: 500; color: var(--hc-faint); }
.kpi-v { display: flex; align-items: baseline; gap: 4px; font-size: 16px; font-weight: 600; color: var(--hc-ink); }
.kpi-sub { font-size: 12px; font-weight: 400; color: var(--hc-faint); }
.kpi-lbl { font-size: 11px; font-weight: 400; color: var(--hc-muted); margin-right: 2px; }
.kpi-sep { color: var(--hc-line-strong); margin: 0 2px; }
.kpi-detail, .cell-sub { font-size: 11px; margin-top: 2px; }

.desk-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--hc-line); flex-wrap: wrap; }
.status-pills, .desk-hint-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.pill-btn { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border: 1px solid transparent; border-radius: 3px; background: transparent; color: var(--hc-muted); font-size: 12.5px; font-weight: 500; cursor: pointer; span { font-size: 11px; color: var(--hc-faint); } &:hover { color: var(--hc-ink); background: var(--hc-hover); } &.active { color: var(--hc-ink); font-weight: 600; background: var(--hc-surface-2); border-color: var(--hc-line-strong); span { color: var(--hc-accent); } } }
.ws-sync-badge { display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 2px; background: var(--hc-up-soft); color: var(--hc-up); font-size: 11px; font-weight: 600; }
.ws-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--hc-up); }
.scope-badge { margin-right: 4px; font-size: 11px; }
.desk-hint { font-size: 12px; color: var(--hc-faint); }

.sizing-tip, .tg-alert-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 8px 12px; margin-top: 8px; border: 1px solid var(--hc-line); border-left: 2px solid var(--hc-accent); border-radius: 3px; background: var(--hc-surface-2); color: var(--hc-muted); font-size: 12px; }
.sizing-tip { border-left-color: var(--hc-warn); }
.sizing-tip-body, .tg-alert-main { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 200px; }
.tip-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-warn); flex-shrink: 0; }
.tg-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-accent); flex-shrink: 0; }
.tg-alert-actions { display: inline-flex; gap: 6px; }
.tg-link-anchor { display: inline-flex; align-items: center; text-decoration: none; }

.desk-table-wrap { width: 100%; overflow-x: auto; }
.desk-table { width: 100%; border-collapse: collapse; font-size: 13px; thead th { padding: 10px; text-align: left; font-size: 11.5px; font-weight: 500; color: var(--hc-faint); border-bottom: 1px solid var(--hc-line); white-space: nowrap; } tbody td { padding: 11px 10px; border-bottom: 1px solid var(--hc-line); vertical-align: middle; } }
.col-num, .col-act { text-align: right !important; white-space: nowrap; }
.follow-row { cursor: pointer; &:hover { background: var(--hc-hover); } &.is-expanded { background: var(--hc-surface-2); } &.is-ended { opacity: 0.72; } }
.st-wrap { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; white-space: nowrap; }
.st-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-faint); }
.st-up { color: var(--hc-up); .st-dot { background: var(--hc-up); } }
.st-warn { color: var(--hc-warn); .st-dot { background: var(--hc-warn); } }
.st-down { color: var(--hc-down); .st-dot { background: var(--hc-down); } }
.st-muted { color: var(--hc-muted); }
.lead-main { display: flex; align-items: center; gap: 5px; }
.addr-link { display: inline-flex; align-items: center; gap: 3px; padding: 0; border: none; background: transparent; font-size: 12.5px; font-weight: 600; color: var(--hc-ink); cursor: pointer; &:hover { color: var(--hc-accent); } }
.addr-arr { font-size: 10px; color: var(--hc-faint); }
.poll-main { font-size: 12px; } .poll-sub { font-size: 10.5px; margin-top: 2px; }
.ico-copy { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border: none; background: transparent; color: var(--hc-faint); cursor: pointer; svg { width: 12px; height: 12px; } &:hover { color: var(--hc-accent); } }
.lead-sub { font-size: 11.5px; color: var(--hc-muted); margin-top: 2px; white-space: nowrap; }
.cfg-main { font-size: 12.5px; white-space: nowrap; } .cfg-sep { color: var(--hc-line-strong); margin: 0 4px; }
.sig-toggle { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border: 1px solid var(--hc-line); border-radius: 3px; background: transparent; font-size: 11.5px; color: var(--hc-muted); cursor: pointer; white-space: nowrap; &:hover { border-color: var(--hc-line-strong); color: var(--hc-ink); } }
.chev { font-size: 10px; color: var(--hc-faint); transition: transform 140ms ease; &.open { transform: rotate(180deg); } }
.act-group { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; }
.act-btn { height: 26px; padding: 0 10px; border: 1px solid var(--hc-line-strong); border-radius: 3px; background: transparent; color: var(--hc-ink); font-size: 12px; font-weight: 500; cursor: pointer; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } &--accent { border-color: var(--hc-accent); color: var(--hc-accent); } &--danger { border-color: var(--hc-down); color: var(--hc-down); } }
.act-more { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border: 1px solid var(--hc-line); border-radius: 3px; background: transparent; color: var(--hc-muted); font-size: 13px; font-weight: 700; cursor: pointer; }

.alert-row td, .detail-row td { padding: 0 !important; border-bottom: 1px solid var(--hc-line); }
.detail-row td { background: var(--hc-surface-2); border-bottom-color: var(--hc-line-strong); }
.close-banner, .autopause-banner { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 12px; border-left: 3px solid var(--hc-warn); background: rgba(245, 158, 11, 0.08); font-size: 12px; &.blocked, &.failed { border-left-color: var(--hc-down); color: var(--hc-down); } }
.cb-main, .ap-main, .ap-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ap-pill { padding: 1px 6px; border-radius: 2px; font-size: 10px; font-weight: 700; color: var(--hc-warn); background: rgba(245, 158, 11, 0.16); }
.ap-health { font-size: 11px; color: var(--hc-muted); }

.tape-drawer { padding: 12px 16px 14px; display: flex; flex-direction: column; gap: 12px; }
.risk-guard-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 14px; padding: 8px 12px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg); }
.rg-metrics, .rg-warns { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; font-size: 11.5px; color: var(--hc-muted); b { color: var(--hc-ink); } }
.rg-health { font-weight: 700; padding: 2px 6px; border-radius: var(--hc-radius); font-size: 10.5px; &.is-healthy { color: var(--hc-up); background: rgba(16, 185, 129, 0.12); } &.is-warning { color: var(--hc-warn); background: rgba(245, 158, 11, 0.14); } &.is-at_risk, &.is-degraded { color: var(--hc-down); background: rgba(239, 68, 68, 0.14); } }
.rg-warn-pill { font-size: 10.5px; padding: 2px 6px; border-radius: var(--hc-radius); color: var(--hc-warn); border: 1px solid rgba(245, 158, 11, 0.35); background: rgba(245, 158, 11, 0.1); }
.open-pos-panel, .skip-diag-panel, .skip-list, .tape-list { display: flex; flex-direction: column; gap: 6px; }
.panel-subhead { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; }
.pos-empty, .tape-empty { font-size: 12px; color: var(--hc-faint); padding: 4px 0; }
.pos-table-wrap { overflow-x: auto; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg); }
.pos-table { width: 100%; border-collapse: collapse; font-size: 11.5px; th, td { padding: 6px 10px; text-align: left; border-bottom: 1px solid var(--hc-line); white-space: nowrap; } th { font-size: 10.5px; font-weight: 600; color: var(--hc-faint); } tbody tr:last-child td { border-bottom: none; } .num { text-align: right; } }
.coin-link { border: none; background: transparent; padding: 0; color: var(--hc-ink); font-weight: 600; cursor: pointer; &:hover { color: var(--hc-accent); } }
.skip-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 6px 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg); font-size: 12px; }
.sk-code { font-size: 11px; font-weight: 600; color: var(--hc-warn); } .sk-desc { flex: 1; min-width: 160px; color: var(--hc-muted); } .sk-cnt { font-weight: 600; }
.tape-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.tape-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; }
.tape-stat { font-size: 11.5px; font-weight: 400; color: var(--hc-muted); margin-left: 6px; }
.tape-filters { display: flex; gap: 4px; }
.tf-btn { height: 24px; padding: 0 8px; border: 1px solid var(--hc-line); border-radius: 3px; background: transparent; color: var(--hc-muted); font-size: 11.5px; cursor: pointer; &.active { border-color: var(--hc-accent); color: var(--hc-accent); font-weight: 500; } }
.tape-line { display: flex; align-items: center; gap: 10px; padding: 6px 0; border-top: 1px solid var(--hc-line); font-size: 12px; }
.tl-side { width: 18px; font-weight: 600; flex-shrink: 0; } .tl-coin { min-width: 72px; font-weight: 600; flex-shrink: 0; } .tl-act { min-width: 44px; color: var(--hc-muted); flex-shrink: 0; }
.tl-badge { font-size: 11px; font-weight: 600; min-width: 46px; flex-shrink: 0; &.ok { color: var(--hc-up); } &.skipped { color: var(--hc-muted); } &.failed { color: var(--hc-down); } &.pending { color: var(--hc-warn); } }
.tl-desc { flex: 1; min-width: 0; color: var(--hc-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tl-time { font-size: 11px; color: var(--hc-faint); flex-shrink: 0; }

.edit-form { display: flex; flex-direction: column; gap: 12px; }
.ef-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 13px; }
.ef-ctrl { display: flex; align-items: center; gap: 6px; }
.ef-divider { margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--hc-line); font-size: 11px; font-weight: 600; color: var(--hc-muted); text-transform: uppercase; }
.edit-sl-danger { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 7px 9px; border: 1px solid var(--hc-down); border-radius: 3px; background: rgba(239, 68, 68, 0.08); color: var(--hc-down); font-size: 11.5px; }
.edit-risk-preview { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg-soft); }
.erp-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.erp-title { font-size: 11px; font-weight: 700; text-transform: uppercase; color: var(--hc-muted); }
.erp-badge { font-size: 11px; font-weight: 600; padding: 2px 6px; border-radius: var(--hc-radius); &.is-ok { color: var(--hc-up); background: rgba(16, 185, 129, 0.1); } &.is-down { color: var(--hc-down); background: rgba(239, 68, 68, 0.12); } }
.erp-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; font-size: 12px; > div { display: flex; flex-direction: column; gap: 2px; span { font-size: 10px; color: var(--hc-faint); } b { font-size: 13px; } } }
@media (max-width: 900px) { .my-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); } .kpi-item { padding: 10px; border-bottom: 1px solid var(--hc-line); &:nth-child(odd) { padding-left: 0; } &:nth-child(even) { border-right: none; padding-right: 0; } &:nth-child(n+3) { border-bottom: none; } } .desk-hint, .col-poll { display: none; } .tl-desc { white-space: normal; } }
</style>
