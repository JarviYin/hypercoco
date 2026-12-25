import type { AssetScope, CopyTradeItem, FollowItem, FollowPortfolioSummary } from '@/hooks/useFollows'

export const SL_LIQUIDATION_BUFFER_CAP_PCT = 70

export const DEFAULT_GUARDRAILS = {
  maxEntryDriftPct: 1.5, // 1.5% -> 0.015 decimal
  slCooldownMinutes: 60,
  autoPauseOnLeadDrift: true,
} as const

export interface SlLeverageEvaluation {
  marginRoeLossPct: number
  exceedsLiquidationBuffer: boolean
  maxSafeStopLossPct: number
}

/**
 * Evaluate price-move stop-loss (%) against maxLeverage.
 * Matches backend hard cap: stopLossPct * maxLeverage <= 0.70 (70% margin ROE).
 */
export function evaluateSlLeverageGuard(stopLossPctPoints: number, maxLeverage: number): SlLeverageEvaluation {
  const sl = Number.isFinite(stopLossPctPoints) && stopLossPctPoints > 0 ? stopLossPctPoints : 0
  const lev = Number.isFinite(maxLeverage) && maxLeverage > 0 ? maxLeverage : 1
  const marginRoeLossPct = Number((sl * lev).toFixed(2))
  const exceedsLiquidationBuffer = Number((sl * lev).toFixed(4)) > SL_LIQUIDATION_BUFFER_CAP_PCT
  const maxSafeStopLossPct = Math.max(0.5, Math.floor((SL_LIQUIDATION_BUFFER_CAP_PCT / lev) * 10) / 10)
  return {
    marginRoeLossPct,
    exceedsLiquidationBuffer,
    maxSafeStopLossPct,
  }
}

/**
 * Estimated USD loss on a single trade when price moves adversely by stopLossPctPoints (%).
 */
export function estimateMaxLossPerTradeUsd(orderNotionalUsd: number, stopLossPctPoints: number): number {
  if (!Number.isFinite(orderNotionalUsd) || orderNotionalUsd <= 0) return 0
  if (!Number.isFinite(stopLossPctPoints) || stopLossPctPoints <= 0) return 0
  return Number(((orderNotionalUsd * stopLossPctPoints) / 100).toFixed(2))
}

/**
 * Auto-default assetScope to 'all' unless the trader exclusively trades HIP-3 RWA (xyz:) symbols.
 */
export function resolveDefaultAssetScope(
  trader: {
    isRwaSpecialist?: boolean | null
    rwaVolumeSharePct?: number | null
    rwaTopCoins?: string[] | null
  } | null | undefined,
  livePositions?: Array<{ coin: string }> | null,
): AssetScope {
  if (Array.isArray(livePositions) && livePositions.length > 0) {
    const allXyz = livePositions.every((p) => typeof p.coin === 'string' && p.coin.toLowerCase().startsWith('xyz:'))
    return allXyz ? 'hip3_rwa' : 'all'
  }
  if (!trader) return 'all'
  const share = Number(trader.rwaVolumeSharePct ?? 0)
  if (trader.isRwaSpecialist && Number.isFinite(share) && share >= 95) {
    return 'hip3_rwa'
  }
  return 'all'
}

/**
 * Recommend switching from Proportional to Fixed Order USD when leadEquity / followerEquity > 50
 * to prevent < $10 Hyperliquid min-notional skips.
 */
export function shouldRecommendFixedMode(
  leadEquityUsd: number | null | undefined,
  followerEquityUsd: number | null | undefined,
  sizingMode: 'fixed_notional' | 'proportional',
): { recommend: boolean; multiple: number | null } {
  if (sizingMode !== 'proportional') return { recommend: false, multiple: null }
  const lead = Number(leadEquityUsd ?? 0)
  const follower = Number(followerEquityUsd ?? 0)
  if (!Number.isFinite(lead) || !Number.isFinite(follower) || lead <= 0 || follower <= 0) {
    return { recommend: false, multiple: null }
  }
  const multiple = lead / follower
  return {
    recommend: multiple > 50,
    multiple: Math.round(multiple),
  }
}

