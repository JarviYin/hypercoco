import type { RwaSector } from './hip3-rwa.js';
import type { KolBadge } from './kol-registry.js';
import type { LeadTraderProfile } from './lead-profiles.js';

/**
 * Pure ranking + activity math for the v2.0 board. No I/O: everything here is
 * deterministic and unit-tested. The score is deliberately size-neutral: there
 * is no equity bonus, so an active $100K compounder can outrank a dormant $50M
 * whale, and market-maker bots and withdrawn wallets are decayed hard.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type HistPoint = [number, string | number];
export type PortfolioPeriods = ReadonlyArray<
  readonly [
    string,
    {
      accountValueHistory?: ReadonlyArray<HistPoint>;
      pnlHistory?: ReadonlyArray<HistPoint>;
      vlm?: string;
    },
  ]
>;

export interface FillLike {
  coin: string;
  px: string;
  size: string;
  closedPnl: string;
  direction: string;
  time: number;
  oid: number;
}

export type SignalAction = 'OPEN' | 'ADD' | 'REDUCE' | 'CLOSE' | 'HOLD';

export interface LeadSignal {
  id: string;
  time: number;
  coin: string;
  side: 'LONG' | 'SHORT';
  action: SignalAction;
  notionalUsd: number;
  price: number;
  leverage: number | null;
}

export interface LeadPositionMeta {
  coin: string;
  side: 'LONG' | 'SHORT';
  notionalUsd: number;
  leverage: number;
  entryPx: number;
  markPx: number;
}

/** Persisted per-wallet enrichment (Redis, no schema migration). */
export interface LeadMeta {
  version: 2;
  updatedAt: number;
  fullAt: number | null;
  totalEquity: number | null;
  lastActiveAt: number | null;
  tradesPerDay7d: number | null;
  tradesPerDay30d: number | null;
  openFrequency7d: number | null;
  orders7d: number | null;
  positionCount: number | null;
  effectiveLeverage: number | null;
  /** Smallest position notional / equity: drives min-viable-capital maths. */
  minPositionFraction: number | null;
  topCoins: string[];
  roi30dPct: number | null;
  sharpeRatio: number | null;
  maxDrawdown30d: number | null;
  winRate30d: number | null;
  avgHoldMinutes?: number | null;
  profitFactor30d?: number | null;
  singleTradeOutlier?: number | null;
  followerSimRoi30dPct?: number | null;
  followerSimWinRatePct?: number | null;
  followerSimTrades30d?: number | null;
  rwaVolumeSharePct?: number;
  rwaSimRoi30dPct?: number | null;
  rwaTrades30d?: number;
  rwaPositionCount?: number;
  rwaTopCoins?: string[];
  rwaSectors?: RwaSector[];
  positions: LeadPositionMeta[];
  signals: LeadSignal[];
}

export interface ActivitySummary {
  lastActiveAt: number | null;
  orders: number;
  tradesPerDay: number | null;
  openOrders: number;
  openFrequency: number | null;
  topCoins: string[];
  winRate: number | null;
}

