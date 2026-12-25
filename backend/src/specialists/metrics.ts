import type { FillView, PositionView } from '../hyperliquid/account.js';
import {
  MARKET_CATALOG_VERSION,
  MARKET_THEMES,
  getCanonicalSymbol,
  getThemeSymbols,
} from '../markets/catalog.js';

const EPSILON = 1e-8;
const MIN_ROUND_TRIPS = 20;
const MIN_ACTIVE_DAYS = 10;
const MIN_THEME_VOLUME_SHARE = 0.4;
const MIN_LOSSES_FOR_ELIGIBILITY = 3;
export const TRUSTED_METRIC_VERSION = 'windowed-v3';

export type SpecialtyStatus = 'qualified' | 'observing' | 'insufficient';
export type SpecialtyScoreStatus = 'eligible' | 'observing' | 'insufficient' | 'anomaly';

export interface RoundTripEvidence {
  symbol: string;
  side: 'long' | 'short';
  openedAt: string;
  closedAt: string;
  size: number;
  grossPnlUsd: number;
  feesUsd: number;
  netPnlUsd: number;
  holdingMinutes: number;
}

export interface SpecialtyMetrics {
  themeKey: string;
  catalogVersion: string;
  status: SpecialtyStatus;
  scoreStatus: SpecialtyScoreStatus;
  metricVersion: string;
  score: number;
  confidence: number;
  realizedPnl90d: number;
  netRealizedPnl90d: number;
  fees90d: number;
  grossProfit90d: number;
  grossLoss90d: number;
  profitFactor: number | null;
  winRate90d: number;
  payoffRatio90d: number | null;
  maxDrawdownUsd90d: number;
  activeDays90d: number;
  closedTrades90d: number;
  roundTripTrades90d: number;
  avgHoldingMinutes: number | null;
  avgLeverage: number | null;
  longBias90d: number | null;
  themeVolumeUsd90d: number;
  themeVolumeShare90d: number;
  weeklyConsistency90d: number;
  sampledFills: number;
  partialSample: boolean;
  coverageFrom: Date | null;
  coverageTo: Date | null;
  positionSnapshotAt: Date | null;
  sourceMetadata: Record<string, unknown>;
  performanceSeries: Array<{ at: string; cumulativeNetPnlUsd: number; drawdownUsd: number }>;
  assetContributions: Array<{ symbol: string; netPnlUsd: number; roundTrips: number }>;
  recentRoundTrips: RoundTripEvidence[];
  agentDiligence: Record<string, unknown>;
  currentThemePositions: Array<{
    symbol: string;
    side: 'long' | 'short';
    notionalUsd: number;
    leverage: number;
  }>;
}

interface OpenLot {
  size: number;
  openedAt: number;
  feeUsd: number;
}

interface PositionCycle {
  symbol: string;
  side: 'long' | 'short';
  lots: OpenLot[];
  openedSize: number;
  closedSize: number;
  grossPnlUsd: number;
  closeFeesUsd: number;
  openedAtWeighted: number;
  openFeesUsd: number;
  holdingSizeMinutes: number;
}

