import { describe, expect, it } from 'vitest';
import { selectFreshSyncPositions } from '../src/follows/copy-engine.js';
import { SAFE_MIN_NOTIONAL_USD, computeTargetSize } from '../src/follows/sizing.js';

describe('v2.1 fixed_notional sizing & fresh-position sync', () => {
  it('places fixedOrderUsd regardless of lead equity when sizingMode is fixed_notional', () => {
    const res = computeTargetSize({
      leadNotionalUsd: 500_000,
      leadEquityUsd: 10_000_000,
      followerEquityUsd: 300,
      leadLeverage: 10,
      notionalRatio: 0.1,
      followerMaxLeverage: 5,
      sizingMode: 'fixed_notional',
      fixedOrderUsd: 50,
    });
    expect(res.shouldCopy).toBe(true);
    expect(res.targetNotionalUsd).toBe(50);
    expect(res.targetLeverage).toBe(5);
    expect(res.capped).toBe(false);
  });

  it('clamps fixedOrderUsd to safe available collateral and lifts < SAFE_MIN_NOTIONAL_USD', () => {
    const clamped = computeTargetSize({
      leadNotionalUsd: 10_000,
      leadEquityUsd: 100_000,
      followerEquityUsd: 20,
      leadLeverage: 2,
      notionalRatio: 0.5,
      followerMaxLeverage: 2,
      sizingMode: 'fixed_notional',
      fixedOrderUsd: 100,
    });
    // maxSafe = 20 * 2 * 0.95 = 38
    expect(clamped.shouldCopy).toBe(true);
    expect(clamped.targetNotionalUsd).toBeCloseTo(38);
    expect(clamped.capped).toBe(true);

    const lifted = computeTargetSize({
      leadNotionalUsd: 10_000,
      leadEquityUsd: 100_000,
      followerEquityUsd: 100,
      leadLeverage: 5,
      notionalRatio: 0.5,
      followerMaxLeverage: 5,
      sizingMode: 'fixed_notional',
      fixedOrderUsd: 10,
    });
    expect(lifted.shouldCopy).toBe(true);
    expect(lifted.targetNotionalUsd).toBe(SAFE_MIN_NOTIONAL_USD);
  });

  it('filters fresh sync positions to < 3% drift and caps by maxOpenPositions', () => {
    const positions = [
      // 1% drift (entry 100, mark 101) -> IN
      { coin: 'BTC', size: '1', entryPx: '100', positionValue: '101' },
      // 4% drift (entry 100, mark 104) -> OUT
      { coin: 'ETH', size: '1', entryPx: '100', positionValue: '104' },
      // -2% drift (entry 50, mark 49) -> IN
      { coin: 'SOL', size: '2', entryPx: '50', positionValue: '98' },
      // 0.5% drift -> IN, larger notional than SOL
      { coin: 'HYPE', size: '10', entryPx: '20', positionValue: '201' },
    ];
    const selected = selectFreshSyncPositions(positions, 2);
    expect(selected.map((p) => p.coin)).toEqual(['HYPE', 'BTC']);
  });

  it('filters fresh sync positions to HIP-3 xyz:* assets when assetScope is hip3_rwa', () => {
    const positions = [
      { coin: 'BTC', size: '1', entryPx: '100', positionValue: '101' },
      { coin: 'xyz:NVDA', size: '10', entryPx: '150', positionValue: '1515' },
      { coin: 'xyz:GOLD', size: '1', entryPx: '2600', positionValue: '2610' },
    ];
    const selected = selectFreshSyncPositions(positions, 5, 'hip3_rwa');
    expect(selected.map((p) => p.coin)).toEqual(['xyz:GOLD', 'xyz:NVDA']);
  });
});
