import type { LeaderboardWallet, LeadTraderProfile } from '@/hooks/useLeaderboard'
import { lookupKol, type KolEntry } from './kolRegistry.ts'

export type RiskTier = 'LOW' | 'MED' | 'HIGH'
export type BiasDirection = 'long' | 'short' | 'neutral'
export type AgentPreset = 'rwa_alpha' | 'verified_leads' | 'copyable_alpha' | 'steady_alpha' | 'kol' | 'ai_pick' | 'steady' | 'momentum' | 'whale' | 'long' | 'short' | 'all'
export type TraderSortKey =
  | 'rwaAlphaScore'
  | 'rwaVolumeSharePct'
  | 'copyableAlphaScore'
  | 'followerSimRoi30dPct'
  | 'steadyAlphaScore'
  | 'agentScore'
  | 'pnlMonth'
  | 'pnlWeek'
  | 'pnlDay'
  | 'pnlAllTime'
  | 'roi30dPct'
  | 'perpEquity'
  | 'effectiveLeverage'
  | 'volumeAllTime'

export type TraderFlag = 'HFT_MM' | 'IDLE'

export interface RoiWindowBar {
  window: '24H' | '7D' | '30D'
  roiPct: number | null
  heightPct: number
  tone: 'up' | 'down' | 'flat' | 'missing'
}

export interface ScoredTrader {
  raw: LeaderboardWallet
  address: string
  shortAddress: string
  cohort: string | null
  cohortLabel: string
  htRank: number | null
  ageDays: number | null
  perpEquity: number
  openValue: number
  effectiveLeverage: number | null
  pnlDay: number
  pnlWeek: number
  pnlMonth: number
  pnlAllTime: number
  pnlPercentAllTime: number | null
  roi24hPct: number | null
  roi30dPct: number
  roi7dPct: number
  roiWindowBars: RoiWindowBar[]
  volumeAllTime: number
  bias: number
  biasDirection: BiasDirection
  biasLongPct: number
  agentScore: number
  steadyAlphaScore: number
  copyableAlphaScore: number
  copyable: boolean
  excludeReasons: string[]
  avgHoldMinutes: number | null
  profitFactor30d: number | null
  followerSimRoi30dPct: number | null
  followerSimWinRatePct: number | null
  followerSimTrades30d: number | null
  maxDrawdown30d: number | null
  singleTradeOutlier: number | null
  dataStaleHours: number | null
  /** v3.0 HIP-3 RWA fields + Lead Trader profile */
  isRwaSpecialist: boolean
  rwaAlphaScore: number
  rwaVolumeSharePct: number
  rwaSimRoi30dPct: number | null
  rwaTrades30d: number
  rwaPositionCount: number
  rwaTopCoins: string[]
  rwaSectors: string[]
  leadProfile: LeadTraderProfile | null
  /** v3.3 Boutique Steady-Profit & anti-gambler fields. */
  boutiqueEligible: boolean
  steadyGrade: 'S' | 'A+' | 'A' | 'B'
  steadyHighlights: string[]
  sharpeRatio: number | null
  tradesPerDay: number | null
  lastActiveAt: string | null
  positionCount: number | null
  kol: KolEntry | null
  flags: TraderFlag[]
  riskTier: RiskTier
  multiTfStreak: boolean
  tags: string[]
}

export interface DeskTelemetry {
  totalCount: number
  aiQualifiedCount: number
  totalEquityUsd: number
  totalOpenValueUsd: number
  combinedPnlDayUsd: number
  combinedPnlMonthUsd: number
  avgRoi30dPct: number
  longBiasSharePct: number
  shortBiasSharePct: number
}

const COHORT_LABELS: Record<string, string> = {
  money_printer: 'Money Printer',
  smart_money: 'Smart Money',
  grinder: 'Grinder',
  humble_earner: 'Earner',
  leviathan: 'Leviathan',
  tidal_whale: 'Tidal Whale',
  whale: 'Whale',
  small_whale: 'Small Whale',
  apex_predator: 'Apex',
  dolphin: 'Dolphin',
  fish: 'Fish',
  shrimp: 'Shrimp',
}

const POSITIVE_COHORTS = new Set(['money_printer', 'smart_money', 'grinder', 'humble_earner'])

