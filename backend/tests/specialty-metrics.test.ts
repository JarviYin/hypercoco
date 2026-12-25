import { describe, expect, it } from 'vitest';
import type { FillView } from '../src/hyperliquid/account.js';
import {
  TRUSTED_METRIC_VERSION,
  computeSpecialtyMetrics,
  scoreSpecialtyGroup,
} from '../src/specialists/metrics.js';

function fill(args: {
  coin: string;
  time: number;
  direction: string;
  pnl?: number;
  size?: number;
  fee?: number;
  feeToken?: string;
}): FillView {
  return {
    coin: args.coin,
    side: args.direction.toLowerCase().includes('short') ? 'sell' : 'buy',
    px: '100',
    size: String(args.size ?? 10),
    closedPnl: String(args.pnl ?? 0),
    direction: args.direction,
    feeToken: args.feeToken ?? 'USDC',
    fee: String(args.fee ?? 0.1),
    time: args.time,
    hash: '0x0000000000000000000000000000000000000000000000000000000000000000',
    oid: args.time,
  };
}

describe('specialty metrics', () => {
  it('qualifies a profitable, active and concentrated theme sample', () => {
    const fills: FillView[] = [];
    const start = Date.UTC(2026, 4, 1);
    for (let index = 0; index < 20; index++) {
      const openedAt = start + index * 12 * 60 * 60 * 1000;
      fills.push(
        fill({ coin: index % 2 ? 'xyz:MU' : 'xyz:SNDK', time: openedAt, direction: 'Open Long' }),
      );
      fills.push(
        fill({
          coin: index % 2 ? 'xyz:MU' : 'xyz:SNDK',
          time: openedAt + 60 * 60 * 1000,
          direction: 'Close Long',
          pnl: index % 4 === 0 ? -20 : 60,
        }),
      );
    }
    const metrics = computeSpecialtyMetrics({ fills, positions: [] });
    const memory = metrics.find((row) => row.themeKey === 'memory_storage');
    expect(memory).toMatchObject({
      status: 'qualified',
      closedTrades90d: 20,
      activeDays90d: 10,
      themeVolumeShare90d: 1,
      avgHoldingMinutes: 60,
    });
    expect(memory?.realizedPnl90d).toBeGreaterThan(0);
    expect(memory?.confidence).toBeGreaterThan(0);
  });

  it('scores qualified specialists only', () => {
    const base = {
      themeKey: 'memory_storage',
      catalogVersion: '2026-08-12',
      status: 'qualified' as const,
      scoreStatus: 'eligible' as const,
      metricVersion: TRUSTED_METRIC_VERSION,
      score: 0,
      confidence: 90,
      realizedPnl90d: 1000,
      netRealizedPnl90d: 900,
      fees90d: 100,
      grossProfit90d: 1500,
      grossLoss90d: 500,
      profitFactor: 3,
      winRate90d: 0.65,
      payoffRatio90d: 1.8,
      maxDrawdownUsd90d: 200,
      activeDays90d: 30,
      closedTrades90d: 60,
      roundTripTrades90d: 60,
      avgHoldingMinutes: 120,
      avgLeverage: 3,
      longBias90d: 0.2,
      themeVolumeUsd90d: 100000,
      themeVolumeShare90d: 0.7,
      weeklyConsistency90d: 0.75,
      sampledFills: 120,
      partialSample: false,
      coverageFrom: new Date('2026-05-01T00:00:00.000Z'),
      coverageTo: new Date('2026-08-01T00:00:00.000Z'),
      positionSnapshotAt: new Date('2026-08-01T00:00:00.000Z'),
      sourceMetadata: {},
      performanceSeries: [],
      assetContributions: [],
      recentRoundTrips: [],
      agentDiligence: {},
      currentThemePositions: [],
    };
    const [scored] = scoreSpecialtyGroup([base]);
    expect(scored.score).toBeGreaterThan(0);
  });

  it('counts a partial close and final close as one round trip and charges both fees', () => {
    const start = Date.UTC(2026, 4, 1);
    const metrics = computeSpecialtyMetrics({
      fills: [
        fill({ coin: 'xyz:MU', time: start, direction: 'Open Long', size: 10, fee: 1 }),
        fill({
          coin: 'xyz:MU',
          time: start + 60_000,
          direction: 'Close Long',
          size: 4,
          pnl: 40,
          fee: 0.4,
        }),
        fill({
          coin: 'xyz:MU',
          time: start + 120_000,
          direction: 'Close Long',
          size: 6,
          pnl: 60,
          fee: 0.6,
        }),
      ],
      positions: [],
    });
    const memory = metrics.find((row) => row.themeKey === 'memory_storage');
    expect(memory).toMatchObject({
      closedTrades90d: 1,
      roundTripTrades90d: 1,
      realizedPnl90d: 100,
      fees90d: 2,
      netRealizedPnl90d: 98,
    });
    expect(memory?.recentRoundTrips).toHaveLength(1);
  });

  it('marks a no-loss sample as anomalous rather than eligible for live copy', () => {
    const fills: FillView[] = [];
    const start = Date.UTC(2026, 4, 1);
    for (let index = 0; index < 20; index++) {
      const at = start + index * 24 * 60 * 60 * 1000;
      fills.push(fill({ coin: 'xyz:MU', time: at, direction: 'Open Long' }));
      fills.push(fill({ coin: 'xyz:MU', time: at + 60_000, direction: 'Close Long', pnl: 20 }));
    }
    const memory = computeSpecialtyMetrics({ fills, positions: [] }).find(
      (row) => row.themeKey === 'memory_storage',
    );
    expect(memory?.scoreStatus).toBe('anomaly');
    expect(memory?.status).not.toBe('qualified');
    expect(memory?.profitFactor).toBeNull();
  });

  it('does not treat a non-USDC fee as USD or unlock live copy', () => {
    const fills: FillView[] = [];
    const start = Date.UTC(2026, 4, 1);
    for (let index = 0; index < 20; index++) {
      const at = start + index * 24 * 60 * 60 * 1000;
      fills.push(
        fill({
          coin: 'xyz:MU',
          time: at,
          direction: 'Open Long',
          feeToken: index === 0 ? 'HYPE' : 'USDC',
        }),
      );
      fills.push(
        fill({
          coin: 'xyz:MU',
          time: at + 60_000,
          direction: 'Close Long',
          pnl: index % 4 === 0 ? -20 : 60,
        }),
      );
    }
    const memory = computeSpecialtyMetrics({ fills, positions: [] }).find(
      (row) => row.themeKey === 'memory_storage',
    );

    expect(memory?.scoreStatus).toBe('anomaly');
    expect(memory?.status).not.toBe('qualified');
    expect(memory?.sourceMetadata).toMatchObject({
      feeTokens: expect.arrayContaining(['USDC', 'HYPE']),
      feesAreUsd: false,
    });
    expect(memory?.agentDiligence).toMatchObject({
      critic: { verdict: 'unsupported_fee_currency' },
    });
  });

  it('splits a direction flip into one close and only the residual opposite open', () => {
    const start = Date.UTC(2026, 4, 1);
    const memory = computeSpecialtyMetrics({
      fills: [
        fill({ coin: 'xyz:MU', time: start, direction: 'Open Long', size: 10, fee: 1 }),
        fill({
          coin: 'xyz:MU',
          time: start + 60_000,
          direction: 'Long > Short',
          size: 14,
          pnl: 50,
          fee: 1.4,
        }),
        fill({
          coin: 'xyz:MU',
          time: start + 120_000,
          direction: 'Close Short',
          size: 4,
          pnl: 20,
          fee: 0.4,
        }),
      ],
      positions: [],
    }).find((row) => row.themeKey === 'memory_storage');

    expect(memory?.roundTripTrades90d).toBe(2);
    expect(memory?.fees90d).toBeCloseTo(2.8);
    expect(memory?.netRealizedPnl90d).toBeCloseTo(67.2);
    expect(memory?.recentRoundTrips.map((trade) => trade.size).sort((a, b) => a - b)).toEqual([
      4, 10,
    ]);
  });

  it('weights holding time by the size and close time of each FIFO lot', () => {
    const minute = 60_000;
    const start = Date.UTC(2026, 4, 1);
    const memory = computeSpecialtyMetrics({
      fills: [
        fill({ coin: 'xyz:MU', time: start, direction: 'Open Long', size: 4, fee: 0 }),
        fill({
          coin: 'xyz:MU',
          time: start + 10 * minute,
          direction: 'Open Long',
          size: 6,
          fee: 0,
        }),
        fill({
          coin: 'xyz:MU',
          time: start + 20 * minute,
          direction: 'Close Long',
          size: 4,
          pnl: 4,
          fee: 0,
        }),
        fill({
          coin: 'xyz:MU',
          time: start + 40 * minute,
          direction: 'Close Long',
          size: 6,
          pnl: 6,
          fee: 0,
        }),
      ],
      positions: [],
    }).find((row) => row.themeKey === 'memory_storage');

    expect(memory?.roundTripTrades90d).toBe(1);
    expect(memory?.avgHoldingMinutes).toBe(26);
  });
});
