import assert from 'node:assert/strict';
import test from 'node:test';
import { HL_MIN_NOTIONAL_USD, simulateCopySizing } from '../src/utils/copySizing.ts';

test('40-position spray whale with $200 follower at 25% flags 0/40 eligible and computes min viable USDC', () => {
  // Whale has $1M equity, 40 equal $25k positions ($1M total open notional, 1x effective lev)
  // At 25%, each position scales to (25k / 1M) * 200 * 0.25 = $1.25 (< $10 HL min).
  // Even at 100%, each position scales to $5.00 (< $10), so recommendedRatioPct is null.
  const leadPositions = Array.from({ length: 40 }, (_, i) => ({
    coin: `ALT${i + 1}`,
    side: i % 2 === 0 ? 'long' : 'short',
    notionalUsd: 25_000,
    leverage: 3,
  }));

  const sim = simulateCopySizing({
    leadPositions,
    leadEquityUsd: 1_000_000,
    followerEquityUsd: 200,
    notionalRatio: 0.25,
  });

  assert.equal(sim.totalCount, 40);
  assert.equal(sim.eligibleCount, 0);
  assert.equal(sim.eligibleSharePct, 0);
  assert.equal(sim.medianScaledNotionalUsd, 1.25);
  assert.equal(sim.recommendedRatioPct, null);
  assert.equal(sim.recommendedEligibleCount, 0);
  assert.equal(sim.minViableUsdc, 1600);
  assert.equal(sim.isSprayWhale, true);
});

test('40-position leveraged spray whale with $200 follower recommends exact ratio clearing $10 median', () => {
  // Whale has $1M equity, 40 positions of $75k each (3x total leverage).
  // At 25%: scaled = 0.075 * 200 * 0.25 = $3.75 (< $10 -> 0/40 eligible).
  // Lowest integer ratio clearing $10: ceil(10 / (0.075 * 200) * 100) = ceil(66.67) = 67%.
  const leadPositions = Array.from({ length: 40 }, (_, i) => ({
    coin: `PERP${i + 1}`,
    side: 'long',
    notionalUsd: 75_000,
    leverage: 5,
  }));

  const sim = simulateCopySizing({
    leadPositions,
    leadEquityUsd: 1_000_000,
    followerEquityUsd: 200,
    notionalRatio: 0.25,
  });

  assert.equal(sim.eligibleCount, 0);
  assert.equal(sim.totalCount, 40);
  assert.equal(sim.medianScaledNotionalUsd, 3.75);
  assert.equal(sim.recommendedRatioPct, 67);
  assert.equal(sim.recommendedEligibleCount, 40);
  assert.equal(sim.minViableUsdc, 534);
  assert.equal(sim.isSprayWhale, true);
});

test('40-position whale with small median but sizable top positions recommends ratio to unlock top fills', () => {
  // 35 tiny $15k positions (leadFraction=0.015, max $3 at 100%) + 5 core $100k positions (leadFraction=0.10)
  const leadPositions = [
    ...Array.from({ length: 35 }, (_, i) => ({
      coin: `DUST${i}`,
      side: 'long',
      notionalUsd: 15_000,
      leverage: 2,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      coin: `CORE${i}`,
      side: 'long',
      notionalUsd: 100_000,
      leverage: 5,
    })),
  ];

  const sim = simulateCopySizing({
    leadPositions,
    leadEquityUsd: 1_000_000,
    followerEquityUsd: 200,
    notionalRatio: 0.25,
  });

  assert.equal(sim.eligibleCount, 0);
  assert.equal(sim.recommendedRatioPct, 50);
  assert.equal(sim.recommendedEligibleCount, 5);
  assert.equal(sim.isSprayWhale, true);
});

test('concentrated trader with 3 positions is small-account friendly and not flagged as spray whale', () => {
  const sim = simulateCopySizing({
    leadPositions: [
      { coin: 'BTC', side: 'long', notionalUsd: 400_000, leverage: 5 },
      { coin: 'ETH', side: 'long', notionalUsd: 300_000, leverage: 5 },
      { coin: 'SOL', side: 'short', notionalUsd: 200_000, leverage: 5 },
    ],
    leadEquityUsd: 500_000,
    followerEquityUsd: 200,
    notionalRatio: 0.25,
  });

  // Fractions: 0.8, 0.6, 0.4 -> at 25% of $200: $40, $30, $20 (all >= $10)
  assert.equal(sim.eligibleCount, 3);
  assert.equal(sim.totalCount, 3);
  assert.equal(sim.eligibleSharePct, 100);
  assert.equal(sim.medianScaledNotionalUsd, 30);
  assert.equal(sim.recommendedRatioPct, 9); // ceil(10 / (0.6 * 200) * 100) = ceil(8.333) = 9%
  assert.equal(sim.minViableUsdc, 67); // ceil(10 / (0.6 * 0.25)) = 67
  assert.equal(sim.isSprayWhale, false);
});

test('dominant-bet trader with 15 tiny hedges is not falsely flagged as spray whale', () => {
  const leadPositions = [
    { coin: 'BTC', side: 'long', notionalUsd: 900_000, leverage: 5 },
    ...Array.from({ length: 15 }, (_, i) => ({
      coin: `H${i}`,
      side: 'short',
      notionalUsd: 1_000,
      leverage: 2,
    })),
  ];

  const sim = simulateCopySizing({
    leadPositions,
    leadEquityUsd: 500_000,
    followerEquityUsd: 1_000,
    notionalRatio: 0.25,
  });

  assert.equal(sim.totalCount, 16);
  assert.equal(sim.eligibleCount, 1);
  assert.equal(sim.isSprayWhale, false);
});

test('handles empty positions and zero/invalid equities cleanly without NaN', () => {
  const empty = simulateCopySizing({
    leadPositions: [],
    leadEquityUsd: 100_000,
    followerEquityUsd: 500,
    notionalRatio: 0.25,
  });
  assert.equal(empty.totalCount, 0);
  assert.equal(empty.eligibleCount, 0);
  assert.equal(empty.recommendedRatioPct, null);
  assert.equal(empty.minViableUsdc, null);
  assert.equal(empty.isSprayWhale, false);

  const unfunded = simulateCopySizing({
    leadPositions: [{ coin: 'BTC', side: 'long', notionalUsd: 50_000, leverage: 5 }],
    leadEquityUsd: 100_000,
    followerEquityUsd: 0,
    notionalRatio: 0.25,
  });
  assert.equal(unfunded.eligibleCount, 0);
  assert.equal(unfunded.medianScaledNotionalUsd, 0);
  assert.equal(unfunded.recommendedRatioPct, null);
  assert.equal(unfunded.minViableUsdc, 80); // ceil(10 / (0.5 * 0.25)) = 80
  assert.equal(HL_MIN_NOTIONAL_USD, 10);
});