/**
 * Honest Boutique Steady filter: NEVER falls back to non-boutique traders when 0 match.
 */
export function applyBoutiqueFilter<T extends { boutiqueEligible: boolean }>(
  traders: T[],
  boutiqueMode: boolean,
): T[] {
  if (!boutiqueMode) return traders
  return traders.filter((t) => t.boutiqueEligible)
}

export const REASON_TRANSLATIONS: Record<string, { zh: string; en: string }> = {
  SCOPE_RWA_ONLY: {
    zh: '资产范围过滤（当前仅跟美股·原油·黄金），已跳过该标的',
    en: 'Filtered by asset scope (US Stocks, Oil & Gold only)',
  },
  MAX_OPEN_POSITIONS_REACHED: {
    zh: '已达最大同时持仓数上限，跳过新开仓',
    en: 'Max open positions limit reached — skipped new entry',
  },
  ENTRY_PRICE_DRIFT_EXCEEDED: {
    zh: '入场价偏离超过防追高上限，已跳过',
    en: 'Entry price drifted past anti-chase cap — skipped',
  },
  SL_COOLDOWN_ACTIVE: {
    zh: '处于止损冷却保护期，暂不重复开仓该标的',
    en: 'Post-SL cooldown active — skipping re-entry on this coin',
  },
  DAILY_LOSS_LIMIT_REACHED: {
    zh: '触发 24 小时日亏损熔断上限，已自动暂停新开仓',
    en: '24h daily loss limit reached — new opens auto-paused',
  },
  LEAD_STYLE_DRIFT_PAUSED: {
    zh: '带单员风格漂移（回撤/杠杆/数据延迟超标），已自动暂停新开仓',
    en: 'Lead style drift detected (drawdown/leverage/stale data) — auto-paused',
  },
  POSITION_OWNERSHIP_DRIFT: {
    zh: '检测到手动持仓变动导致归属偏差，已跳过以保护仓位',
    en: 'Position ownership drift detected — skipped to protect account',
  },
  STOP_LOSS_TRIGGERED: {
    zh: '触发主动止损保护线，已执行只减仓平仓',
    en: 'Stop-loss guardrail triggered — reduce-only close executed',
  },
  SL_CLOSE_FAILED: {
    zh: '止损平仓下单失败，请检查可用保证金或手动核查持仓',
    en: 'Stop-loss close order failed — check margin or inspect position',
  },
  SL_SKIPPED_OWNERSHIP_DRIFT: {
    zh: '持仓归属偏差，主动止损跳过自动平仓，请手动核查',
    en: 'Ownership drift detected — active SL skipped auto-close; inspect manually',
  },
  FOLLOW_PAUSED: {
    zh: '跟单处于暂停状态，已跳过新开仓',
    en: 'Follow is currently paused — skipped new entry',
  },
  INSUFFICIENT_MARGIN: {
    zh: '可用 USDC 保证金不足，跳过执行',
    en: 'Insufficient free USDC margin — skipped',
  },
  SIZING_SKIPPED: {
    zh: '缩放后低于 Hyperliquid $10 最小下单额',
    en: 'Scaled order below Hyperliquid $10 min notional',
  },
  OWNERSHIP_DRIFT: {
    zh: '检测到手动持仓变动导致归属偏差，已跳过以保护仓位',
    en: 'Position ownership drift detected — skipped to protect account',
  },
  EXISTING_POSITION_CONFLICT: {
    zh: '同币种已有账户手动持仓冲突，已跳过',
    en: 'Same-coin manual position conflict — skipped',
  },
  EXTERNAL_FLAT_RECONCILED: {
    zh: '链上已平仓，跟单台账已自动核销',
    en: 'Exchange flat — copy ledger reconciled',
  },
  REDUCE_BELOW_MIN: {
    zh: '部分减仓低于 $10 门槛，暂保留仓位',
    en: 'Partial reduce below $10 HL min — holding position',
  },
  SL_EXCEEDS_LIQUIDATION_BUFFER: {
    zh: '止损线 × 杠杆超过 70% 安全缓冲，可能先于止损触发强平',
    en: 'Stop-loss × leverage exceeds 70% liquidation safety buffer',
  },
  AGENT_NOT_REGISTERED: {
    zh: '交易代理授权未生效或已过期，请重新签署授权',
    en: 'Trading agent authorization missing or expired — please re-sign',
  },
}

