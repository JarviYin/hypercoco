/**
 * Copy-trade position sizing — the money-critical pure logic.
 *
 * Design (per product decision 2026-05-22, Q3):
 *   Mirror the LEAD's risk fraction, scaled to the FOLLOWER's equity.
 *   target_notional = (lead_notional / lead_equity)   // lead's exposure fraction
 *                   × follower_equity                  // scale to follower size
 *                   × notionalRatio                    // user's 0..1 copy ratio
 *
 * Why fraction-of-equity (not same notional, not fixed size): it normalizes
 * for account size and preserves the lead's risk profile (same % at risk,
 * same leverage → same liquidation distance). The user's notionalRatio and
 * maxLeverage remain the only product-level sizing controls.
 *
 * Pure + deterministic → unit-tested without DB/network.
 */

/** Hyperliquid perp minimum order notional. Below this, skip — can't place. */
export const MIN_NOTIONAL_USD = 10;

/**
 * Safe floor above HL's $10 hard minimum so szDecimals lot rounding and
 * brief mark-price moves don't push a valid small-account order below $10.
 */
export const SAFE_MIN_NOTIONAL_USD = 11.5;

/**
 * Guardrails for Smart Retail Min-Floor Lift (allowMinFloorLift=true):
 *   - Lead must have meaningful conviction (>= 1% of lead equity)
 *   - Proportional target must be >= $1.00 (filters out $0.02 HFT MM dust)
 *   - Required margin ($11.50 / lev) must be <= 15% of follower's free collateral
 *   - Follower must have at least $20 free collateral
 */
export const MIN_FLOOR_LIFT_LEAD_FRACTION = 0.01;
export const MIN_FLOOR_LIFT_RAW_USD = 1.0;
export const MIN_FLOOR_LIFT_MAX_MARGIN_RATIO = 0.15;
export const MIN_FLOOR_LIFT_MIN_EQUITY_USD = 20;

export interface SizingInput {
  /** Lead's position notional in USD (PositionView.positionValue). */
  leadNotionalUsd: number;
  /** Lead's account equity in USD (AccountSummary.totalEquity — unified, NOT
   *  perp.accountValue, which reads 0 for spot/vault-funded accounts). */
  leadEquityUsd: number;
  /** Follower's total account equity in USD (for proportional portfolio weighting). */
  followerEquityUsd: number;
  /** Optional free perp collateral / available margin in USD to bound new margin usage.
   *  When omitted, defaults to followerEquityUsd for backwards compatibility. */
  availableMarginUsd?: number;
  /** Lead's leverage on this position. */
  leadLeverage: number;
  /** User's copy ratio, 0..1 (Follow.notionalRatio). */
  notionalRatio: number;
  /** User's max leverage cap (Follow.maxLeverage). */
  followerMaxLeverage: number;
  /** When true, lifts meaningful small-account signals ($1..$10) safely to $11.50. */
  allowMinFloorLift?: boolean;
  /** v2.1 sizing mode: 'fixed_notional' places fixedOrderUsd per entry regardless of lead size. */
  sizingMode?: 'fixed_notional' | 'proportional';
  /** Fixed notional per trade in USD when sizingMode === 'fixed_notional'. */
  fixedOrderUsd?: number | null;
}

export interface SizingResult {
  /** Whether a copy order should be placed at all. */
  shouldCopy: boolean;
  /** Computed target notional in USD (0 when shouldCopy=false). */
  targetNotionalUsd: number;
  /** Leverage to use = min(lead, follower cap). */
  targetLeverage: number;
  /** Lead's exposure fraction (lead_notional / lead_equity). */
  leadFraction: number;
  /** Retained in persisted shadow-signal shape; always false without a platform cap. */
  capped: boolean;
  /** True when targetNotionalUsd was lifted from <$10 to SAFE_MIN_NOTIONAL_USD. */
  liftedToMin?: boolean;
  /** Human-readable reason, esp. when shouldCopy=false. */
  reason: string;
}

function canAffordMinFloorLift(
  followerEquityUsd: number,
  targetLeverage: number,
  availableMarginUsd?: number,
): boolean {
  const freeMargin =
    availableMarginUsd !== undefined && Number.isFinite(availableMarginUsd)
      ? availableMarginUsd
      : followerEquityUsd;
  if (
    !Number.isFinite(followerEquityUsd) ||
    followerEquityUsd < MIN_FLOOR_LIFT_MIN_EQUITY_USD ||
    !Number.isFinite(freeMargin) ||
    freeMargin <= 0
  ) {
    return false;
  }
  const lev = Math.max(1, targetLeverage);
  const marginRequired = SAFE_MIN_NOTIONAL_USD / lev;
  return (
    marginRequired <= followerEquityUsd * MIN_FLOOR_LIFT_MAX_MARGIN_RATIO &&
    marginRequired <= freeMargin * 0.95
  );
}

