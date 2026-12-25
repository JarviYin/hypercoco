/**
 * Per-position copy-trade sizing simulator & smart ratio recommender.
 *
 * Mirrors backend `computeTargetSize()` (`src/follows/sizing.ts`):
 *   target_notional = (lead_notional / lead_equity) * follower_equity * notionalRatio
 *   eligible        = target_notional >= HL_MIN_NOTIONAL_USD ($10)
 *
 * Pure & deterministic — zero network/DOM dependencies.
 */

export const HL_MIN_NOTIONAL_USD = 10;

export interface LeadPositionInput {
  coin: string;
  side: string;
  notionalUsd: number;
  leverage: number;
}

export interface CopySizingInput {
  leadPositions: LeadPositionInput[];
  leadEquityUsd: number;
  followerEquityUsd: number;
  /** Follower copy ratio as decimal in (0, 1], e.g. 0.25 for 25%. */
  notionalRatio: number;
  minNotionalUsd?: number;
}

export interface SimulatedPosition {
  coin: string;
  side: string;
  notionalUsd: number;
  leverage: number;
  leadFraction: number;
  scaledNotionalUsd: number;
  eligible: boolean;
}

export interface CopySizingResult {
  eligibleCount: number;
  totalCount: number;
  eligibleSharePct: number;
  medianScaledNotionalUsd: number;
  largestScaledNotionalUsd: number;
  /**
   * Lowest integer ratio in [1..100] where the lead's median position (or, if
   * median still falls short at 100%, the lead's largest position) reaches the
   * $10 HL minimum. Null if even 100% falls short or inputs are insufficient.
   */
  recommendedRatioPct: number | null;
  /** Number of positions that would clear $10 at `recommendedRatioPct`. */
  recommendedEligibleCount: number;
  /**
   * Minimum follower USDC required at the current `notionalRatio` for the lead's
   * median position to reach $10. Null when no open positions or invalid inputs.
   */
  minViableUsdc: number | null;
  /**
   * True when the lead holds >= 15 open positions with low per-position
   * concentration (spray-and-pray profile that frequently triggers <$10 skips
   * for smaller follower balances).
   */
  isSprayWhale: boolean;
  positions: SimulatedPosition[];
}

