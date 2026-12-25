import type { FillLike, LeadMeta } from './steady-alpha.js';

/**
 * Pure v2.1 Copyable Smart Money engine:
 *   1. Five hard exclusion gates filter out HFT market makers, dormant/empty
 *      wallets, degen/one-hit-wonder accounts, sub-15m latency scalpers, and
 *      slow mega-whales.
 *   2. FIFO 30D follower backtest applies a realistic 2-minute execution lag
 *      penalty + 5.5 bps fee drag to raw Hyperliquid fills.
 *   3. `copyableAlphaScore` (0..99) ranks copyable traders by net follower
 *      expectancy, Sharpe, profit factor, drawdown control, and holding cadence.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const EPSILON = 1e-8;
const FOLLOWER_ONE_WAY_FEE_BPS = 5.5;
/** Round-trip follower fee drag (entry + exit: 2 x 5.5 bps = 11 bps). */
const FOLLOWER_ROUND_TRIP_FEE_BPS = FOLLOWER_ONE_WAY_FEE_BPS * 2;

export type ExcludeReason =
  | 'HFT_MM_BOT'
  | 'DORMANT_OR_EMPTY'
  | 'DEGEN_OR_LUCKY'
  | 'LATENCY_SCALPER'
  | 'SLOW_MEGA_WHALE'
  | 'UNENRICHED_META';

export interface FollowerBacktestResult {
  avgHoldMinutes: number | null;
  profitFactor30d: number | null;
  singleTradeOutlier: number | null;
  followerSimRoi30dPct: number | null;
  followerSimWinRatePct: number | null;
  followerSimTrades30d: number;
}

interface OpenLot {
  size: number;
  openedAt: number;
}