export function computeTargetSize(input: SizingInput): SizingResult {
  const {
    leadNotionalUsd,
    leadEquityUsd,
    followerEquityUsd,
    availableMarginUsd,
    leadLeverage,
    notionalRatio,
    followerMaxLeverage,
    allowMinFloorLift = false,
    sizingMode = 'proportional',
    fixedOrderUsd = null,
  } = input;

  const zero = (reason: string): SizingResult => ({
    shouldCopy: false,
    targetNotionalUsd: 0,
    targetLeverage: 0,
    leadFraction: 0,
    capped: false,
    liftedToMin: false,
    reason,
  });

  // ── Guard rails on inputs ──
  if (!Number.isFinite(leadEquityUsd) || leadEquityUsd <= 0) {
    return zero('lead equity <= 0 or invalid; cannot compute exposure fraction');
  }
  if (!Number.isFinite(followerEquityUsd) || followerEquityUsd <= 0) {
    return zero('follower equity <= 0; nothing to deploy');
  }
  if (!Number.isFinite(leadNotionalUsd) || leadNotionalUsd <= 0) {
    return zero('lead notional <= 0; no position to mirror');
  }
  if (!(notionalRatio > 0)) {
    return zero('notionalRatio <= 0; copy disabled by config');
  }

  // Leverage: never exceed the lead, never exceed the user's own cap.
  const targetLeverage = Math.max(
    1,
    Math.min(
      Number.isFinite(leadLeverage) && leadLeverage > 0 ? Math.floor(leadLeverage) : 1,
      followerMaxLeverage > 0 ? followerMaxLeverage : 1,
    ),
  );

  const leadFraction = leadNotionalUsd / leadEquityUsd;
  const freeMarginUsd =
    availableMarginUsd !== undefined && Number.isFinite(availableMarginUsd)
      ? Math.max(0, availableMarginUsd)
      : followerEquityUsd;
  const maxSafeNotional = freeMarginUsd * targetLeverage * 0.95;

  if (
    sizingMode === 'fixed_notional' &&
    fixedOrderUsd != null &&
    fixedOrderUsd >= MIN_NOTIONAL_USD
  ) {
    const requested = Math.max(SAFE_MIN_NOTIONAL_USD, fixedOrderUsd);
    if (!Number.isFinite(maxSafeNotional) || maxSafeNotional < MIN_NOTIONAL_USD) {
      return zero(
        `insufficient follower collateral ($${freeMarginUsd.toFixed(2)}) for fixed order`,
      );
    }
    const targetNotionalUsd = Math.min(requested, maxSafeNotional);
    return {
      shouldCopy: true,
      targetNotionalUsd,
      targetLeverage,
      leadFraction,
      capped: targetNotionalUsd < requested,
      liftedToMin: fixedOrderUsd < SAFE_MIN_NOTIONAL_USD,
      reason:
        targetNotionalUsd < requested
          ? `fixed $${fixedOrderUsd.toFixed(2)} clamped to available collateral ($${targetNotionalUsd.toFixed(2)})`
          : `fixed $${targetNotionalUsd.toFixed(2)}`,
    };
  }

  const rawTargetNotional = leadFraction * followerEquityUsd * notionalRatio;

  if (rawTargetNotional < MIN_NOTIONAL_USD) {
    if (
      allowMinFloorLift &&
      leadFraction >= MIN_FLOOR_LIFT_LEAD_FRACTION &&
      rawTargetNotional >= MIN_FLOOR_LIFT_RAW_USD &&
      canAffordMinFloorLift(followerEquityUsd, targetLeverage, freeMarginUsd)
    ) {
      return {
        shouldCopy: true,
        targetNotionalUsd: SAFE_MIN_NOTIONAL_USD,
        targetLeverage,
        leadFraction,
        capped: false,
        liftedToMin: true,
        reason: `lifted to HL min floor ($${SAFE_MIN_NOTIONAL_USD.toFixed(2)})`,
      };
    }
    return zero(`target notional $${rawTargetNotional.toFixed(2)} < HL min $${MIN_NOTIONAL_USD}`);
  }

  // Cushion borderline $10.00..$11.50 orders up to $11.50 when lift is enabled
  // and affordable so szDecimals rounding doesn't reject at $9.95.
  if (
    allowMinFloorLift &&
    rawTargetNotional < SAFE_MIN_NOTIONAL_USD &&
    canAffordMinFloorLift(followerEquityUsd, targetLeverage, freeMarginUsd)
  ) {
    return {
      shouldCopy: true,
      targetNotionalUsd: SAFE_MIN_NOTIONAL_USD,
      targetLeverage,
      leadFraction,
      capped: false,
      liftedToMin: true,
      reason: `cushioned to HL safe min ($${SAFE_MIN_NOTIONAL_USD.toFixed(2)})`,
    };
  }

  // Available margin safety bound when proportional sizing uses totalEquity.
  if (availableMarginUsd !== undefined) {
    if (!Number.isFinite(maxSafeNotional) || maxSafeNotional < MIN_NOTIONAL_USD) {
      return zero(
        `insufficient available margin ($${freeMarginUsd.toFixed(2)}) for proportional order`,
      );
    }
    if (rawTargetNotional > maxSafeNotional) {
      return {
        shouldCopy: true,
        targetNotionalUsd: maxSafeNotional,
        targetLeverage,
        leadFraction,
        capped: true,
        liftedToMin: false,
        reason: `proportional $${rawTargetNotional.toFixed(2)} clamped to available margin ($${maxSafeNotional.toFixed(2)})`,
      };
    }
  }

  return {
    shouldCopy: true,
    targetNotionalUsd: rawTargetNotional,
    targetLeverage,
    leadFraction,
    capped: false,
    liftedToMin: false,
    reason: 'ok',
  };
}

