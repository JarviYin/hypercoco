import { createHash, randomUUID } from 'node:crypto';
import type { LeadPositionSnapshot, PositionChange } from './diff.js';

export interface LeadSnapshotEnvelope {
  version: 1;
  revision: string;
  observedAt: number;
  positions: Record<string, LeadPositionSnapshot>;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`);
  return `{${entries.join(',')}}`;
}

function digest(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function isSnapshotMap(value: unknown): value is Record<string, LeadPositionSnapshot> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/** Decode both the current envelope and the legacy raw position map. */
export function decodeLeadSnapshot(raw: string): LeadSnapshotEnvelope {
  const parsed = JSON.parse(raw) as unknown;
  if (isSnapshotMap(parsed)) {
    const envelope = parsed as Partial<LeadSnapshotEnvelope>;
    if (
      envelope.version === 1 &&
      typeof envelope.revision === 'string' &&
      typeof envelope.observedAt === 'number' &&
      isSnapshotMap(envelope.positions)
    ) {
      return envelope as LeadSnapshotEnvelope;
    }
    return {
      version: 1,
      revision: `legacy-${digest(parsed)}`,
      observedAt: 0,
      positions: parsed as Record<string, LeadPositionSnapshot>,
    };
  }
  throw new Error('invalid lead snapshot payload');
}

export function createLeadSnapshot(
  positions: Record<string, LeadPositionSnapshot>,
  observedAt = Date.now(),
): LeadSnapshotEnvelope {
  return { version: 1, revision: randomUUID(), observedAt, positions };
}

/**
 * A stable identity for one observed lead change and one authorized follow.
 * The previous revision remains unchanged until every follower has been
 * processed, so retries after a crash resolve to the same execution identity.
 */
export function copyEventKey(input: {
  followId: string;
  leadAddress: string;
  previousRevision: string;
  currentPositions: Record<string, LeadPositionSnapshot>;
  change: PositionChange;
}): string {
  return digest({
    followId: input.followId,
    leadAddress: input.leadAddress.toLowerCase(),
    previousRevision: input.previousRevision,
    currentPositions: input.currentPositions,
    change: input.change,
  });
}

export function copyPlanId(eventKey: string): string {
  return `copy-${eventKey}`;
}