function finite(value: unknown): number {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function fillNotional(fill: FillView): number {
  return Math.abs(finite(fill.px) * finite(fill.size));
}

function fillFee(fill: FillView): number {
  return fill.feeToken.toUpperCase() === 'USDC' ? Math.abs(finite(fill.fee)) : 0;
}

function dayKey(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function weekKey(timestamp: number): string {
  const date = new Date(timestamp);
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - day + 1);
  return date.toISOString().slice(0, 10);
}

function positionDirections(direction: string): {
  closes: 'long' | 'short' | null;
  opens: 'long' | 'short' | null;
} {
  const value = direction.toLowerCase();
  if (value.includes('long > short')) return { closes: 'long', opens: 'short' };
  if (value.includes('short > long')) return { closes: 'short', opens: 'long' };
  if (value.includes('open long')) return { closes: null, opens: 'long' };
  if (value.includes('open short')) return { closes: null, opens: 'short' };
  if (value.includes('close long')) return { closes: 'long', opens: null };
  if (value.includes('close short')) return { closes: 'short', opens: null };
  return { closes: null, opens: null };
}

function confidenceScore(args: {
  roundTrips: number;
  activeDays: number;
  partialSample: boolean;
}): number {
  const tradeEvidence = Math.min(1, args.roundTrips / 80);
  const dayEvidence = Math.min(1, args.activeDays / 30);
  const completeness = args.partialSample ? 0.65 : 1;
  return Math.round((tradeEvidence * 0.6 + dayEvidence * 0.4) * completeness * 100);
}

function consumeCycle(
  cycle: PositionCycle,
  closeSize: number,
  closePnl: number,
  closeFee: number,
  closedAt: number,
): RoundTripEvidence | null {
  let remaining = closeSize;
  const initialRemaining = cycle.lots.reduce((total, lot) => total + lot.size, 0);
  if (initialRemaining <= EPSILON) return null;
  const consumed = Math.min(remaining, initialRemaining);
  const fraction = consumed / Math.max(closeSize, EPSILON);
  cycle.grossPnlUsd += closePnl * fraction;
  cycle.closeFeesUsd += closeFee * fraction;
  cycle.closedSize += consumed;
  remaining = consumed;
  while (remaining > EPSILON && cycle.lots.length > 0) {
    const lot = cycle.lots[0];
    const used = Math.min(remaining, lot.size);
    const feePart = lot.feeUsd * (used / lot.size);
    cycle.holdingSizeMinutes += used * Math.max(0, (closedAt - lot.openedAt) / 60_000);
    lot.size -= used;
    lot.feeUsd -= feePart;
    remaining -= used;
    if (lot.size <= EPSILON) cycle.lots.shift();
  }
  const openRemaining = cycle.lots.reduce((total, lot) => total + lot.size, 0);
  if (openRemaining > EPSILON) return null;
  const openedAt = cycle.openedAtWeighted;
  const feesUsd = cycle.openFeesUsd + cycle.closeFeesUsd;
  return {
    symbol: cycle.symbol,
    side: cycle.side,
    openedAt: new Date(openedAt).toISOString(),
    closedAt: new Date(closedAt).toISOString(),
    size: cycle.openedSize,
    grossPnlUsd: cycle.grossPnlUsd,
    feesUsd,
    netPnlUsd: cycle.grossPnlUsd - feesUsd,
    holdingMinutes:
      cycle.openedSize > EPSILON
        ? Math.max(0, Math.round(cycle.holdingSizeMinutes / cycle.openedSize))
        : 0,
  };
}

function createCycle(symbol: string, side: 'long' | 'short', fill: FillView): PositionCycle {
  const size = Math.abs(finite(fill.size));
  const cycle: PositionCycle = {
    symbol,
    side,
    lots: [{ size, openedAt: fill.time, feeUsd: fillFee(fill) }],
    openedSize: size,
    closedSize: 0,
    grossPnlUsd: 0,
    closeFeesUsd: 0,
    openedAtWeighted: fill.time,
    openFeesUsd: fillFee(fill),
    holdingSizeMinutes: 0,
  };
  return cycle;
}

function addToCycle(cycle: PositionCycle, fill: FillView): void {
  const size = Math.abs(finite(fill.size));
  if (size <= EPSILON) return;
  cycle.openedAtWeighted =
    (cycle.openedAtWeighted * cycle.openedSize + fill.time * size) / (cycle.openedSize + size);
  cycle.openFeesUsd += fillFee(fill);
  cycle.openedSize += size;
  cycle.lots.push({ size, openedAt: fill.time, feeUsd: fillFee(fill) });
}

function absoluteScore(metric: SpecialtyMetrics): number {
  if (metric.scoreStatus !== 'eligible') return 0;
  const pf = Math.min(metric.profitFactor ?? 0, 3) / 3;
  const pnl = Math.min(1, Math.log10(Math.max(1, metric.netRealizedPnl90d + 1)) / 5);
  const drawdownRatio =
    metric.grossProfit90d > 0 ? metric.maxDrawdownUsd90d / metric.grossProfit90d : 1;
  const drawdown = Math.max(0, 1 - Math.min(1, drawdownRatio));
  const payoff = Math.min(metric.payoffRatio90d ?? 0, 3) / 3;
  return Math.round(
    (pf * 0.3 +
      pnl * 0.2 +
      drawdown * 0.2 +
      ((metric.winRate90d + payoff) / 2) * 0.15 +
      metric.weeklyConsistency90d * 0.1 +
      (metric.confidence / 100) * 0.05) *
      100,
  );
}

function agentDiligence(metric: SpecialtyMetrics): Record<string, unknown> {
  const noLosses = metric.roundTripTrades90d > 0 && metric.grossLoss90d <= EPSILON;
  const feesAreUsd = metric.sourceMetadata.feesAreUsd !== false;
  return {
    performance: {
      verdict: metric.netRealizedPnl90d > 0 ? 'positive_net_performance' : 'not_positive',
      evidenceKeys: ['netRealizedPnl90d', 'roundTripTrades90d', 'fees90d'],
    },
    risk: {
      verdict: metric.maxDrawdownUsd90d > 0 ? 'drawdown_observed' : 'limited_drawdown_evidence',
      evidenceKeys: ['maxDrawdownUsd90d', 'avgLeverage', 'longBias90d'],
    },
    regime: {
      verdict:
        metric.weeklyConsistency90d >= 0.6
          ? 'consistent_across_observed_weeks'
          : 'regime_sensitive_or_limited',
      evidenceKeys: ['weeklyConsistency90d', 'activeDays90d'],
    },
    execution: {
      verdict: metric.partialSample ? 'sample_truncated' : 'complete_observed_window',
      evidenceKeys: ['sampledFills', 'partialSample', 'coverageFrom', 'coverageTo'],
    },
    critic: {
      verdict: !feesAreUsd
        ? 'unsupported_fee_currency'
        : noLosses
          ? 'anomalous_no_loss_sample'
          : metric.scoreStatus === 'eligible'
            ? 'no_blocking_anomaly'
            : 'insufficient_or_anomalous_evidence',
      evidenceKeys: [
        'scoreStatus',
        'grossLoss90d',
        'roundTripTrades90d',
        'confidence',
        'sourceMetadata.feesAreUsd',
      ],
    },
  };
}

export function computeSpecialtyMetrics(args: {
  fills: FillView[];
  positions: PositionView[];
  partialSample?: boolean;
  positionSnapshotAt?: Date;
  fillWindow?: {
    requestedStartTime: number;
    requestedEndTime: number;
    fullWindow: boolean;
    completeness: string;
    pagesFetched: number;
    rawFillsFetched: number;
    uniqueFillsFetched: number;
    retentionLimitReached: boolean;
  };
}): SpecialtyMetrics[] {
  const fills = [...args.fills].sort((a, b) => a.time - b.time);
  const totalVolume = fills.reduce((sum, fill) => sum + fillNotional(fill), 0);
  const result: SpecialtyMetrics[] = [];
  const coverageFrom = fills.length ? new Date(fills[0].time) : null;
  const coverageTo = fills.length ? new Date(fills.at(-1)?.time ?? Date.now()) : null;
  const partialSample =
    args.partialSample ?? (fills.length >= 2_000 || args.fillWindow?.fullWindow === false);

  for (const theme of MARKET_THEMES) {
    const allowed = new Set(getThemeSymbols(theme.key) ?? []);
    const themeFills = fills.filter((fill) => {
      const canonical = getCanonicalSymbol(fill.coin);
      return canonical != null && allowed.has(canonical);
    });
    if (themeFills.length === 0) continue;
    const cycles = new Map<string, PositionCycle>();
    const complete: RoundTripEvidence[] = [];
    const activeDays = new Set<string>();
    let themeVolume = 0;
    let longOpenVolume = 0;
    let shortOpenVolume = 0;
    for (const fill of themeFills) {
      const symbol = getCanonicalSymbol(fill.coin);
      if (!symbol) continue;
      const directions = positionDirections(fill.direction);
      const size = Math.abs(finite(fill.size));
      const notional = fillNotional(fill);
      let openSize = directions.opens ? size : 0;
      let openFee = directions.opens ? fillFee(fill) : 0;
      themeVolume += notional;
      activeDays.add(dayKey(fill.time));
      if (directions.closes) {
        const key = `${symbol}:${directions.closes}`;
        const cycle = cycles.get(key);
        if (cycle) {
          const closeCapacity = cycle.lots.reduce((total, lot) => total + lot.size, 0);
          const closeSize = Math.min(size, closeCapacity);
          const closeFraction = size > EPSILON ? closeSize / size : 0;
          if (directions.opens) {
            openSize = Math.max(0, size - closeSize);
            openFee = fillFee(fill) * (1 - closeFraction);
          }
          const completed = consumeCycle(
            cycle,
            closeSize,
            finite(fill.closedPnl),
            fillFee(fill) * closeFraction,
            fill.time,
          );
          if (completed) {
            complete.push(completed);
            cycles.delete(key);
          }
        }
      }
      if (directions.opens) {
        if (openSize <= EPSILON) continue;
        const openFraction = size > EPSILON ? openSize / size : 1;
        const openFill: FillView = {
          ...fill,
          size: String(openSize),
          fee: String(openFee),
        };
        const key = `${symbol}:${directions.opens}`;
        const existing = cycles.get(key);
        if (existing) addToCycle(existing, openFill);
        else cycles.set(key, createCycle(symbol, directions.opens, openFill));
        const openNotional = notional * openFraction;
        if (directions.opens === 'long') longOpenVolume += openNotional;
        else shortOpenVolume += openNotional;
      }
    }
    const grossProfit = complete
      .filter((trade) => trade.netPnlUsd > 0)
      .reduce((sum, trade) => sum + trade.netPnlUsd, 0);
    const grossLoss = Math.abs(
      complete
        .filter((trade) => trade.netPnlUsd < 0)
        .reduce((sum, trade) => sum + trade.netPnlUsd, 0),
    );
    const fees90d = complete.reduce((sum, trade) => sum + trade.feesUsd, 0);
    const grossRealized = complete.reduce((sum, trade) => sum + trade.grossPnlUsd, 0);
    const netRealized = complete.reduce((sum, trade) => sum + trade.netPnlUsd, 0);
    const wins = complete.filter((trade) => trade.netPnlUsd > EPSILON);
    const losses = complete.filter((trade) => trade.netPnlUsd < -EPSILON);
    let cumulative = 0;
    let peak = 0;
    let maxDrawdown = 0;
    const weeklyPnl = new Map<string, number>();
    const performanceSeries = complete.map((trade) => {
      cumulative += trade.netPnlUsd;
      peak = Math.max(peak, cumulative);
      const drawdown = peak - cumulative;
      maxDrawdown = Math.max(maxDrawdown, drawdown);
      weeklyPnl.set(
        weekKey(Date.parse(trade.closedAt)),
        (weeklyPnl.get(weekKey(Date.parse(trade.closedAt))) ?? 0) + trade.netPnlUsd,
      );
      return { at: trade.closedAt, cumulativeNetPnlUsd: cumulative, drawdownUsd: drawdown };
    });
    const contribution = new Map<string, { netPnlUsd: number; roundTrips: number }>();
    for (const trade of complete) {
      const current = contribution.get(trade.symbol) ?? { netPnlUsd: 0, roundTrips: 0 };
      current.netPnlUsd += trade.netPnlUsd;
      current.roundTrips += 1;
      contribution.set(trade.symbol, current);
    }
    const profitFactor = grossLoss > EPSILON ? grossProfit / grossLoss : null;
    const avgWin = wins.length ? grossProfit / wins.length : 0;
    const avgLoss = losses.length ? grossLoss / losses.length : 0;
    const payoffRatio = avgLoss > EPSILON ? avgWin / avgLoss : null;
    const totalDirectionalVolume = longOpenVolume + shortOpenVolume;
    const feeTokens = [...new Set(themeFills.map((fill) => fill.feeToken.toUpperCase()))];
    const feesAreUsd = feeTokens.every((token) => token === 'USDC');
    const weeklyConsistency = weeklyPnl.size
      ? [...weeklyPnl.values()].filter((value) => value > 0).length / weeklyPnl.size
      : 0;
    const volumeShare = totalVolume > 0 ? themeVolume / totalVolume : 0;
    const anomaly =
      !feesAreUsd ||
      (complete.length >= MIN_ROUND_TRIPS && losses.length < MIN_LOSSES_FOR_ELIGIBILITY);
    const qualified =
      !partialSample &&
      !anomaly &&
      complete.length >= MIN_ROUND_TRIPS &&
      activeDays.size >= MIN_ACTIVE_DAYS &&
      netRealized > 0 &&
      volumeShare >= MIN_THEME_VOLUME_SHARE;
    const status: SpecialtyStatus = qualified
      ? 'qualified'
      : complete.length >= Math.floor(MIN_ROUND_TRIPS / 2) || activeDays.size >= 5
        ? 'observing'
        : 'insufficient';
    const scoreStatus: SpecialtyScoreStatus = anomaly
      ? 'anomaly'
      : qualified
        ? 'eligible'
        : status === 'observing'
          ? 'observing'
          : 'insufficient';
    const currentThemePositions = args.positions.flatMap((position) => {
      const canonical = getCanonicalSymbol(position.coin);
      return canonical && allowed.has(canonical)
        ? [
            {
              symbol: canonical,
              side: position.side,
              notionalUsd: Math.abs(finite(position.positionValue)),
              leverage: position.leverage.value,
            },
          ]
        : [];
    });
    const holdingWeight = complete.reduce(
      (sum, trade) => sum + trade.holdingMinutes * trade.size,
      0,
    );
    const holdingSize = complete.reduce((sum, trade) => sum + trade.size, 0);
    const currentLeverages = currentThemePositions.map((position) => position.leverage);
    const metric: SpecialtyMetrics = {
      themeKey: theme.key,
      catalogVersion: MARKET_CATALOG_VERSION,
      status,
      scoreStatus,
      metricVersion: TRUSTED_METRIC_VERSION,
      score: 0,
      confidence: confidenceScore({
        roundTrips: complete.length,
        activeDays: activeDays.size,
        partialSample,
      }),
      realizedPnl90d: grossRealized,
      netRealizedPnl90d: netRealized,
      fees90d,
      grossProfit90d: grossProfit,
      grossLoss90d: grossLoss,
      profitFactor,
      winRate90d: complete.length ? wins.length / complete.length : 0,
      payoffRatio90d: payoffRatio,
      maxDrawdownUsd90d: maxDrawdown,
      activeDays90d: activeDays.size,
      closedTrades90d: complete.length,
      roundTripTrades90d: complete.length,
      avgHoldingMinutes: holdingSize > 0 ? Math.round(holdingWeight / holdingSize) : null,
      avgLeverage: currentLeverages.length
        ? currentLeverages.reduce((sum, value) => sum + value, 0) / currentLeverages.length
        : null,
      longBias90d:
        totalDirectionalVolume > 0
          ? (longOpenVolume - shortOpenVolume) / totalDirectionalVolume
          : null,
      themeVolumeUsd90d: themeVolume,
      themeVolumeShare90d: volumeShare,
      weeklyConsistency90d: weeklyConsistency,
      sampledFills: fills.length,
      partialSample,
      coverageFrom,
      coverageTo,
      positionSnapshotAt: args.positionSnapshotAt ?? null,
      sourceMetadata: {
        source: 'hyperliquid.userFillsByTime',
        metricVersion: TRUSTED_METRIC_VERSION,
        feeTokens,
        feesAreUsd,
        requestedStartTime: args.fillWindow?.requestedStartTime ?? null,
        requestedEndTime: args.fillWindow?.requestedEndTime ?? null,
        fullWindow: args.fillWindow?.fullWindow ?? !partialSample,
        completeness: args.fillWindow?.completeness ?? (partialSample ? 'unknown' : 'complete'),
        pagesFetched: args.fillWindow?.pagesFetched ?? 1,
        rawFillsFetched: args.fillWindow?.rawFillsFetched ?? fills.length,
        uniqueFillsFetched: args.fillWindow?.uniqueFillsFetched ?? fills.length,
        retentionLimitReached: args.fillWindow?.retentionLimitReached ?? false,
        fillsObserved: themeFills.length,
        completeRoundTrips: complete.length,
      },
      performanceSeries,
      assetContributions: [...contribution.entries()]
        .map(([symbol, value]) => ({ symbol, ...value }))
        .sort((a, b) => b.netPnlUsd - a.netPnlUsd),
      recentRoundTrips: complete.slice(-20).reverse(),
      agentDiligence: {},
      currentThemePositions,
    };
    metric.agentDiligence = agentDiligence(metric);
    metric.score = absoluteScore(metric);
    result.push(metric);
  }
  return result;
}

function percentile(values: number[], value: number, inverse = false): number {
  if (values.length <= 1) return 50;
  const sorted = [...values].sort((a, b) => a - b);
  const below = sorted.filter((candidate) => candidate < value).length;
  const same = sorted.filter((candidate) => candidate === value).length;
  const rank = ((below + Math.max(0, same - 1) / 2) / (sorted.length - 1)) * 100;
  return inverse ? 100 - rank : rank;
}

export function scoreSpecialtyGroup<T extends SpecialtyMetrics>(rows: T[]): T[] {
  const eligible = rows.filter((row) => row.scoreStatus === 'eligible');
  if (eligible.length < 10) return rows.map((row) => ({ ...row, score: absoluteScore(row) }));
  const pnl = eligible.map((row) => row.netRealizedPnl90d);
  const drawdown = eligible.map((row) => row.maxDrawdownUsd90d);
  return rows.map((row) => {
    const absolute = absoluteScore(row);
    if (row.scoreStatus !== 'eligible') return { ...row, score: 0 };
    const peer =
      percentile(pnl, row.netRealizedPnl90d) * 0.55 +
      percentile(drawdown, row.maxDrawdownUsd90d, true) * 0.45;
    return { ...row, score: Math.round(absolute * 0.7 + peer * 0.3) };
  });
}