/**
 * Translate a CopyTrade reasonCode / errorMessage into clean ZH or EN prose.
 * Returns null only when no known code/pattern matched (caller may provide a generic localized fallback).
 */
export function translateFollowReason(
  input: Pick<CopyTradeItem, 'reasonCode' | 'errorMessage'> | { reasonCode?: string | null; errorMessage?: string | null },
  isZh: boolean,
): string | null {
  const code = (input.reasonCode ?? '').trim().toUpperCase()
  if (code && REASON_TRANSLATIONS[code]) {
    return isZh ? REASON_TRANSLATIONS[code].zh : REASON_TRANSLATIONS[code].en
  }

  const raw = `${input.reasonCode ?? ''} ${input.errorMessage ?? ''}`.trim()
  const upper = raw.toUpperCase()
  for (const [key, copy] of Object.entries(REASON_TRANSLATIONS)) {
    if (upper.includes(key)) {
      return isZh ? copy.zh : copy.en
    }
  }

  const lower = raw.toLowerCase()
  if (lower.includes('reconciled') || lower.includes('external_flat')) {
    return isZh ? REASON_TRANSLATIONS.EXTERNAL_FLAT_RECONCILED.zh : REASON_TRANSLATIONS.EXTERNAL_FLAT_RECONCILED.en
  }
  if (lower.includes('already flat') || lower.includes('no position') || lower.includes('no live size') || lower.includes('reduce skipped')) {
    return isZh ? '当前无持仓，无需减仓' : 'No live position to reduce'
  }
  if (lower.includes('partial reduce') || lower.includes('reduce_below_min')) {
    return isZh ? REASON_TRANSLATIONS.REDUCE_BELOW_MIN.zh : REASON_TRANSLATIONS.REDUCE_BELOW_MIN.en
  }
  if (lower.includes('sizing') || lower.includes('dust') || lower.includes('min notional') || lower.includes('below $10') || lower.includes('< $10') || lower.includes('incremental')) {
    return isZh ? REASON_TRANSLATIONS.SIZING_SKIPPED.zh : REASON_TRANSLATIONS.SIZING_SKIPPED.en
  }
  if (lower.includes('insufficient') || lower.includes('margin')) {
    return isZh ? REASON_TRANSLATIONS.INSUFFICIENT_MARGIN.zh : REASON_TRANSLATIONS.INSUFFICIENT_MARGIN.en
  }
  if (lower.includes('manual position conflict') || lower.includes('ownership drift')) {
    return isZh ? REASON_TRANSLATIONS.POSITION_OWNERSHIP_DRIFT.zh : REASON_TRANSLATIONS.POSITION_OWNERSHIP_DRIFT.en
  }
  if (lower.includes('drift') && (lower.includes('entry') || lower.includes('price'))) {
    return isZh ? REASON_TRANSLATIONS.ENTRY_PRICE_DRIFT_EXCEEDED.zh : REASON_TRANSLATIONS.ENTRY_PRICE_DRIFT_EXCEEDED.en
  }
  if (lower.includes('cooldown')) {
    return isZh ? REASON_TRANSLATIONS.SL_COOLDOWN_ACTIVE.zh : REASON_TRANSLATIONS.SL_COOLDOWN_ACTIVE.en
  }
  if (lower.includes('daily') && lower.includes('loss')) {
    return isZh ? REASON_TRANSLATIONS.DAILY_LOSS_LIMIT_REACHED.zh : REASON_TRANSLATIONS.DAILY_LOSS_LIMIT_REACHED.en
  }
  if (lower.includes('style drift') || lower.includes('lead drift')) {
    return isZh ? REASON_TRANSLATIONS.LEAD_STYLE_DRIFT_PAUSED.zh : REASON_TRANSLATIONS.LEAD_STYLE_DRIFT_PAUSED.en
  }
  if (lower.includes('stop loss') || lower.includes('stop-loss')) {
    return isZh ? REASON_TRANSLATIONS.STOP_LOSS_TRIGGERED.zh : REASON_TRANSLATIONS.STOP_LOSS_TRIGGERED.en
  }
  if (lower.includes('paused')) {
    return isZh ? REASON_TRANSLATIONS.FOLLOW_PAUSED.zh : REASON_TRANSLATIONS.FOLLOW_PAUSED.en
  }
  return null
}

