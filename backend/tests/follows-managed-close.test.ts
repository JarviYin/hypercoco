import { describe, expect, it } from 'vitest';
import {
  type ManagedFillLedgerRow,
  evaluateManagedCloseOutcome,
  managedPositionsFromRows,
  serializeManagedPositions,
} from '../src/follows/managed-close.js';

function row(id: string, input: Partial<ManagedFillLedgerRow> = {}): ManagedFillLedgerRow {
  return {
    id,
    coin: 'BTC',
    side: 'long',
    triggerType: 'open',
    filledSizeCoin: 1,
    triggeredAt: new Date('2026-08-13T00:00:00.000Z'),
    ...input,
  };
}

describe('managed close ownership ledger', () => {
  it('reconstructs opens, partial reductions and a complete close', () => {
    const result = managedPositionsFromRows([
      row('1'),
      row('2', { filledSizeCoin: 0.5, triggeredAt: new Date('2026-08-13T00:00:01Z') }),
      row('3', {
        triggerType: 'modify',
        filledSizeCoin: 0.75,
        triggeredAt: new Date('2026-08-13T00:00:02Z'),
      }),
      row('4', {
        triggerType: 'close',
        filledSizeCoin: 0.75,
        triggeredAt: new Date('2026-08-13T00:00:03Z'),
      }),
    ]);
    expect(result.unknownReasons).toEqual([]);
    expect(serializeManagedPositions(result.positions)).toEqual([]);
  });

  it('fails closed when a successful fill has no exact filled size', () => {
    const result = managedPositionsFromRows([row('legacy', { filledSizeCoin: null })]);
    expect(result.unknownReasons).toContain('legacy:missing_filled_size');
    expect(result.positions.size).toBe(0);
  });

  it('fails closed on an ambiguous same-millisecond flip', () => {
    const at = new Date('2026-08-13T00:00:00Z');
    const result = managedPositionsFromRows([
      row('open-long', { triggeredAt: at }),
      row('close-long', { triggerType: 'close', triggeredAt: at }),
      row('open-short', { side: 'short', triggeredAt: at }),
    ]);
    expect(result.unknownReasons.some((reason) => reason.endsWith('ambiguous_order'))).toBe(true);
  });

  it('fails closed when a reduction exceeds or does not match owned inventory', () => {
    const result = managedPositionsFromRows([
      row('open', { filledSizeCoin: 1 }),
      row('oversize', {
        triggerType: 'close',
        filledSizeCoin: 2,
        triggeredAt: new Date('2026-08-13T00:00:01Z'),
      }),
    ]);
    expect(result.unknownReasons).toContain('oversize:reduction_exceeds_managed_size');
  });

  it('does not report completion while a same-side live position remains', () => {
    const original = managedPositionsFromRows([row('open')]);
    const refreshed = managedPositionsFromRows([
      row('open'),
      row('close', {
        triggerType: 'close',
        triggeredAt: new Date('2026-08-13T00:00:01Z'),
      }),
    ]);
    expect(
      evaluateManagedCloseOutcome({
        originalPositions: original.positions,
        refreshed,
        livePositions: [{ coin: 'BTC', side: 'long', size: '0.25' }],
      }),
    ).toMatchObject({ completed: false, blockerCode: 'MANAGED_CLOSE_REQUIRES_REVIEW' });
  });

  it('reports completion only after ledger and live position verification are both flat', () => {
    const original = managedPositionsFromRows([row('open')]);
    const refreshed = managedPositionsFromRows([
      row('open'),
      row('close', {
        triggerType: 'close',
        triggeredAt: new Date('2026-08-13T00:00:01Z'),
      }),
    ]);
    expect(
      evaluateManagedCloseOutcome({
        originalPositions: original.positions,
        refreshed,
        livePositions: [],
      }),
    ).toEqual({ completed: true, remainingPositions: [] });
  });
});