function finite(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function isOpenDirection(direction: string): boolean {
  const d = direction.toLowerCase();
  return d.startsWith('open') || d.includes('> long') || d.includes('> short');
}

/**
 * Hyperliquid spot pairs are named `TOKEN/USDC` or `@<index>`, whereas core
 * perps use bare symbols (`BTC`) and HIP-3 perps use `<dex>:<SYMBOL>`.
 * Exclude spot pairs from perp activity metrics and signal streams.
 */
export function isPerpCoin(coin: string): boolean {
  const trimmed = coin.trim();
  return trimmed.length > 0 && !trimmed.includes('/') && !trimmed.startsWith('@');
}

/**
 * Activity over a trailing window. Fills are grouped by distinct `oid`, so one
 * market sweep that prints forty partial fills counts as ONE order, not forty.
 * When the fill list is truncated by the API cap, the rate is computed over the
 * span actually observed instead of the nominal window.
 */
export function summarizeFillActivity(
  fills: readonly FillLike[],
  now: number,
  windowDays: number,
  opts: { truncated?: boolean } = {},
): ActivitySummary {
  const perpFills = fills.filter((fill) => isPerpCoin(fill.coin));
  const windowStart = now - windowDays * DAY_MS;
  const inWindow = perpFills.filter(
    (fill) => fill.time >= windowStart && fill.time <= now + HOUR_MS,
  );
  const lastActiveAt = perpFills.length ? Math.max(...perpFills.map((fill) => fill.time)) : null;
  if (inWindow.length === 0) {
    return {
      lastActiveAt,
      orders: 0,
      tradesPerDay: 0,
      openOrders: 0,
      openFrequency: 0,
      topCoins: [],
      winRate: null,
    };
  }
  const orders = new Set<number>();
  const openOrders = new Set<number>();
  const volumeByCoin = new Map<string, number>();
  let wins = 0;
  let closes = 0;
  let oldest = Number.POSITIVE_INFINITY;
  for (const fill of inWindow) {
    orders.add(fill.oid);
    if (isOpenDirection(fill.direction)) openOrders.add(fill.oid);
    oldest = Math.min(oldest, fill.time);
    volumeByCoin.set(
      fill.coin,
      (volumeByCoin.get(fill.coin) ?? 0) + Math.abs(finite(fill.px) * finite(fill.size)),
    );
    const pnl = finite(fill.closedPnl);
    if (pnl !== 0) {
      closes += 1;
      if (pnl > 0) wins += 1;
    }
  }
  const observedFrom = opts.truncated ? Math.max(windowStart, oldest) : windowStart;
  const spanDays = Math.max(1 / 24, (now - observedFrom) / DAY_MS);
  return {
    lastActiveAt,
    orders: orders.size,
    tradesPerDay: orders.size / spanDays,
    openOrders: openOrders.size,
    openFrequency: openOrders.size / spanDays,
    topCoins: [...volumeByCoin.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([coin]) => coin),
    winRate: closes > 0 ? wins / closes : null,
  };
}

/** Group raw fills into recent order-level signals for the live stream. */
export function deriveSignals(
  fills: readonly FillLike[],
  positions: readonly LeadPositionMeta[],
  limit = 8,
): LeadSignal[] {
  const byOid = new Map<number, FillLike[]>();
  for (const fill of fills) {
    if (!isPerpCoin(fill.coin)) continue;
    const group = byOid.get(fill.oid) ?? [];
    group.push(fill);
    byOid.set(fill.oid, group);
  }
  const held = new Map(positions.map((position) => [position.coin, position]));
  const signals: LeadSignal[] = [];
  for (const [oid, group] of byOid) {
    const first = group[0];
    if (!first) continue;
    const direction = first.direction.toLowerCase();
    const size = group.reduce((sum, fill) => sum + Math.abs(finite(fill.size)), 0);
    const notional = group.reduce(
      (sum, fill) => sum + Math.abs(finite(fill.px) * finite(fill.size)),
      0,
    );
    if (size <= 0 || notional <= 0) continue;
    const time = Math.max(...group.map((fill) => fill.time));
    const opens = isOpenDirection(direction);
    // Flips read "Long > Short": the NEW side is whatever follows the arrow.
    const opened = direction.includes('>') ? (direction.split('>')[1] ?? '') : direction;
    const closesLong = direction.includes('close long');
    const side: 'LONG' | 'SHORT' = opens
      ? opened.includes('short')
        ? 'SHORT'
        : 'LONG'
      : closesLong
        ? 'LONG'
        : 'SHORT';
    const stillHeld = held.get(first.coin);
    const action: SignalAction = opens ? 'OPEN' : stillHeld ? 'REDUCE' : 'CLOSE';
    signals.push({
      id: `${first.coin}:${oid}`,
      time,
      coin: first.coin,
      side,
      action,
      notionalUsd: notional,
      price: notional / size,
      leverage: stillHeld?.leverage ?? null,
    });
  }
  signals.sort((a, b) => b.time - a.time);
  // A second OPEN on a coin already opened earlier in the window is an ADD.
  const seenOpen = new Set<string>();
  for (const signal of [...signals].reverse()) {
    if (signal.action !== 'OPEN') continue;
    const key = `${signal.coin}:${signal.side}`;
    if (seenOpen.has(key)) signal.action = 'ADD';
    seenOpen.add(key);
  }
  return signals.slice(0, limit);
}

export interface ReturnStats {
  dailyReturns: number;
  sharpeRatio: number | null;
  maxDrawdown: number | null;
  roi30dPct: number | null;
}

function lastPerDay(history: ReadonlyArray<HistPoint> | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const point of history ?? []) {
    const value = Number(point[1]);
    if (!Number.isFinite(value)) continue;
    out.set(new Date(point[0]).toISOString().slice(0, 10), value);
  }
  return out;
}

