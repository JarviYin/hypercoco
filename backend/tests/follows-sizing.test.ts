import { describe, expect, it } from 'vitest';
import {
  MIN_NOTIONAL_USD,
  SAFE_MIN_NOTIONAL_USD,
  computeIncreaseTargetSize,
  computeTargetSize,
} from '../src/follows/sizing.js';

const base = {
  leadNotionalUsd: 10_000,
  leadEquityUsd: 100_000, // lead is 10% exposed
  followerEquityUsd: 1_000,
  leadLeverage: 5,
  notionalRatio: 1.0,
  followerMaxLeverage: 10,
};

describe('computeTargetSize — equity-proportional mirror', () => {
  it('mirrors the lead exposure fraction scaled to follower equity', () => {
    // lead 10% exposed × $1000 follower × 1.0 ratio = $100 target
    const r = computeTargetSize(base);
    expect(r.shouldCopy).toBe(true);
    expect(r.leadFraction).toBeCloseTo(0.1, 6);
    expect(r.targetNotionalUsd).toBeCloseTo(100, 6);
    expect(r.capped).toBe(false);
  });

  it('applies notionalRatio (0.5 → half size)', () => {
    const r = computeTargetSize({ ...base, notionalRatio: 0.5 });
    expect(r.targetNotionalUsd).toBeCloseTo(50, 6);
  });

  it('does not impose a platform position-size cap', () => {
    // lead 80% exposed → target $800 (80% of $1000)
    const r = computeTargetSize({ ...base, leadNotionalUsd: 80_000 });
    expect(r.capped).toBe(false);
    expect(r.targetNotionalUsd).toBeCloseTo(800, 6);
    expect(r.reason).toBe('ok');
  });

  it('leverage = min(lead, follower cap)', () => {
    expect(computeTargetSize({ ...base, leadLeverage: 20 }).targetLeverage).toBe(10); // capped to follower 10
    expect(computeTargetSize({ ...base, leadLeverage: 3 }).targetLeverage).toBe(3); // lead lower
  });

  it('skips when below HL min notional', () => {
    // tiny follower → target below $10
    const r = computeTargetSize({ ...base, followerEquityUsd: 50 }); // 10% × 50 = $5
    expect(r.shouldCopy).toBe(false);
    expect(r.targetNotionalUsd).toBe(0);
    expect(r.reason).toContain(`min $${MIN_NOTIONAL_USD}`);
  });

  it('skips on non-positive lead equity (cannot compute fraction)', () => {
    expect(computeTargetSize({ ...base, leadEquityUsd: 0 }).shouldCopy).toBe(false);
    expect(computeTargetSize({ ...base, leadEquityUsd: -5 }).shouldCopy).toBe(false);
  });

  it('skips on zero follower equity', () => {
    expect(computeTargetSize({ ...base, followerEquityUsd: 0 }).shouldCopy).toBe(false);
  });

  it('skips when notionalRatio is 0 (copy disabled)', () => {
    const r = computeTargetSize({ ...base, notionalRatio: 0 });
    expect(r.shouldCopy).toBe(false);
    expect(r.reason).toContain('notionalRatio');
  });

  it('never returns leverage below 1', () => {
    const r = computeTargetSize({ ...base, leadLeverage: 0, followerMaxLeverage: 0 });
    expect(r.targetLeverage).toBeGreaterThanOrEqual(1);
  });
});

