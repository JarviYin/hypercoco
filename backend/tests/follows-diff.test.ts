import { describe, expect, it } from 'vitest';
import { type LeadPositionSnapshot, diffPositions, toSnapshotMap } from '../src/follows/diff.js';

const pos = (
  coin: string,
  side: 'long' | 'short',
  size: number,
  notionalUsd = size * 100,
  leverage = 5,
): LeadPositionSnapshot => ({ coin, side, size, notionalUsd, leverage });

describe('diffPositions', () => {
  it('detects a newly opened position', () => {
    const changes = diffPositions({}, [pos('BTC', 'long', 1)]);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ coin: 'BTC', type: 'open', side: 'long', currSize: 1 });
  });

  it('detects a fully closed position', () => {
    const prev = toSnapshotMap([pos('BTC', 'long', 1)]);
    const changes = diffPositions(prev, []);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ coin: 'BTC', type: 'close', prevSize: 1, currSize: 0 });
  });

  it('detects a size increase beyond threshold', () => {
    const prev = toSnapshotMap([pos('BTC', 'long', 1)]);
    const changes = diffPositions(prev, [pos('BTC', 'long', 1.5)]); // +50%
    expect(changes[0]).toMatchObject({ type: 'increase', prevSize: 1, currSize: 1.5 });
  });

  it('detects a partial decrease beyond threshold', () => {
    const prev = toSnapshotMap([pos('BTC', 'long', 2)]);
    const changes = diffPositions(prev, [pos('BTC', 'long', 1)]); // -50%
    expect(changes[0]).toMatchObject({ type: 'decrease', prevSize: 2, currSize: 1 });
  });

  it('ignores dust-level size jitter (< 5%)', () => {
    const prev = toSnapshotMap([pos('BTC', 'long', 1)]);
    const changes = diffPositions(prev, [pos('BTC', 'long', 1.02)]); // +2%
    expect(changes).toHaveLength(0);
  });

  it('detects a side flip (long → short)', () => {
    const prev = toSnapshotMap([pos('BTC', 'long', 1)]);
    const changes = diffPositions(prev, [pos('BTC', 'short', 1)]);
    expect(changes[0]).toMatchObject({ type: 'flip', side: 'short' });
  });

  it('handles multiple coins independently', () => {
    const prev = toSnapshotMap([pos('BTC', 'long', 1), pos('ETH', 'short', 10)]);
    const changes = diffPositions(prev, [
      pos('BTC', 'long', 1), // unchanged
      pos('ETH', 'short', 5), // -50% decrease
      pos('SOL', 'long', 100), // new open
    ]);
    const byCoin = Object.fromEntries(changes.map((c) => [c.coin, c.type]));
    expect(byCoin).toEqual({ ETH: 'decrease', SOL: 'open' });
    expect(byCoin.BTC).toBeUndefined();
  });

  it('respects a custom size-change threshold', () => {
    const prev = toSnapshotMap([pos('BTC', 'long', 1)]);
    // +8% with a 10% threshold → ignored
    expect(diffPositions(prev, [pos('BTC', 'long', 1.08)], 0.1)).toHaveLength(0);
    // +8% with a 5% threshold → increase
    expect(diffPositions(prev, [pos('BTC', 'long', 1.08)], 0.05)).toHaveLength(1);
  });
});
