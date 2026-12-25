export interface ManagedFillLedgerRow {
  id: string;
  coin: string;
  side: string;
  triggerType: string;
  filledSizeCoin: unknown;
  triggeredAt: Date;
}

export interface ManagedPosition {
  side: 'long' | 'short';
  managedSize: number;
}

export interface ManagedPositionResult {
  positions: Map<string, ManagedPosition>;
  unknownReasons: string[];
}

const EPSILON = 1e-10;

function lifecycleKind(triggerType: string): 'open' | 'reduce' | null {
  if (triggerType === 'open') return 'open';
  if (triggerType === 'close' || triggerType === 'modify') return 'reduce';
  return null;
}

/**
 * Reconstruct the exact open size owned by one Follow from successful fills.
 * Any missing quantity, impossible lifecycle transition or ambiguous same-ms
 * flip fails closed: callers must not infer ownership from the account's net
 * position when the copy ledger cannot prove it.
 */
export function managedPositionsFromRows(rows: ManagedFillLedgerRow[]): ManagedPositionResult {
  const positions = new Map<string, ManagedPosition>();
  const unknownReasons: string[] = [];
  const sameMoment = new Map<string, { side: 'long' | 'short'; kind: 'open' | 'reduce' }>();
  const ordered = [...rows].sort(
    (left, right) =>
      left.triggeredAt.getTime() - right.triggeredAt.getTime() || left.id.localeCompare(right.id),
  );

  for (const row of ordered) {
    if (row.side !== 'long' && row.side !== 'short') {
      unknownReasons.push(`${row.id}:invalid_side`);
      continue;
    }
    const kind = lifecycleKind(row.triggerType);
    if (!kind) {
      unknownReasons.push(`${row.id}:invalid_trigger_type`);
      continue;
    }
    const size = Number(row.filledSizeCoin);
    if (!Number.isFinite(size) || size <= 0) {
      unknownReasons.push(`${row.id}:missing_filled_size`);
      continue;
    }

    const momentKey = `${row.coin}:${row.triggeredAt.getTime()}`;
    const priorMoment = sameMoment.get(momentKey);
    if (priorMoment && (priorMoment.side !== row.side || priorMoment.kind !== kind)) {
      unknownReasons.push(`${row.coin}:${row.triggeredAt.getTime()}:ambiguous_order`);
      continue;
    }
    sameMoment.set(momentKey, { side: row.side, kind });

    const prior = positions.get(row.coin);
    if (kind === 'open') {
      if (prior && prior.side !== row.side && prior.managedSize > EPSILON) {
        unknownReasons.push(`${row.id}:opposite_open_without_proven_close`);
        continue;
      }
      positions.set(row.coin, {
        side: row.side,
        managedSize: (prior?.managedSize ?? 0) + size,
      });
      continue;
    }

    if (!prior || prior.side !== row.side) {
      unknownReasons.push(`${row.id}:reduction_without_matching_open`);
      continue;
    }
    const tolerance = Math.max(EPSILON, prior.managedSize * 1e-8);
    if (size > prior.managedSize + tolerance) {
      unknownReasons.push(`${row.id}:reduction_exceeds_managed_size`);
      continue;
    }
    const remaining = Math.max(0, prior.managedSize - size);
    if (remaining <= EPSILON) positions.delete(row.coin);
    else positions.set(row.coin, { side: prior.side, managedSize: remaining });
  }

  return { positions, unknownReasons: [...new Set(unknownReasons)] };
}

export function serializeManagedPositions(
  positions: Map<string, ManagedPosition>,
): Array<{ coin: string; side: 'long' | 'short'; size: number }> {
  return [...positions.entries()]
    .map(([coin, value]) => ({ coin, side: value.side, size: value.managedSize }))
    .sort((left, right) => left.coin.localeCompare(right.coin));
}

export function evaluateManagedCloseOutcome(input: {
  originalPositions: Map<string, ManagedPosition>;
  refreshed: ManagedPositionResult;
  livePositions: Array<{ coin: string; side: 'long' | 'short'; size: string | number }>;
  executionError?: string | null;
}):
  | { completed: true; remainingPositions: [] }
  | {
      completed: false;
      blockerCode: 'MANAGED_OWNERSHIP_UNVERIFIABLE' | 'MANAGED_CLOSE_REQUIRES_REVIEW';
      errorMessage: string;
      remainingPositions: Array<{ coin: string; side: 'long' | 'short'; size: number }>;
    } {
  const remainingPositions = serializeManagedPositions(input.refreshed.positions);
  if (input.refreshed.unknownReasons.length > 0) {
    return {
      completed: false,
      blockerCode: 'MANAGED_OWNERSHIP_UNVERIFIABLE',
      errorMessage: `Close outcome cannot be proven (${input.refreshed.unknownReasons.join(', ')}).`,
      remainingPositions,
    };
  }
  const originalSides = new Map(
    [...input.originalPositions.entries()].map(([coin, value]) => [coin, value.side] as const),
  );
  const sameSideStillLive = input.livePositions.some((position) => {
    const originalSide = originalSides.get(position.coin);
    return (
      originalSide != null &&
      position.side === originalSide &&
      Number.isFinite(Number(position.size)) &&
      Math.abs(Number(position.size)) > EPSILON
    );
  });
  if (input.executionError || remainingPositions.length > 0 || sameSideStillLive) {
    return {
      completed: false,
      blockerCode: 'MANAGED_CLOSE_REQUIRES_REVIEW',
      errorMessage:
        input.executionError ??
        (sameSideStillLive
          ? 'A same-side live position remains after the managed close attempt.'
          : 'The managed fill ledger still shows an open size after the close attempt.'),
      remainingPositions,
    };
  }
  return { completed: true, remainingPositions: [] };
}
