export interface CopyFillLedgerRow {
  triggerType: string;
  filledSizeCoin: unknown;
}

/** Exact base-asset size currently owned by one follow. */
export function managedCopySize(rows: CopyFillLedgerRow[]): number | null {
  let size = 0;
  for (const row of rows) {
    if (row.filledSizeCoin == null) return null;
    const filled = Number(row.filledSizeCoin);
    if (!Number.isFinite(filled) || filled <= 0) return null;
    size += row.triggerType === 'open' ? filled : -filled;
    size = Math.max(0, size);
  }
  return size;
}

/** Exact base-asset size this follow may safely reduce. */
export function managedReduceSize(input: {
  managedSize: number;
  liveSize: number;
  leadReductionFraction?: number;
}): number {
  if (input.managedSize <= 0 || input.liveSize <= 0) return 0;
  const leadFraction = Math.max(0, Math.min(1, input.leadReductionFraction ?? 1));
  return Math.min(input.managedSize, input.liveSize) * leadFraction;
}

/**
 * Automatic copy execution is safe only while the exchange position still
 * matches this follow's exact fill ledger. A mismatch can mean that a stop
 * fired or the user manually changed the same-coin position; both require
 * human review instead of guessing which part the engine still owns.
 */
export function copyPositionInSync(input: {
  managedSize: number;
  liveSize: number;
}): boolean {
  if (input.managedSize <= 0 || input.liveSize <= 0) return false;
  const tolerance = Math.max(1e-8, input.managedSize * 0.001);
  return Math.abs(input.managedSize - input.liveSize) <= tolerance;
}

/**
 * Multi-lead same-coin ownership check: compares the SUM of managed sizes
 * across all active/paused/closing follows on this account against `liveSize`.
 * Allows Follow B to open/reduce its own slice without colliding with Follow A,
 * while still failing closed if unattributed manual exposure exists.
 */
export function accountCopyPositionsInSync(input: {
  totalManagedSize: number;
  liveSize: number;
}): boolean {
  return copyPositionInSync({ managedSize: input.totalManagedSize, liveSize: input.liveSize });
}