/**
 * Translate a follow's auto-pause reason code (from v21Config.lastAutoPauseReason or leadHealth.autoPausedReason).
 */
export function translateAutoPauseReason(code: string | null | undefined, isZh: boolean): string {
  if (!code) {
    return isZh ? '风控护栏已自动暂停新开仓（仍持续镜像平仓）' : 'Guardrail auto-paused new opens (exits still mirrored)'
  }
  const translated = translateFollowReason({ reasonCode: code }, isZh)
  if (translated) return translated
  return isZh
    ? '风控护栏已自动暂停新开仓（仍持续镜像平仓）'
    : 'Guardrail auto-paused new opens (exits still mirrored)'
}

/**
 * Resolve lifetime execution counts from server `f.counts`, falling back to `f.copyTrades` only if `counts` is absent.
 */
export function resolveFollowCounts(
  f: Pick<FollowItem, 'counts' | 'copyTrades'>,
): { ok: number; skipped: number; failed: number; total: number } {
  if (f.counts && typeof f.counts.ok === 'number') {
    const ok = Math.max(0, Number(f.counts.ok) || 0)
    const skipped = Math.max(0, Number(f.counts.skipped) || 0)
    const failed = Math.max(0, Number(f.counts.failed) || 0)
    return { ok, skipped, failed, total: ok + skipped + failed }
  }
  let ok = 0
  let skipped = 0
  let failed = 0
  for (const c of f.copyTrades ?? []) {
    if (c.orderActionStatus === 'ok') ok++
    else if (c.orderActionStatus === 'failed') failed++
    else if (c.orderActionStatus === 'skipped') skipped++
  }
  return { ok, skipped, failed, total: ok + skipped + failed }
}

export interface PortfolioCopySummary {
  activeFollowsCount: number
  pausedFollowsCount: number
  totalFollowsCount: number
  totalExposureUsd: number
  realizedPnlUsd: number
  unrealizedPnlUsd: number
  totalFeesUsd: number
  fundingUsd: number
  netPnlUsd: number
  okCount: number
  skippedCount: number
  failedCount: number
  hasClosedOrLivePnl: boolean
}

/**
 * Aggregate Copy-Trading Net PnL for Portfolio.vue from GET /api/follows.
 * Prefers server-computed `portfolioSummary` when provided; otherwise aggregates from `follows`.
 */