describe('computeTargetSize — retail min-floor lift (allowMinFloorLift=true)', () => {
  it('lifts meaningful small-account conviction opens ($1..$10) to $11.50 safe floor', () => {
    // $300 follower, lead 5% exposed ($50k / $1M), ratio 0.2 -> raw $3.00, margin at 5x = $2.30 (0.77%)
    const r = computeTargetSize({
      leadNotionalUsd: 50_000,
      leadEquityUsd: 1_000_000,
      followerEquityUsd: 300,
      leadLeverage: 5,
      notionalRatio: 0.2,
      followerMaxLeverage: 10,
      allowMinFloorLift: true,
    });
    expect(r.shouldCopy).toBe(true);
    expect(r.targetNotionalUsd).toBe(SAFE_MIN_NOTIONAL_USD);
    expect(r.liftedToMin).toBe(true);
    expect(r.targetLeverage).toBe(5);
  });

  it('still rejects HFT micro-dust (< 1% lead conviction or < $1 raw target)', () => {
    // Wintermute-style 0.05% micro-scalp ($20k / $45M) -> raw $0.03
    const r = computeTargetSize({
      leadNotionalUsd: 20_000,
      leadEquityUsd: 45_000_000,
      followerEquityUsd: 300,
      leadLeverage: 5,
      notionalRatio: 0.2,
      followerMaxLeverage: 10,
      allowMinFloorLift: true,
    });
    expect(r.shouldCopy).toBe(false);
    expect(r.targetNotionalUsd).toBe(0);
  });

  it('blocks min-floor lift when required margin exceeds 15% of follower equity', () => {
    // $50 follower at 1x -> $11.50 margin = 23% > 15% cap
    const r = computeTargetSize({
      leadNotionalUsd: 10_000,
      leadEquityUsd: 100_000,
      followerEquityUsd: 50,
      leadLeverage: 1,
      notionalRatio: 1.0,
      followerMaxLeverage: 10,
      allowMinFloorLift: true,
    });
    expect(r.shouldCopy).toBe(false);
  });

  it('cushions borderline $10.20 orders up to $11.50 to avoid lot-size rounding rejection', () => {
    const r = computeTargetSize({
      leadNotionalUsd: 34_000,
      leadEquityUsd: 1_000_000,
      followerEquityUsd: 300,
      leadLeverage: 5,
      notionalRatio: 1.0,
      followerMaxLeverage: 10,
      allowMinFloorLift: true,
    });
    expect(r.shouldCopy).toBe(true);
    expect(r.targetNotionalUsd).toBe(SAFE_MIN_NOTIONAL_USD);
    expect(r.liftedToMin).toBe(true);
  });
});

describe('computeIncreaseTargetSize — scale-in & fresh entry logic', () => {
  const baseSizing = computeTargetSize({
    leadNotionalUsd: 500_000,
    leadEquityUsd: 1_000_000, // 50% exposure
    followerEquityUsd: 300,
    leadLeverage: 5,
    notionalRatio: 0.5, // $75 full target
    followerMaxLeverage: 10,
    allowMinFloorLift: true,
  });

  it('allows clean fresh entry at $11.50 when follower holds 0 size and lead scales in >= 5%', () => {
    const inc = computeIncreaseTargetSize({
      baseSizing,
      prevSize: 10,
      currSize: 11, // ~9.1% delta -> $6.82 deltaNotional
      followerEquityUsd: 300,
      hasExistingPosition: false,
      allowMinFloorLift: true,
    });
    expect(inc.shouldCopy).toBe(true);
    expect(inc.targetNotionalUsd).toBe(SAFE_MIN_NOTIONAL_USD);
    expect(inc.liftedToMin).toBe(true);
  });

  it('skips tiny micro-adds when follower already holds the position', () => {
    const inc = computeIncreaseTargetSize({
      baseSizing,
      prevSize: 100,
      currSize: 102, // ~1.96% delta -> $1.47 deltaNotional
      followerEquityUsd: 300,
      hasExistingPosition: true,
      allowMinFloorLift: true,
    });
    expect(inc.shouldCopy).toBe(false);
  });

  it('copies proportional delta directly when deltaNotional >= $11.50', () => {
    const inc = computeIncreaseTargetSize({
      baseSizing,
      prevSize: 10,
      currSize: 15, // 33.3% delta -> $25 deltaNotional
      followerEquityUsd: 300,
      hasExistingPosition: false,
      allowMinFloorLift: true,
    });
    expect(inc.shouldCopy).toBe(true);
    expect(inc.targetNotionalUsd).toBeCloseTo(25, 4);
    expect(inc.liftedToMin).toBe(false);
  });
});
