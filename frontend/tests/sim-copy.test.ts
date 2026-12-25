import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSimFills, markSimPnl, estimate30dUsd, capitalFit, fixedOrderDefaults, SIM_FEE_BPS,
} from '../src/utils/copySizing.ts';

const positions = [
  { coin: 'BTC', side: 'long', notionalUsd: 500_000, leverage: 5, entryPx: 100_000 },
  { coin: 'ETH', side: 'short', notionalUsd: 200_000, leverage: 3, entryPx: 4_000 },
  { coin: 'DUST', side: 'long', notionalUsd: 1_000, leverage: 2, entryPx: 1 },
];

test('sim fills mirror the $10 HL min: sub-$10 legs are skipped, fees only on fills', () => {
  const sim = buildSimFills({ positions, leadEquityUsd: 1_000_000, virtualUsdc: 1_000, ratio: 1, maxLeverage: 5 });
  // BTC 500, ETH 200, DUST 1
  assert.equal(sim.filledCount, 2);
  assert.equal(sim.skippedCount, 1);
  assert.equal(sim.fills[2].status, 'skipped');
  assert.match(sim.fills[2].reason!, /HL min/);
  assert.equal(sim.deployedUsd, 700);
  assert.ok(Math.abs(sim.feesUsd - (700 * SIM_FEE_BPS) / 10_000) < 1e-9);
  assert.equal(sim.fills[0].sizeCoin, 500 / 100_000);
});

test('maxLeverage caps simulated leverage', () => {
  const sim = buildSimFills({ positions, leadEquityUsd: 1_000_000, virtualUsdc: 1_000, ratio: 1, maxLeverage: 2 });
  assert.equal(sim.fills[0].leverage, 2);
});

test('mark-to-market: long gains on rise, short gains on fall, missing mid is 0 and never invented', () => {
  const sim = buildSimFills({ positions, leadEquityUsd: 1_000_000, virtualUsdc: 1_000, ratio: 1, maxLeverage: 5 });
  const m = markSimPnl(sim.fills, { BTC: 101_000, ETH: 3_800 }, 1_000);
  assert.ok(Math.abs(m.perFill[0].uPnlUsd - 5) < 1e-9); // 0.005 BTC * $1000
  assert.ok(Math.abs(m.perFill[1].uPnlUsd - 10) < 1e-9); // short 0.05 ETH * $200
  assert.ok(Math.abs(m.grossUsd - 15) < 1e-9);
  assert.ok(Math.abs(m.netUsd - (15 - sim.feesUsd)) < 1e-9);
  const none = markSimPnl(sim.fills, {}, 1_000);
  assert.equal(none.grossUsd, 0);
  assert.ok(none.netUsd < 0);
});

test('invalid sizing inputs skip everything without NaN', () => {
  const sim = buildSimFills({ positions, leadEquityUsd: 0, virtualUsdc: 1_000, ratio: 1, maxLeverage: 5 });
  assert.equal(sim.filledCount, 0);
  assert.equal(Number.isNaN(sim.deployedUsd), false);
});

test('capital lens: 30D estimate scales with capital & ratio, deducts fees, and caps at 15x allocated', () => {
  // 1000 * 100% * 12.5% - 1000 * 0.0011 = 125 - 1.1 = 123.9
  assert.ok(Math.abs(estimate30dUsd(1_000, 12.5) - 123.9) < 1e-9);
  // 1000 * 25% * 12.5% - 250 * 0.0011 = 31.25 - 0.275 = 30.975
  assert.ok(Math.abs(estimate30dUsd(1_000, 12.5, 25) - 30.975) < 1e-9);
  // High ROI capped at 1500% of allocated ($250 * 15 = $3750 - $0.275)
  assert.ok(Math.abs(estimate30dUsd(1_000, 9_999, 25) - (3_750 - 0.275)) < 1e-9);
  assert.ok(estimate30dUsd(1_000, -150) < -1_000);
  assert.equal(estimate30dUsd(Number.NaN, 5), 0);
});

test('capital lens $10 fit: FAIL for $250 vs 40-pos whale, PASS for $5k vs 3-pos, estimates 3-slot when positionCount is null, CHECK when invalid', () => {
  const whale = { leadEquityUsd: 1_000_000, openValueUsd: 3_000_000, positionCount: 40, ratio: 0.25 };
  assert.equal(capitalFit({ capitalUsd: 250, ...whale }), 'FAIL');
  const focused = { leadEquityUsd: 500_000, openValueUsd: 900_000, positionCount: 3, ratio: 0.25 };
  assert.equal(capitalFit({ capitalUsd: 5_000, ...focused }), 'PASS');
  assert.equal(capitalFit({ capitalUsd: 5_000, ...focused, positionCount: null }), 'PASS');
  assert.equal(capitalFit({ capitalUsd: 5_000, ...focused, leadEquityUsd: 0 }), 'CHECK');
});

test('fixed-order sim fills enforce fixedOrderUsd and maxOpenPositions cap', () => {
  const many = [
    { coin: 'BTC', side: 'long', notionalUsd: 500_000, leverage: 5, entryPx: 100_000 },
    { coin: 'ETH', side: 'short', notionalUsd: 200_000, leverage: 5, entryPx: 4_000 },
    { coin: 'SOL', side: 'long', notionalUsd: 100_000, leverage: 5, entryPx: 200 },
    { coin: 'DOGE', side: 'long', notionalUsd: 50_000, leverage: 5, entryPx: 0.4 },
  ];
  const sim = buildSimFills({
    positions: many,
    leadEquityUsd: 1_000_000,
    virtualUsdc: 1_000,
    ratio: 0.25,
    maxLeverage: 5,
    sizingMode: 'fixed_notional',
    fixedOrderUsd: 50,
    maxOpenPositions: 2,
  });
  assert.equal(sim.filledCount, 2);
  assert.equal(sim.skippedCount, 2);
  assert.equal(sim.deployedUsd, 100);
  assert.match(sim.fills[2].reason!, /max 2 open/);
  const cfg = fixedOrderDefaults(1_000, 'balanced');
  assert.equal(cfg.fixedOrderUsd, 50);
  assert.equal(cfg.maxOpenPositions, 5);
});