export function aggregatePortfolioCopyPnl(
  follows: FollowItem[],
  serverSummary?: FollowPortfolioSummary | null,
): PortfolioCopySummary {
  const totalFollowsCount = follows.length
  if (serverSummary) {
    const realized = Number(serverSummary.realizedPnlUsd ?? 0)
    const unrealized = Number(serverSummary.unrealizedPnlUsd ?? 0)
    const fees = Number(serverSummary.totalFeesUsd ?? 0)
    const funding = Number(serverSummary.fundingUsd ?? 0)
    const net = Number(serverSummary.netPnlUsd ?? realized + unrealized - fees + funding)
    const okCount = Number(serverSummary.counts?.ok ?? 0)
    const skippedCount = Number(serverSummary.counts?.skipped ?? 0)
    const failedCount = Number(serverSummary.counts?.failed ?? 0)
    return {
      activeFollowsCount: Number(serverSummary.activeFollowsCount ?? 0),
      pausedFollowsCount: Number(serverSummary.pausedFollowsCount ?? 0),
      totalFollowsCount,
      totalExposureUsd: Number(serverSummary.totalExposureUsd ?? 0),
      realizedPnlUsd: Number.isFinite(realized) ? realized : 0,
      unrealizedPnlUsd: Number.isFinite(unrealized) ? unrealized : 0,
      totalFeesUsd: Number.isFinite(fees) ? fees : 0,
      fundingUsd: Number.isFinite(funding) ? funding : 0,
      netPnlUsd: Number.isFinite(net) ? net : 0,
      okCount,
      skippedCount,
      failedCount,
      hasClosedOrLivePnl: okCount > 0 || realized !== 0 || unrealized !== 0 || fees !== 0 || funding !== 0,
    }
  }

  let activeFollowsCount = 0
  let pausedFollowsCount = 0
  let totalExposureUsd = 0
  let realizedPnlUsd = 0
  let unrealizedPnlUsd = 0
  let totalFeesUsd = 0
  let fundingUsd = 0
  let netPnlUsd = 0
  let okCount = 0
  let skippedCount = 0
  let failedCount = 0

  for (const f of follows) {
    if (f.enabled && f.state !== 'stopped') {
      if (f.state === 'paused') pausedFollowsCount++
      else activeFollowsCount++
    }
    const exp = Number(f.exposureUsd ?? 0)
    if (Number.isFinite(exp)) totalExposureUsd += exp
    const real = Number(f.realizedPnlUsd ?? 0)
    if (Number.isFinite(real)) realizedPnlUsd += real
    const unreal = Number(f.unrealizedPnlUsd ?? 0)
    if (Number.isFinite(unreal)) unrealizedPnlUsd += unreal
    const fees = Number(f.totalFeesUsd ?? f.feesUsd ?? 0)
    if (Number.isFinite(fees)) totalFeesUsd += fees
    const fund =
      f.fundingUsd != null
        ? Number(f.fundingUsd)
        : (f.openPositions ?? []).reduce((acc, p) => acc + (Number(p.fundingUsd) || 0), 0)
    if (Number.isFinite(fund)) fundingUsd += fund

    if (f.netPnlUsd != null && Number.isFinite(Number(f.netPnlUsd))) {
      netPnlUsd += Number(f.netPnlUsd)
    } else {
      netPnlUsd += (Number.isFinite(real) ? real : 0)
        + (Number.isFinite(unreal) ? unreal : 0)
        - (Number.isFinite(fees) ? fees : 0)
        + (Number.isFinite(fund) ? fund : 0)
    }

    const c = resolveFollowCounts(f)
    okCount += c.ok
    skippedCount += c.skipped
    failedCount += c.failed
  }

  return {
    activeFollowsCount,
    pausedFollowsCount,
    totalFollowsCount,
    totalExposureUsd,
    realizedPnlUsd,
    unrealizedPnlUsd,
    totalFeesUsd,
    fundingUsd,
    netPnlUsd,
    okCount,
    skippedCount,
    failedCount,
    hasClosedOrLivePnl: okCount > 0 || realizedPnlUsd !== 0 || unrealizedPnlUsd !== 0 || totalFeesUsd !== 0 || fundingUsd !== 0,
  }
}