function finite(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function parseDirection(direction: string): {
  closes: 'long' | 'short' | null;
  opens: 'long' | 'short' | null;
} {
  const d = direction.toLowerCase();
  if (d.includes('long > short')) return { closes: 'long', opens: 'short' };
  if (d.includes('short > long')) return { closes: 'short', opens: 'long' };
  if (d.includes('open long')) return { closes: null, opens: 'long' };
  if (d.includes('open short')) return { closes: null, opens: 'short' };
  if (d.includes('close long')) return { closes: 'long', opens: null };
  if (d.includes('close short')) return { closes: 'short', opens: null };
  return { closes: null, opens: null };
}

/**
 * FIFO-match trailing 30D fills and simulate a retail follower with a 2-minute
 * execution lag penalty + 5.5 bps fee drag.
 */
export function simulate30dFollowerBacktest(
  fills: readonly FillLike[],
  equityUsd: number,
  now = Date.now(),
): FollowerBacktestResult {
  const cutoff = now - 30 * DAY_MS;
  const sorted = fills
    .filter((f) => f.time >= cutoff && f.time <= now + HOUR_MS)
    .sort((a, b) => a.time - b.time || a.oid - b.oid);

  if (sorted.length === 0) {
    return {
      avgHoldMinutes: null,
      profitFactor30d: null,
      singleTradeOutlier: null,
      followerSimRoi30dPct: null,
      followerSimWinRatePct: null,
      followerSimTrades30d: 0,
    };
  }

  const queues = new Map<string, OpenLot[]>();
  // Group closing fills by order id (fallback: coin + 5s bucket) so partial fills
  // of a single market order do not inflate closedTrades or dilute singleTradeOutlier.
  const closedOrders = new Map<
    string,
    { rawPnl: number; simPnl: number; notional: number; holdWeighted: number }
  >();

  for (const fill of sorted) {
    const size = Math.abs(finite(fill.size));
    const px = Math.abs(finite(fill.px));
    if (size <= EPSILON || px <= 0) continue;

    const { closes, opens } = parseDirection(fill.direction);
    let openSize = opens ? size : 0;

    if (closes) {
      const key = `${fill.coin}:${closes}`;
      const queue = queues.get(key) ?? [];
      const available = queue.reduce((sum, lot) => sum + lot.size, 0);
      const closeSize = Math.min(size, available);
      if (opens) openSize = Math.max(0, size - closeSize);

      if (closeSize > EPSILON) {
        let remaining = closeSize;
        let holdSizeMinutes = 0;
        while (remaining > EPSILON && queue.length > 0) {
          const lot = queue[0] as OpenLot;
          const used = Math.min(remaining, lot.size);
          holdSizeMinutes += used * Math.max(0, (fill.time - lot.openedAt) / 60_000);
          lot.size -= used;
          remaining -= used;
          if (lot.size <= EPSILON) queue.shift();
        }
        if (queue.length === 0) queues.delete(key);

        const closeFraction = size > EPSILON ? closeSize / size : 0;
        const rawPnl = finite(fill.closedPnl) * closeFraction;
        const holdMinutes = holdSizeMinutes / closeSize;
        const closeNotional = closeSize * px;
        const lagPenaltyBps = clamp(18 / Math.sqrt(Math.max(holdMinutes, 15) / 15), 3, 22);
        const dragUsd = (closeNotional * (lagPenaltyBps + FOLLOWER_ROUND_TRIP_FEE_BPS)) / 10_000;
        const simPnl = rawPnl - dragUsd;

        const orderKey =
          Number.isFinite(fill.oid) && fill.oid > 0
            ? String(fill.oid)
            : `${fill.coin}:${Math.floor(fill.time / 5_000)}`;
        const agg = closedOrders.get(orderKey) ?? {
          rawPnl: 0,
          simPnl: 0,
          notional: 0,
          holdWeighted: 0,
        };
        agg.rawPnl += rawPnl;
        agg.simPnl += simPnl;
        agg.notional += closeNotional;
        agg.holdWeighted += holdMinutes * closeNotional;
        closedOrders.set(orderKey, agg);
      }
    }

    if (opens && openSize > EPSILON) {
      const key = `${fill.coin}:${opens}`;
      const queue = queues.get(key) ?? [];
      queue.push({ size: openSize, openedAt: fill.time });
      queues.set(key, queue);
    }
  }

  const closedTrades = closedOrders.size;
  if (closedTrades === 0) {
    return {
      avgHoldMinutes: null,
      profitFactor30d: null,
      singleTradeOutlier: null,
      followerSimRoi30dPct: null,
      followerSimWinRatePct: null,
      followerSimTrades30d: 0,
    };
  }

  let totalHoldWeighted = 0;
  let totalClosedNotional = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let maxPositiveTradePnl = 0;
  let followerNetPnl = 0;
  let followerWins = 0;

  for (const order of closedOrders.values()) {
    totalHoldWeighted += order.holdWeighted;
    totalClosedNotional += order.notional;
    if (order.rawPnl > 0) {
      grossProfit += order.rawPnl;
      if (order.rawPnl > maxPositiveTradePnl) maxPositiveTradePnl = order.rawPnl;
    } else if (order.rawPnl < 0) {
      grossLoss += Math.abs(order.rawPnl);
    }
    followerNetPnl += order.simPnl;
    if (order.simPnl > 0) followerWins += 1;
  }

  const avgHoldMinutes =
    totalClosedNotional > 0 ? Math.round(totalHoldWeighted / totalClosedNotional) : null;
  const profitFactor30d =
    grossLoss > EPSILON ? Math.min(10, grossProfit / grossLoss) : grossProfit > 0 ? 10 : null;
  const singleTradeOutlier =
    closedTrades >= 3 && grossProfit > EPSILON ? maxPositiveTradePnl / grossProfit : null;
  const baseEquity = Math.max(equityUsd, 1_000);
  const followerSimRoi30dPct = clamp((followerNetPnl / baseEquity) * 100, -100, 5000);
  const followerSimWinRatePct = (followerWins / closedTrades) * 100;

  return {
    avgHoldMinutes,
    profitFactor30d,
    singleTradeOutlier,
    followerSimRoi30dPct,
    followerSimWinRatePct,
    followerSimTrades30d: closedTrades,
  };
}

export interface CopyableAlphaInput {
  totalEquity: number;
  volumeMonth: number | null;
  volumeWeek: number | null;
  volumeDay: number | null;
  pnlDay: number | null;
  pnlWeek: number | null;
  pnlMonth: number | null;
  pnlAllTime: number | null;
  roi30dPct: number | null;
  sharpeRatio: number | null;
  maxDrawdown30d: number | null;
  tradesPerDay: number | null;
  lastActiveAt: number | null;
  positionCount: number | null;
  effectiveLeverage: number | null;
  isInstitutionalMm?: boolean;
  isVerifiedLead?: boolean;
  meta: LeadMeta | null;
  now?: number;
}

export interface CopyableAlphaResult {
  copyable: boolean;
  excludeReasons: ExcludeReason[];
  copyableAlphaScore: number;
  avgHoldMinutes: number | null;
  profitFactor30d: number | null;
  followerSimRoi30dPct: number | null;
  followerSimWinRatePct: number | null;
  followerSimTrades30d: number | null;
}

/**
 * Evaluate the 5 hard copyability gates and compute the v2.1 score (0..99).
 */
export function evaluateCopyableAlpha(input: CopyableAlphaInput): CopyableAlphaResult {
  const now = input.now ?? Date.now();
  const meta = input.meta;
  const excludeReasons: ExcludeReason[] = [];

  // Gate 1: HFT / Market Maker / Over-fragmented bots
  if (
    input.isInstitutionalMm ||
    (input.positionCount != null && input.positionCount > 15) ||
    (input.tradesPerDay != null && input.tradesPerDay > 30)
  ) {
    excludeReasons.push('HFT_MM_BOT');
  }

  // Gate 2: Dormant or empty wallets
  const staleByLastActive = input.lastActiveAt != null && now - input.lastActiveAt > 7 * DAY_MS;
  const staleWithoutMeta =
    meta == null && (input.volumeWeek ?? 0) <= 0 && (input.volumeDay ?? 0) <= 0;
  const neverTradedWithMeta = meta != null && input.lastActiveAt == null;
  if (input.totalEquity < 10_000 || staleByLastActive || staleWithoutMeta || neverTradedWithMeta) {
    excludeReasons.push('DORMANT_OR_EMPTY');
  }

  // Gate 3: High-risk degen or single-trade lucky outlier
  const ddFraction =
    input.maxDrawdown30d != null && input.maxDrawdown30d > 1
      ? input.maxDrawdown30d / 100
      : input.maxDrawdown30d;
  const closedTrades = meta?.followerSimTrades30d ?? 0;
  const outlier = meta?.singleTradeOutlier ?? null;
  if (
    (ddFraction != null && ddFraction > 0.35) ||
    (input.effectiveLeverage != null && input.effectiveLeverage > 15) ||
    (closedTrades >= 3 && outlier != null && outlier > 0.7)
  ) {
    excludeReasons.push('DEGEN_OR_LUCKY');
  }

  // Gate 4: Sub-15m latency scalpers (un-copyable under 45-120s poll lag)
  const avgHoldMinutes = meta?.avgHoldMinutes ?? null;
  if (avgHoldMinutes != null && avgHoldMinutes < 15) {
    excludeReasons.push('LATENCY_SCALPER');
  }

  // Gate 5: Slow passive mega-whales (> $15M equity with < 0.5x monthly turnover)
  const turnover =
    input.totalEquity > 0 && input.volumeMonth != null
      ? input.volumeMonth / input.totalEquity
      : null;
  if (input.totalEquity > 15_000_000 && turnover != null && turnover < 0.5) {
    excludeReasons.push('SLOW_MEGA_WHALE');
  }

  // Gate 6: Unenriched wallets (no fill/position meta) cannot pass as copyable
  // unless explicitly verified as a LeadTraderProfile.
  if (meta == null && !input.isVerifiedLead) {
    excludeReasons.push('UNENRICHED_META');
  }

  const copyable = excludeReasons.length === 0;
  const profitFactor30d = meta?.profitFactor30d ?? null;
  const followerSimRoi30dPct = meta?.followerSimRoi30dPct ?? null;
  const followerSimWinRatePct = meta?.followerSimWinRatePct ?? null;
  const followerSimTrades30d = meta?.followerSimTrades30d ?? null;

  // Score components (0..100 before recency & gate penalty)
  const effectiveRoi = followerSimRoi30dPct ?? input.roi30dPct ?? 0;
  const roiPts = effectiveRoi > 0 ? clamp(Math.log10(1 + effectiveRoi) * 14, 0, 30) : 0;

  const streak =
    ((input.pnlDay ?? 0) > 0 ? 2 : 0) +
    ((input.pnlWeek ?? 0) > 0 ? 3 : 0) +
    ((input.pnlMonth ?? 0) > 0 ? 3 : 0);
  const sharpePts =
    (input.sharpeRatio != null ? clamp((input.sharpeRatio / 3.2) * 17, 0, 17) : 6) + streak;

  const pfPts =
    profitFactor30d != null
      ? clamp(((profitFactor30d - 1) / 1.8) * 15, 0, 15)
      : (input.pnlMonth ?? 0) > 0
        ? 6
        : 0;

  const ddPts =
    ddFraction == null
      ? 4
      : ddFraction <= 0.08
        ? 8
        : ddFraction <= 0.18
          ? 6
          : ddFraction <= 0.35
            ? 3
            : 0;
  const lev =
    input.effectiveLeverage != null && input.effectiveLeverage > 0 ? input.effectiveLeverage : null;
  const levPts = lev == null ? 4 : lev <= 5 ? 7 : lev <= 10 ? 4 : 1;
  const riskPts = ddPts + levPts;

  const holdPts =
    avgHoldMinutes == null
      ? 4
      : avgHoldMinutes >= 60 && avgHoldMinutes <= 72 * 60
        ? 8
        : avgHoldMinutes >= 15
          ? 5
          : 0;
  const tpd = input.tradesPerDay ?? 0;
  const freqPts =
    tpd >= 1 && tpd <= 12 ? 7 : tpd > 0 && tpd < 1 ? 4 : tpd > 12 && tpd <= 30 ? 4 : 2;
  const cadencePts = holdPts + freqPts;

  const hours = input.lastActiveAt != null ? (now - input.lastActiveAt) / HOUR_MS : null;
  const recency =
    hours == null ? 0.85 : hours < 12 ? 1.0 : hours < 48 ? 0.94 : hours <= 168 ? 0.82 : 0.4;

  const raw = (roiPts + sharpePts + pfPts + riskPts + cadencePts) * recency;
  const score = copyable ? Math.round(clamp(raw, 1, 99)) : Math.round(clamp(raw * 0.25, 1, 25));

  return {
    copyable,
    excludeReasons,
    copyableAlphaScore: score,
    avgHoldMinutes,
    profitFactor30d,
    followerSimRoi30dPct,
    followerSimWinRatePct,
    followerSimTrades30d,
  };
}

export type SteadyGrade = 'S' | 'A+' | 'A' | 'B';
export type SteadyHighlight =
  | 'LOW_DD'
  | 'MULTI_TF_PROFIT'
  | 'LOW_LEVERAGE'
  | 'VERIFIED_KOL'
  | 'STOCKS_SPECIALIST'
  | 'HIGH_SHARPE';

export interface BoutiqueSteadyResult {
  boutiqueEligible: boolean;
  steadyGrade: SteadyGrade;
  steadyHighlights: SteadyHighlight[];
}

/**
 * Boutique anti-gambler steady-profit gate:
 * Excludes high-leverage gamblers (>8x), high-drawdown (>25%), negative 30d/7d,
 * high-risk degen KOLs, and single-trade lucky spikes; awards S / A+ / A / B grades.
 */
export function evaluateBoutiqueSteady(input: {
  copyable: boolean;
  copyableAlphaScore: number;
  totalEquity: number;
  effectiveLeverage: number | null;
  maxDrawdown30d: number | null;
  roi30dPct: number | null;
  pnlDay: number | null;
  pnlWeek: number | null;
  pnlMonth: number | null;
  pnlAllTime?: number | null;
  sharpeRatio: number | null;
  winRate30d?: number | null;
  followerSimWinRatePct?: number | null;
  followerSimRoi30dPct?: number | null;
  profitFactor30d?: number | null;
  singleTradeOutlier: number | null;
  followerSimTrades30d: number | null;
  tradesPerDay: number | null;
  hasMeta?: boolean;
  kolRiskTier?: 'low' | 'medium' | 'high' | null;
  isInstitutionalMm?: boolean;
  isRwaSpecialist?: boolean;
}): BoutiqueSteadyResult {
  const ddFraction =
    input.maxDrawdown30d != null && input.maxDrawdown30d > 1
      ? input.maxDrawdown30d / 100
      : input.maxDrawdown30d;

  // Treat flat/zero leverage as unknown (null) so flat gamblers never pass <=5x
  // Grade S checks or earn the LOW_LEVERAGE highlight.
  const knownLev =
    input.effectiveLeverage != null && input.effectiveLeverage > 0 ? input.effectiveLeverage : null;

  const hasMetaOk = input.hasMeta !== false;
  const levOk = knownLev == null || knownLev <= 8;
  const ddOk = ddFraction == null || ddFraction <= 0.25;
  const multiTfOk =
    (input.pnlAllTime ?? 1) > 0 &&
    (input.roi30dPct ?? 0) > 0 &&
    (input.pnlMonth ?? 0) > 0 &&
    (input.pnlWeek ?? 0) > 0;
  const sharpeOk = input.sharpeRatio == null || input.sharpeRatio >= 2.0;
  const winRateFraction =
    input.followerSimWinRatePct != null
      ? input.followerSimWinRatePct / 100
      : input.winRate30d != null
        ? input.winRate30d > 1
          ? input.winRate30d / 100
          : input.winRate30d
        : null;
  const winRateOk = winRateFraction == null || winRateFraction >= 0.45;
  const tradesOk = input.followerSimTrades30d != null && input.followerSimTrades30d >= 5;
  const outlierOk = input.singleTradeOutlier != null && input.singleTradeOutlier <= 0.55;
  const simRoiOk = input.followerSimRoi30dPct != null && input.followerSimRoi30dPct > 0;
  const profitFactorOk = input.profitFactor30d != null && input.profitFactor30d >= 1.15;

  const boutiqueEligible =
    hasMetaOk &&
    input.copyable &&
    !input.isInstitutionalMm &&
    input.kolRiskTier !== 'high' &&
    input.totalEquity >= 50_000 &&
    levOk &&
    ddOk &&
    multiTfOk &&
    sharpeOk &&
    winRateOk &&
    tradesOk &&
    outlierOk &&
    simRoiOk &&
    profitFactorOk;

  let steadyGrade: SteadyGrade = 'B';
  if (
    boutiqueEligible &&
    (input.sharpeRatio ?? 0) >= 5.0 &&
    (ddFraction ?? 0.2) <= 0.15 &&
    knownLev != null &&
    knownLev <= 5 &&
    (input.pnlDay ?? 0) > 0
  ) {
    steadyGrade = 'S';
  } else if (
    boutiqueEligible &&
    (input.sharpeRatio ?? 0) >= 3.0 &&
    (ddFraction ?? 0.25) <= 0.2 &&
    knownLev != null &&
    knownLev <= 6
  ) {
    steadyGrade = 'A+';
  } else if (boutiqueEligible) {
    steadyGrade = 'A';
  }

  const steadyHighlights: SteadyHighlight[] = [];
  if (ddFraction != null && ddFraction <= 0.15) steadyHighlights.push('LOW_DD');
  if (
    (input.pnlDay ?? 0) > 0 &&
    (input.pnlWeek ?? 0) > 0 &&
    (input.pnlMonth ?? 0) > 0 &&
    (input.pnlAllTime ?? 1) > 0
  ) {
    steadyHighlights.push('MULTI_TF_PROFIT');
  }
  if (knownLev != null && knownLev <= 3.5) {
    steadyHighlights.push('LOW_LEVERAGE');
  }
  if (input.kolRiskTier && !input.isInstitutionalMm) {
    steadyHighlights.push('VERIFIED_KOL');
  }
  if (input.isRwaSpecialist) steadyHighlights.push('STOCKS_SPECIALIST');
  if ((input.sharpeRatio ?? 0) >= 4.0) steadyHighlights.push('HIGH_SHARPE');

  return { boutiqueEligible, steadyGrade, steadyHighlights };
}
