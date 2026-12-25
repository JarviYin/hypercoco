/**
 * Position-diff — detect a lead's NET position changes between two polls.
 *
 * Design (per product decision 2026-05-22, trigger mechanism):
 *   We poll the lead's positions (not fill stream) and mirror the NET intent.
 *   A lead scaling in over 10 fills shows up as ONE size increase here, not
 *   10 events → fewer follower orders, less slippage, less builder-fee churn.
 *
 * Pure + deterministic → unit-tested without DB/network.
 */

export interface LeadPositionSnapshot {
  coin: string;
  side: 'long' | 'short';
  /** Absolute position size (base units). */
  size: number;
  /** Position notional in USD. */
  notionalUsd: number;
  leverage: number;
  /** Lead's entry price when available (used by anti-chase entry drift guard). */
  entryPx?: number;
}

export type ChangeType = 'open' | 'increase' | 'decrease' | 'close' | 'flip';

export interface PositionChange {
  coin: string;
  type: ChangeType;
  /** Current side (for 'close' this is the side being closed). */
  side: 'long' | 'short';
  prevSize: number;
  currSize: number;
  notionalUsd: number;
  leverage: number;
  /** Lead's entry price when available (used by anti-chase entry drift guard). */
  entryPx?: number;
}

/** Below this fractional size change we treat it as dust/noise (no copy). */
export const DEFAULT_SIZE_CHANGE_THRESHOLD = 0.05; // 5%

/**
 * Compare the previous snapshot (keyed by coin) against the current positions.
 * Returns the meaningful changes worth mirroring.
 */
export function diffPositions(
  prev: Record<string, LeadPositionSnapshot>,
  current: LeadPositionSnapshot[],
  sizeChangeThreshold = DEFAULT_SIZE_CHANGE_THRESHOLD,
): PositionChange[] {
  const changes: PositionChange[] = [];
  const currentByCoin = new Map<string, LeadPositionSnapshot>();
  for (const p of current) {
    currentByCoin.set(p.coin, p);
  }

  // Coins present now
  for (const curr of current) {
    const before = prev[curr.coin];
    if (!before) {
      changes.push(mk(curr, 'open', curr.side, 0, curr.size));
      continue;
    }
    if (before.side !== curr.side) {
      // Side flip = full close of old + open of new. Mirror as 'flip'.
      changes.push(mk(curr, 'flip', curr.side, before.size, curr.size));
      continue;
    }
    const denom = before.size === 0 ? 1 : before.size;
    const delta = (curr.size - before.size) / denom;
    if (delta > sizeChangeThreshold) {
      changes.push(mk(curr, 'increase', curr.side, before.size, curr.size));
    } else if (delta < -sizeChangeThreshold) {
      changes.push(mk(curr, 'decrease', curr.side, before.size, curr.size));
    }
    // else: within dust threshold → no change
  }

  // Coins gone (fully closed)
  for (const coin of Object.keys(prev)) {
    if (!currentByCoin.has(coin)) {
      const before = prev[coin];
      changes.push({
        coin,
        type: 'close',
        side: before.side,
        prevSize: before.size,
        currSize: 0,
        notionalUsd: 0,
        leverage: before.leverage,
      });
    }
  }

  return changes;
}

/** Build a snapshot map from the current positions (for persisting). */
export function toSnapshotMap(
  positions: LeadPositionSnapshot[],
): Record<string, LeadPositionSnapshot> {
  const out: Record<string, LeadPositionSnapshot> = {};
  for (const p of positions) {
    out[p.coin] = p;
  }
  return out;
}

function mk(
  p: LeadPositionSnapshot,
  type: ChangeType,
  side: 'long' | 'short',
  prevSize: number,
  currSize: number,
): PositionChange {
  return {
    coin: p.coin,
    type,
    side,
    prevSize,
    currSize,
    notionalUsd: p.notionalUsd,
    leverage: p.leverage,
    ...(p.entryPx != null && Number.isFinite(p.entryPx) && p.entryPx > 0
      ? { entryPx: p.entryPx }
      : {}),
  };
}