/**
 * Pure scale-in sizing for `increase` events.
 *
 * When the follower has no existing position on this coin yet (`hasExistingPosition=false`),
 * a meaningful lead scale-in is treated as a clean fresh entry and may use the
 * same bounded retail min-floor lift ($11.50) so small accounts don't stay
 * permanently locked out of leads that build positions in tranches.
 */
export function computeIncreaseTargetSize(args: {
  baseSizing: SizingResult;
  prevSize: number;
  currSize: number;
  followerEquityUsd: number;
  availableMarginUsd?: number;
  hasExistingPosition: boolean;
  allowMinFloorLift?: boolean;
}): SizingResult {
  const {
    baseSizing,
    prevSize,
    currSize,
    followerEquityUsd,
    availableMarginUsd,
    hasExistingPosition,
    allowMinFloorLift = false,
  } = args;

  const deltaFraction = currSize > 0 ? Math.max(0, (currSize - prevSize) / currSize) : 0;
  const deltaNotional = baseSizing.targetNotionalUsd * deltaFraction;

  if (!baseSizing.shouldCopy) {
    return {
      ...baseSizing,
      shouldCopy: false,
      targetNotionalUsd: 0,
    };
  }

  const freeMarginUsd =
    availableMarginUsd !== undefined && Number.isFinite(availableMarginUsd)
      ? Math.max(0, availableMarginUsd)
      : undefined;
  const maxSafeNotional =
    freeMarginUsd !== undefined
      ? freeMarginUsd * Math.max(1, baseSizing.targetLeverage) * 0.95
      : undefined;

  if (deltaNotional >= MIN_NOTIONAL_USD) {
    let targetNotionalUsd =
      allowMinFloorLift &&
      deltaNotional < SAFE_MIN_NOTIONAL_USD &&
      canAffordMinFloorLift(followerEquityUsd, baseSizing.targetLeverage, freeMarginUsd)
        ? SAFE_MIN_NOTIONAL_USD
        : deltaNotional;
    if (maxSafeNotional !== undefined) {
      if (maxSafeNotional < MIN_NOTIONAL_USD) {
        return {
          ...baseSizing,
          shouldCopy: false,
          targetNotionalUsd: 0,
          liftedToMin: false,
          reason: `insufficient available margin ($${freeMarginUsd!.toFixed(2)}) for scale-in`,
        };
      }
      targetNotionalUsd = Math.min(targetNotionalUsd, maxSafeNotional);
    }
    return {
      ...baseSizing,
      shouldCopy: true,
      targetNotionalUsd,
      liftedToMin: targetNotionalUsd > deltaNotional,
      reason: baseSizing.reason,
    };
  }

  if (
    allowMinFloorLift &&
    canAffordMinFloorLift(followerEquityUsd, baseSizing.targetLeverage, freeMarginUsd)
  ) {
    const canLiftFreshEntry =
      !hasExistingPosition &&
      baseSizing.leadFraction >= MIN_FLOOR_LIFT_LEAD_FRACTION &&
      (deltaNotional >= MIN_FLOOR_LIFT_RAW_USD || deltaFraction >= 0.05);
    const canLiftAdd = hasExistingPosition && deltaNotional >= 5.0;

    if (canLiftFreshEntry || canLiftAdd) {
      return {
        ...baseSizing,
        shouldCopy: true,
        targetNotionalUsd: SAFE_MIN_NOTIONAL_USD,
        liftedToMin: true,
        reason: canLiftFreshEntry
          ? `fresh entry on scale-in lifted to HL min floor ($${SAFE_MIN_NOTIONAL_USD.toFixed(2)})`
          : `scale-in lifted to HL min floor ($${SAFE_MIN_NOTIONAL_USD.toFixed(2)})`,
      };
    }
  }

  return {
    ...baseSizing,
    shouldCopy: false,
    targetNotionalUsd: deltaNotional,
    liftedToMin: false,
    reason: 'incremental target below HL minimum',
  };
}