/**
 * Deposit-adjusted daily return series from Hyperliquid's `portfolio` month
 * window: r_t = dPnL_t / equity_{t-1}. Sharpe is annualised on 365 days.
 */
export function computeReturnStats(periods: PortfolioPeriods | undefined | null): ReturnStats {
  const empty: ReturnStats = {
    dailyReturns: 0,
    sharpeRatio: null,
    maxDrawdown: null,
    roi30dPct: null,
  };
  const month = periods?.find((entry) => entry[0] === 'month')?.[1];
  if (!month) return empty;
  const pnl = lastPerDay(month.pnlHistory);
  const equity = lastPerDay(month.accountValueHistory);
  const days = [...pnl.keys()].filter((day) => equity.has(day)).sort();
  if (days.length < 4) return empty;
  const peakEquity = Math.max(...days.map((day) => equity.get(day) ?? 0));
  const floor = Math.max(100, peakEquity * 0.02);
  const returns: number[] = [];
  for (let i = 1; i < days.length; i += 1) {
    const prev = days[i - 1] as string;
    const cur = days[i] as string;
    const base = Math.max(equity.get(prev) ?? 0, floor);
    const delta = (pnl.get(cur) ?? 0) - (pnl.get(prev) ?? 0);
    returns.push(Math.max(-1, Math.min(5, delta / base)));
  }
  if (returns.length < 3) return empty;
  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
  const std = Math.sqrt(variance);
  let sharpe: number | null = null;
  if (returns.length >= 7) {
    sharpe = std > 1e-9 ? (mean / std) * Math.sqrt(365) : mean > 0 ? 10 : 0;
    sharpe = Math.max(-5, Math.min(10, sharpe));
  }
  let curve = 1;
  let peak = 1;
  let maxDrawdown = 0;
  for (const r of returns) {
    curve *= 1 + r;
    peak = Math.max(peak, curve);
    maxDrawdown = Math.max(maxDrawdown, peak > 0 ? (peak - curve) / peak : 0);
  }
  return {
    dailyReturns: returns.length,
    sharpeRatio: sharpe,
    maxDrawdown,
    roi30dPct: (curve - 1) * 100,
  };
}

export interface SteadyAlphaInput {
  pnlDay: number | null;
  pnlWeek: number | null;
  pnlMonth: number | null;
  pnlAllTime: number | null;
  volumeDay: number | null;
  volumeWeek: number | null;
  perpEquity: number | null;
  meta: LeadMeta | null;
  isInstitutionalMm?: boolean;
  now?: number;
}

export type ActivityState = 'ACTIVE' | 'RECENT' | 'IDLE' | 'DORMANT';

