import { describe, expect, it } from 'vitest';
import { evaluateStopLossBreach } from '../src/follows/copy-engine.js';
import {
  accountCopyPositionsInSync,
  copyPositionInSync,
  managedCopySize,
  managedReduceSize,
} from '../src/follows/position-ownership.js';

describe('copy position ownership', () => {
  it('tracks opens, scale-ins, reductions and closes from exact fills', () => {
    expect(
      managedCopySize([
        { triggerType: 'open', filledSizeCoin: '1.0' },
        { triggerType: 'open', filledSizeCoin: '0.5' },
        { triggerType: 'modify', filledSizeCoin: '0.25' },
      ]),
    ).toBeCloseTo(1.25);
    expect(
      managedCopySize([
        { triggerType: 'open', filledSizeCoin: '1.0' },
        { triggerType: 'close', filledSizeCoin: '1.0' },
      ]),
    ).toBe(0);
  });

  it('fails closed when a legacy successful row has no exact fill size', () => {
    expect(managedCopySize([{ triggerType: 'open', filledSizeCoin: null }])).toBeNull();
  });

  it('never calculates a reduction beyond the copy-owned size', () => {
    expect(managedReduceSize({ managedSize: 1, liveSize: 2 })).toBe(1);
    expect(managedReduceSize({ managedSize: 1, liveSize: 2, leadReductionFraction: 0.25 })).toBe(
      0.25,
    );
  });

  it('detects manual changes and stop-loss drift before touching a position', () => {
    expect(copyPositionInSync({ managedSize: 1, liveSize: 1 })).toBe(true);
    expect(copyPositionInSync({ managedSize: 1, liveSize: 1.0005 })).toBe(true);
    expect(copyPositionInSync({ managedSize: 1, liveSize: 1.01 })).toBe(false);
    expect(copyPositionInSync({ managedSize: 1, liveSize: 2 })).toBe(false);
    expect(copyPositionInSync({ managedSize: 1, liveSize: 0 })).toBe(false);
  });

  it('supports multi-lead same-coin ownership isolation', () => {
    expect(accountCopyPositionsInSync({ totalManagedSize: 1.5, liveSize: 1.5 })).toBe(true);
    expect(accountCopyPositionsInSync({ totalManagedSize: 1.5, liveSize: 2.0 })).toBe(false);
  });

  it('evaluates continuous tick-level stopLossPct breach for long and short positions', () => {
    expect(
      evaluateStopLossBreach({ entryPx: 100, markPx: 94.9, side: 'long', stopLossPct: 0.05 }),
    ).toMatchObject({ breached: true });
    expect(
      evaluateStopLossBreach({ entryPx: 100, markPx: 96, side: 'long', stopLossPct: 0.05 }),
    ).toMatchObject({ breached: false });
    expect(
      evaluateStopLossBreach({ entryPx: 100, markPx: 105.5, side: 'short', stopLossPct: 0.05 }),
    ).toMatchObject({ breached: true });
  });
});