function num(v: string | null | undefined): number {
  if (v == null || v === '') return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr || '—'
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

export function formatCompactUsd(v: number, signed = false): string {
  if (!Number.isFinite(v)) return '—'
  const sign = signed ? (v > 0 ? '+' : v < 0 ? '-' : '') : v < 0 ? '-' : ''
  const abs = Math.abs(v)
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`
  return `${sign}$${abs.toFixed(abs >= 100 ? 0 : 2)}`
}

export function formatSignedPct(v: number | null, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const sign = v > 0 ? '+' : ''
  return `${sign}${v.toFixed(digits)}%`
}

/**
 * Build real multi-window ROI mini-bars (24H / 7D / 30D) strictly from actual Hyperliquid window ROIs.
 * Zero interpolation, zero fabricated intermediate points.
 */
export function buildRoiWindowBars(input: {
  roi24hPct: number | null
  roi7dPct: number | null
  roi30dPct: number | null
}): RoiWindowBar[] {
  const entries: Array<{ window: '24H' | '7D' | '30D'; roiPct: number | null }> = [
    { window: '24H', roiPct: input.roi24hPct != null && Number.isFinite(input.roi24hPct) ? input.roi24hPct : null },
    { window: '7D', roiPct: input.roi7dPct != null && Number.isFinite(input.roi7dPct) ? input.roi7dPct : null },
    { window: '30D', roiPct: input.roi30dPct != null && Number.isFinite(input.roi30dPct) ? input.roi30dPct : null },
  ]
  const absValues = entries
    .map((e) => (e.roiPct != null ? Math.abs(e.roiPct) : 0))
    .filter((v) => v > 0)
  const scale = Math.max(5, ...absValues)

  return entries.map(({ window, roiPct }) => {
    if (roiPct == null) {
      return { window, roiPct: null, heightPct: 0, tone: 'missing' }
    }
    if (Math.abs(roiPct) < 0.05) {
      return { window, roiPct, heightPct: 0, tone: 'flat' }
    }
    const heightPct = Math.round(clamp((Math.abs(roiPct) / scale) * 100, 16, 100))
    return {
      window,
      roiPct,
      heightPct,
      tone: roiPct > 0 ? 'up' : 'down',
    }
  })
}

function optNum(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** Normalize drawdown (decimal 0.065 or percentage 6.5) to percentage points [0..100+]. */
export function normalizeDdPct(v: unknown): number | null {
  const n = optNum(v)
  if (n == null) return null
  const abs = Math.abs(n)
  return abs > 0 && abs <= 1 ? abs * 100 : abs
}

/** Deterministic client-side fallback while the backend steadyAlpha feed is warming. */
export function computeSteadyAlpha(input: {
  agentScore: number
  perpEquity: number
  openValue: number
  pnlDay: number
  pnlWeek: number
  pnlMonth: number
  sharpeRatio: number | null
  tradesPerDay: number | null
  lastActiveAt: string | null
  positionCount: number | null
  kol: KolEntry | null
  nowMs: number
}): { score: number; flags: TraderFlag[] } {
  const flags: TraderFlag[] = []
  const hoursIdle = input.lastActiveAt
    ? Math.max(0, (input.nowMs - new Date(input.lastActiveAt).getTime()) / 3_600_000)
    : null

  const isMm =
    !!input.kol?.isInstitutionalMm ||
    (input.positionCount != null && input.positionCount >= 50) ||
    (input.tradesPerDay != null && input.tradesPerDay > 50)
  const isIdle =
    input.perpEquity <= 0 ||
    (hoursIdle != null && hoursIdle > 24 * 7) ||
    (hoursIdle == null && input.openValue <= 0 && input.pnlDay === 0 && input.pnlWeek === 0)
  if (isMm) flags.push('HFT_MM')
  if (isIdle) flags.push('IDLE')

  // Activity (0-20): active within 48h and 0.5-12 trades/day is the 熬鹰 sweet spot.
  let activity = 8
  if (hoursIdle != null) activity = hoursIdle <= 48 ? 14 : hoursIdle <= 24 * 7 ? 7 : 0
  else if (input.pnlDay !== 0 || input.openValue > 0) activity = 12
  const f = input.tradesPerDay
  if (f != null) activity += f >= 0.5 && f <= 12 ? 6 : f > 50 ? -8 : 0

  // Concentration (0-10): 1-10 positions copy cleanly with small balances.
  const n = input.positionCount
  const concentration = n == null ? 4 : n === 0 ? 0 : n <= 5 ? 10 : n <= 10 ? 7 : n <= 20 ? 3 : 0

  const sharpe = input.sharpeRatio == null ? 0 : clamp(input.sharpeRatio, -2, 5) * 2 // -4..10

  let score = input.agentScore * 0.6 + activity + concentration + sharpe
  if (input.kol && input.kol.tier === 'A') score += 4
  if (isIdle) score *= 0.5
  if (isMm) score *= 0.4
  return { score: Math.round(clamp(score, 0, 99)), flags }
}

export function scoreWallet(w: LeaderboardWallet, nowMs = Date.now()): ScoredTrader {
  const perpEquity = Math.max(0, num(w.perpEquity))
  const openValue = Math.max(0, num(w.openValue))
  const pnlDay = num(w.pnlDay)
  const pnlWeek = num(w.pnlWeek)
  const pnlMonth = num(w.pnlMonth)
  const pnlAllTime = num(w.pnlAllTime)
  const pnlPercentAllTime = w.pnlPercentAllTime != null && w.pnlPercentAllTime !== ''
    ? num(w.pnlPercentAllTime)
    : null
  const volumeAllTime = Math.max(0, num(w.volumeAllTime))
  const bias = num(w.bias)

  const backendLev = w.effectiveLeverage !== undefined ? optNum(w.effectiveLeverage) : undefined
  const effectiveLeverage: number | null =
    backendLev !== undefined
      ? (backendLev != null && backendLev > 0 ? backendLev : null)
      : (perpEquity > 0 && openValue > 0 ? openValue / perpEquity : null)

  const base30d = Math.max(perpEquity - pnlMonth, perpEquity * 0.3, 1000)
  const roi30dPct = clamp((pnlMonth / base30d) * 100, -99.9, 9999)

  const base7d = Math.max(perpEquity - pnlWeek, perpEquity * 0.3, 1000)
  const roi7dPct = clamp((pnlWeek / base7d) * 100, -99.9, 9999)

  const base24h = Math.max(perpEquity - pnlDay, perpEquity * 0.3, 1000)
  const roi24hPct = w.pnlDay != null && w.pnlDay !== '' ? clamp((pnlDay / base24h) * 100, -99.9, 9999) : null

  const roiWindowBars = buildRoiWindowBars({
    roi24hPct,
    roi7dPct: w.pnlWeek != null && w.pnlWeek !== '' ? roi7dPct : null,
    roi30dPct: w.pnlMonth != null && w.pnlMonth !== '' ? roi30dPct : null,
  })

  const ageDays = w.walletAgeAt
    ? Math.max(0, Math.floor((nowMs - new Date(w.walletAgeAt).getTime()) / 86_400_000))
    : null

  const biasDirection: BiasDirection = bias > 0.15 ? 'long' : bias < -0.15 ? 'short' : 'neutral'
  // Map signed bias ratio into a 0..100 long share bar (0 = neutral 50%, +2+ = ~92% long, -2- = ~8% long)
  const biasLongPct = Math.round(clamp(50 + Math.tanh(bias * 0.65) * 46, 4, 96))

  const multiTfStreak = pnlDay > 0 && pnlWeek > 0 && pnlMonth > 0

  // 1. Multi-timeframe consistency (0-28)
  let consistencyPts = 0
  if (pnlAllTime > 0) consistencyPts += 8
  if (pnlMonth > 0) consistencyPts += 9
  if (pnlWeek > 0) consistencyPts += 6
  if (pnlDay > 0) consistencyPts += 5

  // 2. Profitability / ROI quality (0-28)
  let profitPts = 0
  if (roi30dPct > 0) {
    profitPts += clamp(Math.log10(1 + roi30dPct) * 8.5, 0, 18)
  } else {
    profitPts -= clamp(Math.abs(roi30dPct) * 0.25, 0, 10)
  }
  if (pnlPercentAllTime != null && pnlPercentAllTime > 0) {
    profitPts += clamp(Math.log10(1 + pnlPercentAllTime) * 4.5, 0, 10)
  }

  // 3. Risk & leverage discipline (0-20)
  let riskPts = 14
  if (effectiveLeverage == null || effectiveLeverage === 0) {
    riskPts = 10 // flat, leverage unknown / fewer live signals
  } else if (effectiveLeverage <= 3.5) {
    riskPts = 20
  } else if (effectiveLeverage <= 6) {
    riskPts = 15
  } else if (effectiveLeverage <= 10) {
    riskPts = 9
  } else {
    riskPts = 3
  }
  if (pnlMonth > 0 && pnlWeek < 0 && Math.abs(pnlWeek) > pnlMonth * 0.5) {
    riskPts = Math.max(0, riskPts - 5)
  }

  // 4. Capital scale / conviction (0-12)
  const scalePts = perpEquity > 0 ? clamp((Math.log10(Math.max(1000, perpEquity)) - 3) * 3, 0, 12) : 0

  // 5. Maturity & cohort quality (0-11)
  let maturityPts = 0
  if (ageDays != null) {
    if (ageDays >= 180) maturityPts += 6
    else if (ageDays >= 60) maturityPts += 4
    else if (ageDays >= 21) maturityPts += 2
  }
  if (w.cohort && POSITIVE_COHORTS.has(w.cohort)) maturityPts += 5
  else if (w.cohort) maturityPts += 2

  const agentScore = Math.round(clamp(consistencyPts + profitPts + riskPts + scalePts + maturityPts, 1, 99))

  let riskTier: RiskTier = 'MED'
  if (effectiveLeverage != null && effectiveLeverage <= 4 && pnlMonth > 0 && pnlAllTime > 0 && (ageDays == null || ageDays >= 21)) {
    riskTier = 'LOW'
  } else if ((effectiveLeverage != null && effectiveLeverage > 8) || pnlMonth < 0 || Math.abs(bias) > 3.5) {
    riskTier = 'HIGH'
  }

  const tags: string[] = []
  if (multiTfStreak) tags.push('3TF+')
  if (effectiveLeverage != null && effectiveLeverage > 0 && effectiveLeverage <= 3.5) tags.push('Low Lev')
  if (perpEquity >= 1_000_000) tags.push('Whale')
  if (tags.length < 2 && w.cohort && COHORT_LABELS[w.cohort]) {
    tags.push(COHORT_LABELS[w.cohort])
  }

  const kol = lookupKol(w.address)
  const sharpeRatio = optNum(w.sharpeRatio)
  const tradesPerDay = optNum(w.tradesPerDay)
  const lastActiveAt = w.lastActiveAt ?? null
  const positionCount = optNum(w.positionCount)
  const fallback = computeSteadyAlpha({
    agentScore, perpEquity, openValue, pnlDay, pnlWeek, pnlMonth,
    sharpeRatio, tradesPerDay, lastActiveAt, positionCount, kol, nowMs,
  })
  const backendScore = optNum(w.steadyAlphaScore)
  const steadyAlphaScore = backendScore != null ? Math.round(clamp(backendScore, 0, 99)) : fallback.score
  const flags = [...fallback.flags]
  if (w.isInstitutionalMm && !flags.includes('HFT_MM')) flags.push('HFT_MM')

  const avgHoldMinutes = optNum(w.avgHoldMinutes)
  const profitFactor30d = optNum(w.profitFactor30d)
  const followerSimRoi30dPct = optNum(w.followerSimRoi30dPct)
  const followerSimWinRatePct = optNum(w.followerSimWinRatePct)
  const followerSimTrades30d = optNum(w.followerSimTrades30d)
  const maxDrawdown30d = normalizeDdPct(w.maxDrawdown30d)
  const singleTradeOutlier = normalizeDdPct(w.singleTradeOutlier)
  const dataStaleHours = optNum(w.dataStaleHours)

  // Client-side 5-gate copyability fallback when backend hasn't populated `copyable`.
  const clientExclude: string[] = []
  if (flags.includes('HFT_MM') || (positionCount != null && positionCount > 15) || (tradesPerDay != null && tradesPerDay > 30)) {
    clientExclude.push('HFT_MM_BOT')
  }
  if (perpEquity < 10_000 || flags.includes('IDLE')) {
    clientExclude.push('DORMANT_OR_EMPTY')
  }
  if ((maxDrawdown30d != null && maxDrawdown30d > 35) || (effectiveLeverage != null && effectiveLeverage > 15)) {
    clientExclude.push('DEGEN_OR_LUCKY')
  }
  if (avgHoldMinutes != null && avgHoldMinutes < 15) {
    clientExclude.push('LATENCY_SCALPER')
  }
  if (perpEquity > 15_000_000 && openValue < perpEquity * 0.2 && tradesPerDay != null && tradesPerDay < 0.2) {
    clientExclude.push('SLOW_MEGA_WHALE')
  }
  const excludeReasons = Array.isArray(w.excludeReasons) ? w.excludeReasons : clientExclude
  const copyable = typeof w.copyable === 'boolean' ? w.copyable : clientExclude.length === 0
  const backendCopyScore = optNum(w.copyableAlphaScore)
  const copyableAlphaScore = backendCopyScore != null
    ? Math.round(clamp(backendCopyScore, 0, 99))
    : Math.round(clamp(copyable ? steadyAlphaScore : steadyAlphaScore * 0.45, 0, 99))

  const isRwaSpecialist = Boolean(w.isRwaSpecialist)
  const rwaVolumeSharePct = optNum(w.rwaVolumeSharePct) ?? 0
  const rwaSimRoi30dPct = optNum(w.rwaSimRoi30dPct)
  const rwaTrades30d = optNum(w.rwaTrades30d) ?? 0
  const rwaPositionCount = optNum(w.rwaPositionCount) ?? 0
  const rwaTopCoins = Array.isArray(w.rwaTopCoins) ? w.rwaTopCoins : []
  const rwaSectors = Array.isArray(w.rwaSectors) ? w.rwaSectors : []
  const leadProfile = w.leadProfile ?? null
  const backendRwaScore = optNum(w.rwaAlphaScore)
  const rwaAlphaScore = backendRwaScore != null
    ? Math.round(clamp(backendRwaScore, 0, 99))
    : Math.round(clamp(isRwaSpecialist ? Math.min(99, copyableAlphaScore + 5) : copyableAlphaScore, 0, 99))

  const ddVal = maxDrawdown30d ?? 99
  const srVal = sharpeRatio ?? 0
  const boutiqueEligible = typeof w.boutiqueEligible === 'boolean'
    ? w.boutiqueEligible
    : (
        copyable
        && !kol?.isInstitutionalMm
        && kol?.riskTier !== 'high'
        && w.kol?.riskTier !== 'high'
        && perpEquity >= 50_000
        && (effectiveLeverage == null || effectiveLeverage <= 8)
        && ddVal <= 25
        && srVal >= 2.0
        && pnlAllTime > 0
        && pnlMonth > 0
        && pnlWeek > 0
        && roi30dPct > 0
      )
  const steadyGrade: 'S' | 'A+' | 'A' | 'B' = w.steadyGrade ?? (
    srVal >= 5.0 && ddVal <= 15 && effectiveLeverage != null && effectiveLeverage <= 5 && multiTfStreak && boutiqueEligible
      ? 'S'
      : srVal >= 3.0 && ddVal <= 20 && effectiveLeverage != null && effectiveLeverage <= 6 && boutiqueEligible
        ? 'A+'
        : boutiqueEligible
          ? 'A'
          : 'B'
  )
  const clientHighlights: string[] = []
  if (ddVal <= 15) clientHighlights.push('LOW_DD')
  if (srVal >= 4.0) clientHighlights.push('HIGH_SHARPE')
  if (effectiveLeverage != null && effectiveLeverage > 0 && effectiveLeverage <= 3.5) clientHighlights.push('LOW_LEVERAGE')
  if (multiTfStreak) clientHighlights.push('MULTI_TF_PROFIT')
  if (kol || w.kolName) clientHighlights.push('VERIFIED_KOL')
  if (isRwaSpecialist) clientHighlights.push('STOCKS_SPECIALIST')
  const steadyHighlights = Array.isArray(w.steadyHighlights) && w.steadyHighlights.length > 0
    ? w.steadyHighlights
    : clientHighlights

  return {
    raw: w,
    address: w.address,
    shortAddress: shortAddr(w.address),
    cohort: w.cohort,
    cohortLabel: lookupKol(w.address)?.name || w.kolName || (w.cohort && COHORT_LABELS[w.cohort]) || 'Smart Money',
    htRank: w.htRank,
    ageDays,
    perpEquity,
    openValue,
    effectiveLeverage,
    pnlDay,
    pnlWeek,
    pnlMonth,
    pnlAllTime,
    pnlPercentAllTime,
    roi24hPct,
    roi30dPct,
    roi7dPct,
    roiWindowBars,
    volumeAllTime,
    bias,
    biasDirection,
    biasLongPct,
    agentScore,
    steadyAlphaScore,
    copyableAlphaScore,
    copyable,
    excludeReasons,
    avgHoldMinutes,
    profitFactor30d,
    followerSimRoi30dPct,
    followerSimWinRatePct,
    followerSimTrades30d,
    maxDrawdown30d,
    singleTradeOutlier,
    dataStaleHours,
    isRwaSpecialist,
    rwaAlphaScore,
    rwaVolumeSharePct,
    rwaSimRoi30dPct,
    rwaTrades30d,
    rwaPositionCount,
    rwaTopCoins,
    rwaSectors,
    leadProfile,
    boutiqueEligible,
    steadyGrade,
    steadyHighlights,
    sharpeRatio,
    tradesPerDay,
    lastActiveAt,
    positionCount,
    kol,
    flags,
    riskTier,
    multiTfStreak,
    tags: tags.slice(0, 2),
  }
}

export function filterAndSortTraders(
  traders: ScoredTrader[],
  opts: {
    preset: AgentPreset
    sortBy: TraderSortKey
    sortDir?: 'desc' | 'asc'
    search?: string
  },
): ScoredTrader[] {
  const q = (opts.search ?? '').trim().toLowerCase()
  const filtered = traders.filter((t) => {
    if (q) {
      const hit =
        t.address.toLowerCase().includes(q) ||
        t.cohortLabel.toLowerCase().includes(q) ||
        (t.leadProfile?.displayName ?? '').toLowerCase().includes(q) ||
        t.rwaTopCoins.some((c) => c.toLowerCase().includes(q)) ||
        (t.kol?.handle ?? '').toLowerCase().includes(q) ||
        (t.cohort ?? '').toLowerCase().includes(q)
      if (!hit) return false
    }
    switch (opts.preset) {
      case 'rwa_alpha':
        return t.copyable
      case 'verified_leads':
        return t.leadProfile != null
      case 'copyable_alpha':
        return t.copyable
      case 'steady_alpha':
        return t.flags.length === 0 && t.steadyAlphaScore >= 45 && t.perpEquity > 0
      case 'kol':
        return t.kol != null
      case 'ai_pick':
        return t.agentScore >= 60 && t.pnlMonth > 0 && (t.effectiveLeverage == null || t.effectiveLeverage <= 10)
      case 'steady':
        return t.riskTier === 'LOW' && t.pnlMonth > 0 && t.pnlAllTime > 0
      case 'momentum':
        return t.multiTfStreak
      case 'whale':
        return t.perpEquity >= 1_000_000
      case 'long':
        return t.biasDirection === 'long'
      case 'short':
        return t.biasDirection === 'short'
      case 'all':
      default:
        return true
    }
  })

  const dir = opts.sortDir === 'asc' ? 1 : -1
  return [...filtered].sort((a, b) => (((a[opts.sortBy] as number | null) ?? -Infinity) - ((b[opts.sortBy] as number | null) ?? -Infinity)) * dir)
}

export function computeDeskTelemetry(traders: ScoredTrader[]): DeskTelemetry {
  if (traders.length === 0) {
    return {
      totalCount: 0,
      aiQualifiedCount: 0,
      totalEquityUsd: 0,
      totalOpenValueUsd: 0,
      combinedPnlDayUsd: 0,
      combinedPnlMonthUsd: 0,
      avgRoi30dPct: 0,
      longBiasSharePct: 50,
      shortBiasSharePct: 50,
    }
  }
  let aiQualifiedCount = 0
  let totalEquityUsd = 0
  let totalOpenValueUsd = 0
  let combinedPnlDayUsd = 0
  let combinedPnlMonthUsd = 0
  let roiSum = 0
  let longCount = 0
  let shortCount = 0

  for (const t of traders) {
    if (t.agentScore >= 60 && t.pnlMonth > 0) aiQualifiedCount++
    totalEquityUsd += t.perpEquity
    totalOpenValueUsd += t.openValue
    combinedPnlDayUsd += t.pnlDay
    combinedPnlMonthUsd += t.pnlMonth
    roiSum += clamp(t.roi30dPct, -100, 500)
    if (t.biasDirection === 'long') longCount++
    else if (t.biasDirection === 'short') shortCount++
  }

  const directional = longCount + shortCount
  const longBiasSharePct = directional > 0 ? Math.round((longCount / directional) * 100) : 50
  return {
    totalCount: traders.length,
    aiQualifiedCount,
    totalEquityUsd,
    totalOpenValueUsd,
    combinedPnlDayUsd,
    combinedPnlMonthUsd,
    avgRoi30dPct: roiSum / traders.length,
    longBiasSharePct,
    shortBiasSharePct: 100 - longBiasSharePct,
  }
}