export interface SteadyAlphaResult {
  score: number;
  basis: 'full' | 'provisional';
  activityState: ActivityState;
  totalEquity: number;
  roi30dPct: number | null;
  tags: string[];
  components: { sharpe: number; freq: number; dd: number; roi: number; fit: number; decay: number };
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function frequencyPoints(perDay: number): number {
  if (perDay <= 0) return 0;
  if (perDay < 0.3) return (perDay / 0.3) * 12;
  if (perDay < 1) return 12 + ((perDay - 0.3) / 0.7) * 6;
  if (perDay <= 12) return 22 + 3 * clamp((perDay - 1) / 3, 0, 1);
  if (perDay <= 40) return 25 - ((perDay - 12) / 28) * 13;
  return 5;
}

function recencyDecay(hoursSince: number | null): { decay: number; state: ActivityState } {
  if (hoursSince == null) return { decay: 0.35, state: 'DORMANT' };
  if (hoursSince < 12) return { decay: 1, state: 'ACTIVE' };
  if (hoursSince < 48) return { decay: 0.92, state: 'RECENT' };
  if (hoursSince < 168) return { decay: 0.72, state: 'IDLE' };
  return { decay: 0.35, state: 'DORMANT' };
}

/** Best-effort ROI when the portfolio series has not been fetched yet. */
export function approximateRoi30dPct(pnlMonth: number | null, equity: number): number | null {
  if (pnlMonth == null || !Number.isFinite(pnlMonth) || equity <= 0) return null;
  const base = Math.max(equity - pnlMonth, equity * 0.25, 1);
  return clamp((pnlMonth / base) * 100, -100, 5000);
}

export function computeSteadyAlphaScore(input: SteadyAlphaInput): SteadyAlphaResult {
  const now = input.now ?? Date.now();
  const meta = input.meta;
  const basis: 'full' | 'provisional' = meta?.fullAt != null ? 'full' : 'provisional';
  const totalEquity = meta?.totalEquity ?? input.perpEquity ?? 0;
  const day = input.pnlDay ?? 0;
  const week = input.pnlWeek ?? 0;
  const month = input.pnlMonth ?? 0;
  const roi30dPct = meta?.roi30dPct ?? approximateRoi30dPct(input.pnlMonth, totalEquity);

  // Consistency: Sharpe plus multi-window green streak.
  const streak = (day > 0 ? 3 : 0) + (week > 0 ? 4 : 0) + (month > 0 ? 3 : 0);
  const sharpeCore =
    meta?.sharpeRatio != null
      ? clamp((meta.sharpeRatio / 3.2) * 20, 0, 20)
      : month > 0 && week > 0
        ? 8
        : month > 0
          ? 4
          : 0;
  const sharpe = sharpeCore + streak;

  // Activity cadence.
  const volumeDay = input.volumeDay ?? 0;
  const volumeWeek = input.volumeWeek ?? 0;
  const perDay = meta?.tradesPerDay7d ?? (volumeDay > 0 ? 6 : volumeWeek > 0 ? 1.5 : 0);
  const freq = frequencyPoints(perDay);

  // Drawdown and leverage control.
  const ddFraction = meta?.maxDrawdown30d ?? null;
  const ddPoints =
    ddFraction == null
      ? 5
      : ddFraction <= 0.08
        ? 10
        : ddFraction <= 0.18
          ? 7
          : ddFraction <= 0.3
            ? 3
            : 0;
  const lev = meta?.effectiveLeverage ?? null;
  const levPoints =
    lev == null ? 5 : lev <= 0.05 ? 4 : lev <= 4.5 ? 10 : lev <= 8 ? 6 : lev <= 10 ? 3 : 1;
  const dd = ddPoints + levPoints;

  // Size-neutral compounding: no raw equity bonus.
  const roiPoints = clamp(Math.log10(1 + Math.max(0, roi30dPct ?? 0)) * 7.5, 0, 12);
  const roi = roiPoints + ((input.pnlAllTime ?? 0) > 0 ? 3 : 0);

  // Retail copyability: concentrated books clear the $10 minimum.
  const positions = meta?.positionCount ?? null;
  const fit =
    positions == null ? 6 : positions === 0 ? 4 : positions <= 8 ? 10 : positions <= 15 ? 6 : 2;

  const hours = meta?.lastActiveAt != null ? (now - meta.lastActiveAt) / HOUR_MS : null;
  const provisionalHours = hours != null ? hours : volumeDay > 0 ? 18 : volumeWeek > 0 ? 72 : null;
  const { decay: recency, state } = recencyDecay(provisionalHours);

  const tags: string[] = [];
  let penalty = 1;
  if (totalEquity <= 100) {
    penalty *= 0.1;
    tags.push('NO_EQUITY');
  }
  if (input.isInstitutionalMm) {
    penalty *= 0.25;
    tags.push('INSTITUTIONAL_MM');
  }
  if ((positions ?? 0) > 20) {
    penalty *= 0.5;
    tags.push('HFT_MM_RISK');
  }
  if (perDay > 50) {
    penalty *= 0.6;
    tags.push('HFT_LATENCY_RISK');
  }
  if (state === 'DORMANT') tags.push('DORMANT');

  const raw = (sharpe + freq + dd + roi + fit) * recency * penalty;
  return {
    score: Math.round(clamp(raw, 1, 99)),
    basis,
    activityState: state,
    totalEquity,
    roi30dPct,
    tags,
    components: { sharpe, freq, dd, roi, fit, decay: recency * penalty },
  };
}

export interface SimPosition {
  coin: string;
  side: 'LONG' | 'SHORT';
  leadNotionalUsd: number;
  leadLeverage: number;
  markPx: number;
}

export interface SimPositionResult {
  coin: string;
  side: 'LONG' | 'SHORT';
  leadNotionalUsd: number;
  leadFractionPct: number;
  targetNotionalUsd: number;
  leverage: number;
  status: 'FILLED' | 'SKIPPED';
  reason: string;
  markPx: number;
  estFeeUsd: number;
}

export const HL_MIN_NOTIONAL_USD = 10;
/** 4.5 bps HL taker + 1.0 bps HyperCoco builder fee. */
export const SIM_FEE_BPS = 5.5;

export interface SimSummary {
  positions: SimPositionResult[];
  passCount: number;
  skipCount: number;
  estFeeUsd: number;
  recommendedRatioPct: number | null;
  fullyCopyable: boolean;
  minViableCapitalUsd: number | null;
}

/** Deterministic copy sizing for a hypothetical follower (mirrors computeTargetSize). */
export function simulateCopy(args: {
  positions: readonly SimPosition[];
  leadEquityUsd: number;
  capitalUsd: number;
  ratio: number;
  maxLeverage: number;
}): SimSummary {
  const { positions, leadEquityUsd, capitalUsd, ratio, maxLeverage } = args;
  const results: SimPositionResult[] = positions.map((position) => {
    const fraction = leadEquityUsd > 0 ? position.leadNotionalUsd / leadEquityUsd : 0;
    const target = fraction * capitalUsd * ratio;
    const leverage = Math.max(1, Math.min(Math.floor(position.leadLeverage) || 1, maxLeverage));
    const ok = target >= HL_MIN_NOTIONAL_USD;
    return {
      coin: position.coin,
      side: position.side,
      leadNotionalUsd: position.leadNotionalUsd,
      leadFractionPct: fraction * 100,
      targetNotionalUsd: ok ? target : 0,
      leverage,
      status: ok ? 'FILLED' : 'SKIPPED',
      reason: ok ? 'ok' : `target $${target.toFixed(2)} < HL min $${HL_MIN_NOTIONAL_USD}`,
      markPx: position.markPx,
      estFeeUsd: ok ? (target * SIM_FEE_BPS) / 10_000 : 0,
    };
  });
  const fractions = positions
    .map((p) => (leadEquityUsd > 0 ? p.leadNotionalUsd / leadEquityUsd : 0))
    .filter((f) => f > 0);
  const smallest = fractions.length ? Math.min(...fractions) : null;
  let recommendedRatioPct: number | null = null;
  let fullyCopyable = false;
  let minViableCapitalUsd: number | null = null;
  if (smallest != null && capitalUsd > 0) {
    const neededRatio = HL_MIN_NOTIONAL_USD / (smallest * capitalUsd);
    fullyCopyable = neededRatio <= 1;
    recommendedRatioPct = Math.max(1, Math.min(100, Math.ceil(neededRatio * 100)));
    minViableCapitalUsd = Math.ceil(HL_MIN_NOTIONAL_USD / (smallest * Math.max(ratio, 0.01)));
  }
  return {
    positions: results,
    passCount: results.filter((r) => r.status === 'FILLED').length,
    skipCount: results.filter((r) => r.status === 'SKIPPED').length,
    estFeeUsd: results.reduce((sum, r) => sum + r.estFeeUsd, 0),
    recommendedRatioPct,
    fullyCopyable,
    minViableCapitalUsd,
  };
}

export interface LeaderboardWalletExtras {
  totalEquity: number;
  roi30dPct: number | null;
  sharpeRatio: number | null;
  winRate30d: number | null;
  maxDrawdown30d: number | null;
  tradesPerDay: number | null;
  openFrequency: number | null;
  lastActiveAt: string | null;
  positionCount: number | null;
  effectiveLeverage: number | null;
  singleTradeOutlier: number | null;
  dataStaleHours: number | null;
  topCoins: string[];
  steadyAlphaScore: number;
  copyable: boolean;
  excludeReasons: string[];
  avgHoldMinutes: number | null;
  profitFactor30d: number | null;
  followerSimRoi30dPct: number | null;
  followerSimWinRatePct: number | null;
  followerSimTrades30d: number | null;
  copyableAlphaScore: number;
  isRwaSpecialist: boolean;
  rwaAlphaScore: number;
  rwaVolumeSharePct: number;
  rwaSimRoi30dPct: number | null;
  rwaTrades30d: number;
  rwaPositionCount: number;
  rwaTopCoins: string[];
  rwaSectors: RwaSector[];
  leadProfile: LeadTraderProfile | null;
  scoreBasis: 'full' | 'provisional';
  activityState: ActivityState;
  tags: string[];
  hlDisplayName: string | null;
  kol: KolBadge | null;
  boutiqueEligible?: boolean;
  steadyGrade?: 'S' | 'A+' | 'A' | 'B';
  steadyHighlights?: string[];
}