function medianOf(sortedAsc: number[]): number {
  const n = sortedAsc.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sortedAsc[mid];
  return (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;
}

function lowestIntegerRatioPct(
  leadFraction: number,
  followerEquityUsd: number,
  minNotionalUsd: number,
): number | null {
  if (
    !Number.isFinite(leadFraction) ||
    leadFraction <= 0 ||
    !Number.isFinite(followerEquityUsd) ||
    followerEquityUsd <= 0
  ) {
    return null;
  }
  const exactRatio = minNotionalUsd / (leadFraction * followerEquityUsd);
  if (!Number.isFinite(exactRatio) || exactRatio <= 0) return null;
  const pct = Math.max(1, Math.ceil(exactRatio * 100 - 1e-9));
  if (pct > 100) return null;
  // Double-check boundary against floating-point rounding
  if (leadFraction * followerEquityUsd * (pct / 100) + 1e-9 < minNotionalUsd) {
    return pct + 1 <= 100 ? pct + 1 : null;
  }
  return pct;
}

export function simulateCopySizing(input: CopySizingInput): CopySizingResult {
  const minNotionalUsd =
    input.minNotionalUsd != null && Number.isFinite(input.minNotionalUsd) && input.minNotionalUsd > 0
      ? input.minNotionalUsd
      : HL_MIN_NOTIONAL_USD;

  const validLeadEquity = Number.isFinite(input.leadEquityUsd) && input.leadEquityUsd > 0;
  const validFollowerEquity = Number.isFinite(input.followerEquityUsd) && input.followerEquityUsd > 0;
  const validRatio = Number.isFinite(input.notionalRatio) && input.notionalRatio > 0;

  const cleanPositions = (input.leadPositions ?? [])
    .map((p) => ({
      coin: String(p.coin || ''),
      side: String(p.side || ''),
      notionalUsd: Number.isFinite(Number(p.notionalUsd)) ? Math.abs(Number(p.notionalUsd)) : 0,
      leverage: Number.isFinite(Number(p.leverage)) && Number(p.leverage) > 0 ? Number(p.leverage) : 1,
    }))
    .filter((p) => p.notionalUsd > 0);

  const totalCount = cleanPositions.length;

  if (totalCount === 0) {
    return {
      eligibleCount: 0,
      totalCount: 0,
      eligibleSharePct: 0,
      medianScaledNotionalUsd: 0,
      largestScaledNotionalUsd: 0,
      recommendedRatioPct: null,
      recommendedEligibleCount: 0,
      minViableUsdc: null,
      isSprayWhale: false,
      positions: [],
    };
  }

  const simulated: SimulatedPosition[] = cleanPositions.map((p) => {
    const leadFraction = validLeadEquity ? p.notionalUsd / input.leadEquityUsd : 0;
    const scaledNotionalUsd =
      validLeadEquity && validFollowerEquity && validRatio
        ? leadFraction * input.followerEquityUsd * input.notionalRatio
        : 0;
    const eligible = scaledNotionalUsd >= minNotionalUsd;
    return {
      coin: p.coin,
      side: p.side,
      notionalUsd: p.notionalUsd,
      leverage: p.leverage,
      leadFraction,
      scaledNotionalUsd,
      eligible,
    };
  });

  const eligibleCount = simulated.filter((p) => p.eligible).length;
  const eligibleSharePct = Math.round((eligibleCount / totalCount) * 100);

  const sortedScaled = simulated.map((p) => p.scaledNotionalUsd).sort((a, b) => a - b);
  const medianScaledNotionalUsd = medianOf(sortedScaled);
  const largestScaledNotionalUsd = sortedScaled[sortedScaled.length - 1] ?? 0;

  const sortedFractions = simulated.map((p) => p.leadFraction).sort((a, b) => a - b);
  const medianLeadFraction = medianOf(sortedFractions);
  const maxLeadFraction = sortedFractions[sortedFractions.length - 1] ?? 0;

  // Spray-whale detection: >= 15 positions with low per-position concentration
  const totalOpenNotional = cleanPositions.reduce((sum, p) => sum + p.notionalUsd, 0);
  const sortedNotionals = cleanPositions.map((p) => p.notionalUsd).sort((a, b) => a - b);
  const maxNotional = sortedNotionals[sortedNotionals.length - 1] ?? 0;
  const medianNotional = medianOf(sortedNotionals);
  const topPositionShare = totalOpenNotional > 0 ? maxNotional / totalOpenNotional : 0;
  const medianPositionShare = totalOpenNotional > 0 ? medianNotional / totalOpenNotional : 0;
  const isSprayWhale = totalCount >= 15 && topPositionShare < 0.45 && medianPositionShare < 0.1;

  // Recommended ratio: prefer lowest integer ratio [1..100] where median position
  // clears $10; if even 100% can't clear the median, fall back to largest position.
  let recommendedRatioPct: number | null = null;
  if (validLeadEquity && validFollowerEquity) {
    recommendedRatioPct =
      lowestIntegerRatioPct(medianLeadFraction, input.followerEquityUsd, minNotionalUsd) ??
      lowestIntegerRatioPct(maxLeadFraction, input.followerEquityUsd, minNotionalUsd);
  }

  const recommendedEligibleCount =
    recommendedRatioPct != null && validLeadEquity && validFollowerEquity
      ? simulated.filter(
          (p) =>
            p.leadFraction * input.followerEquityUsd * (recommendedRatioPct! / 100) + 1e-9 >=
            minNotionalUsd,
        ).length
      : 0;

  // Min viable USDC at the current ratio for the lead's median position to reach $10
  const minViableUsdc =
    validLeadEquity && validRatio && medianLeadFraction > 0
      ? Math.ceil(minNotionalUsd / (medianLeadFraction * input.notionalRatio))
      : null;

  return {
    eligibleCount,
    totalCount,
    eligibleSharePct,
    medianScaledNotionalUsd,
    largestScaledNotionalUsd,
    recommendedRatioPct,
    recommendedEligibleCount,
    minViableUsdc,
    isSprayWhale,
    positions: simulated,
  };
}

/* ───────────────────────── Sim Copy (模拟跟单) ───────────────────────── */

/** Hyperliquid builder + taker fee approximation applied on simulated entries. */
export const SIM_FEE_BPS = 5.5;

export interface SimPositionInput extends LeadPositionInput {
  entryPx?: number | null;
}

export interface SimFill {
  coin: string;
  side: string;
  leverage: number;
  leadNotionalUsd: number;
  scaledNotionalUsd: number;
  status: 'filled' | 'skipped';
  reason: string | null;
  feeUsd: number;
  entryPx: number | null;
  sizeCoin: number | null;
}

export interface SimBuildResult {
  fills: SimFill[];
  filledCount: number;
  skippedCount: number;
  feesUsd: number;
  deployedUsd: number;
}

export type RiskProfile = 'conservative' | 'balanced' | 'aggressive';

/** Recommended fixed-order defaults ($XX/trade & max concurrent positions) for a given capital. */
export function fixedOrderDefaults(
  capitalUsd: number,
  riskProfile: RiskProfile = 'balanced',
): { fixedOrderUsd: number; maxOpenPositions: number; maxLeverage: number; stopLossPct: number } {
  const cap = Number.isFinite(capitalUsd) && capitalUsd > 0 ? capitalUsd : 1000;
  if (riskProfile === 'conservative') {
    return {
      fixedOrderUsd: Math.min(50_000, Math.max(15, Math.round(cap * 0.03))),
      maxOpenPositions: 3,
      maxLeverage: 3,
      stopLossPct: 4,
    };
  }
  if (riskProfile === 'aggressive') {
    return {
      fixedOrderUsd: Math.min(50_000, Math.max(30, Math.round(cap * 0.08))),
      maxOpenPositions: 8,
      maxLeverage: 10,
      stopLossPct: 8,
    };
  }
  return {
    fixedOrderUsd: Math.min(50_000, Math.max(20, Math.round(cap * 0.05))),
    maxOpenPositions: 5,
    maxLeverage: 5,
    stopLossPct: 5,
  };
}

/** Mirror backend sizing (proportional or fixed_notional) for each lead position against a virtual USDC balance. */
export function buildSimFills(input: {
  positions: SimPositionInput[];
  leadEquityUsd: number;
  virtualUsdc: number;
  /** 0..1 */
  ratio: number;
  maxLeverage: number;
  sizingMode?: 'fixed_notional' | 'proportional';
  fixedOrderUsd?: number;
  maxOpenPositions?: number;
  /** Current mids used when a position carries no entry price. */
  mids?: Record<string, number>;
}): SimBuildResult {
  const fills: SimFill[] = [];
  const isFixed = input.sizingMode === 'fixed_notional' && (input.fixedOrderUsd ?? 0) > 0;
  const maxOpen = input.maxOpenPositions && input.maxOpenPositions > 0 ? input.maxOpenPositions : Infinity;
  const validSizing = isFixed
    ? Number.isFinite(input.virtualUsdc) && input.virtualUsdc > 0
    : Number.isFinite(input.leadEquityUsd) && input.leadEquityUsd > 0 &&
      Number.isFinite(input.virtualUsdc) && input.virtualUsdc > 0 &&
      Number.isFinite(input.ratio) && input.ratio > 0;
  let openUsed = 0;
  for (const p of input.positions ?? []) {
    const lead = Math.abs(Number(p.notionalUsd));
    if (!Number.isFinite(lead) || lead <= 0) continue;
    const scaled = !validSizing
      ? 0
      : isFixed
        ? Math.min(input.fixedOrderUsd!, input.virtualUsdc * Math.max(1, input.maxLeverage || 1))
        : (lead / input.leadEquityUsd) * input.virtualUsdc * input.ratio;
    const px = Number(p.entryPx ?? input.mids?.[p.coin] ?? NaN);
    const entryPx = Number.isFinite(px) && px > 0 ? px : null;
    const base = {
      coin: p.coin,
      side: p.side,
      leverage: Math.max(1, Math.min(Number(p.leverage) || 1, input.maxLeverage > 0 ? input.maxLeverage : 1)),
      leadNotionalUsd: lead,
      scaledNotionalUsd: scaled,
    };
    if (openUsed >= maxOpen) {
      fills.push({ ...base, status: 'skipped', reason: `max ${maxOpen} open positions reached`, feeUsd: 0, entryPx, sizeCoin: null });
    } else if (scaled < HL_MIN_NOTIONAL_USD) {
      fills.push({ ...base, status: 'skipped', reason: `$${scaled.toFixed(2)} < $${HL_MIN_NOTIONAL_USD} HL min`, feeUsd: 0, entryPx, sizeCoin: null });
    } else {
      openUsed++;
      fills.push({
        ...base,
        status: 'filled',
        reason: null,
        feeUsd: (scaled * SIM_FEE_BPS) / 10_000,
        entryPx,
        sizeCoin: entryPx ? scaled / entryPx : null,
      });
    }
  }
  const filled = fills.filter((f) => f.status === 'filled');
  return {
    fills,
    filledCount: filled.length,
    skippedCount: fills.length - filled.length,
    feesUsd: filled.reduce((s, f) => s + f.feeUsd, 0),
    deployedUsd: filled.reduce((s, f) => s + f.scaledNotionalUsd, 0),
  };
}

export interface SimMark {
  perFill: Array<{ coin: string; side: string; uPnlUsd: number; markPx: number | null }>;
  grossUsd: number;
  feesUsd: number;
  netUsd: number;
  netPct: number;
}

/** Mark filled sim positions to live mids (no mid → 0 uPnL for that leg, never invented). */
export function markSimPnl(fills: SimFill[], mids: Record<string, number>, virtualUsdc: number): SimMark {
  let gross = 0;
  let fees = 0;
  const perFill = fills
    .filter((f) => f.status === 'filled')
    .map((f) => {
      fees += f.feeUsd;
      const mark = Number(mids[f.coin]);
      const markPx = Number.isFinite(mark) && mark > 0 ? mark : null;
      let u = 0;
      if (markPx != null && f.entryPx && f.sizeCoin) {
        u = (markPx - f.entryPx) * f.sizeCoin * (f.side === 'long' ? 1 : -1);
      }
      gross += u;
      return { coin: f.coin, side: f.side, uPnlUsd: u, markPx };
    });
  const net = gross - fees;
  return { perFill, grossUsd: gross, feesUsd: fees, netUsd: net, netPct: virtualUsdc > 0 ? (net / virtualUsdc) * 100 : 0 };
}

/* ───────────────────────── Capital Lens (投入本金试算) ───────────────────────── */

export const CAPITAL_LENS_PRESETS = [250, 1000, 5000, 10000] as const;

/** Projected 30D PnL for a capital amount at `ratioPct`, net of est. round-trip fees (illustrative). */
export function estimate30dUsd(capitalUsd: number, roi30dPct: number, ratioPct = 100): number {
  if (!Number.isFinite(capitalUsd) || !Number.isFinite(roi30dPct) || !Number.isFinite(ratioPct)) return 0;
  const allocated = Math.max(0, capitalUsd) * (Math.max(0, Math.min(ratioPct, 100)) / 100);
  if (allocated <= 0 || roi30dPct === 0) return 0;
  const clampedRoi = Math.max(-100, Math.min(roi30dPct, 1500));
  const gross = (allocated * clampedRoi) / 100;
  const estFee = allocated * (SIM_FEE_BPS / 10_000) * 2;
  return gross - estFee;
}

export type LensFit = 'PASS' | 'PARTIAL' | 'FAIL' | 'CHECK';

/**
 * $10 fit using the trader's average position notional (openValue / positionCount).
 * When positionCount is not yet hydrated, falls back to an estimated 3-slot book (openValue / 3).
 */
export function capitalFit(input: {
  capitalUsd: number;
  ratio: number;
  leadEquityUsd: number;
  openValueUsd: number;
  positionCount: number | null;
}): LensFit {
  const { capitalUsd, ratio, leadEquityUsd, openValueUsd, positionCount } = input;
  if (!(leadEquityUsd > 0) || !(openValueUsd > 0) || !(capitalUsd > 0) || !(ratio > 0)) return 'CHECK';
  const slots = positionCount != null && positionCount > 0 ? positionCount : 3;
  const avg = (openValueUsd / slots / leadEquityUsd) * capitalUsd * ratio;
  if (avg >= HL_MIN_NOTIONAL_USD * 1.5) return 'PASS';
  if (avg >= HL_MIN_NOTIONAL_USD * 0.6) return 'PARTIAL';
  return 'FAIL';
}
