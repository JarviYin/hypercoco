import { describe, expect, it } from 'vitest';
import type { AccountSummary, FillView } from '../src/hyperliquid/account.js';
import {
  aggregateStats,
  computeDirectionalBias,
  mergeCloseEvents,
} from '../src/hyperliquid/wallet-analysis.js';

const NOW = 1_796_740_000_000;

function makeFill(overrides: Partial<FillView>): FillView {
  return {
    coin: 'BTC',
    side: 'sell',
    px: '50000',
    size: '1',
    closedPnl: '0',
    direction: 'Open Short',
    feeToken: 'USDC',
    fee: '10',
    time: NOW - 60_000,
    hash: '0x0000000000000000000000000000000000000000000000000000000000000001',
    oid: 100,
    ...overrides,
  };
}

const emptySummary: AccountSummary = {
  address: '0xcf90cfecf74e631feea816d02e757c0c8e895c0e',
  totalEquity: '13479093.50',
  perp: {
    accountValue: '0',
    totalMarginUsed: '0',
    totalNtlPos: '0',
    withdrawable: '0',
    marginUsageRatio: 0,
    positionCount: 0,
  },
  spot: {
    usdcTotal: '13479093.50',
    usdcAvailable: '13479093.50',
    nonZeroBalances: [],
  },
} as unknown as AccountSummary;

describe('hl-analysis directional bias and close-event merging', () => {
  it('classifies Open Short + many Close Short (side=buy) fills as pure SHORT (-1), not bullish', () => {
    const fills: FillView[] = [
      // 2 short opens
      makeFill({
        direction: 'Open Short',
        side: 'sell',
        size: '50',
        oid: 1,
        time: NOW - 3_600_000,
      }),
      makeFill({
        direction: 'Open Short',
        side: 'sell',
        size: '50',
        oid: 2,
        time: NOW - 3_500_000,
      }),
      // 10 split Close Short fills (side === 'buy' on the orderbook!)
      ...Array.from({ length: 10 }, (_, i) =>
        makeFill({
          direction: 'Close Short',
          side: 'buy',
          size: '10',
          closedPnl: '5000',
          oid: 200,
          time: NOW - 120_000 + i * 1_000,
        }),
      ),
    ];

    expect(computeDirectionalBias(fills)).toBe(-1);

    const stats = aggregateStats(fills, [], emptySummary, NOW);
    expect(stats.recent7d.longBias).toBe(-1);
    expect(stats.recent7d.fillCount).toBe(12);
    // All 10 split Close Short fills collapse into 1 merged close wave
    expect(stats.recent7d.closeEventCount).toBe(1);
    expect(stats.recent7d.pnl).toBe(50_000);
    expect(stats.recent7d.winRate).toBe(1);
  });

  it('infers short bias when 7d window only contains Close Short fills', () => {
    const fills: FillView[] = [
      makeFill({ direction: 'Close Short', side: 'buy', closedPnl: '1200', oid: 301 }),
      makeFill({ direction: 'Close Short', side: 'buy', closedPnl: '800', oid: 302 }),
    ];
    expect(computeDirectionalBias(fills)).toBe(-1);
  });

  it('separates distinct close waves >15m apart when computing winRate', () => {
    const fills: FillView[] = [
      // Wave 1 (2 hours ago): 3 split winning fills -> +300
      makeFill({
        direction: 'Close Long',
        side: 'sell',
        closedPnl: '100',
        oid: 1,
        time: NOW - 7_200_000,
      }),
      makeFill({
        direction: 'Close Long',
        side: 'sell',
        closedPnl: '200',
        oid: 1,
        time: NOW - 7_190_000,
      }),
      // Wave 2 (10 mins ago): 2 split losing fills -> -150
      makeFill({
        direction: 'Close Long',
        side: 'sell',
        closedPnl: '-50',
        oid: 2,
        time: NOW - 600_000,
      }),
      makeFill({
        direction: 'Close Long',
        side: 'sell',
        closedPnl: '-100',
        oid: 3,
        time: NOW - 540_000,
      }),
    ];
    const events = mergeCloseEvents(fills);
    expect(events).toHaveLength(2);
    const stats = aggregateStats(fills, [], emptySummary, NOW);
    expect(stats.recent7d.closeEventCount).toBe(2);
    expect(stats.recent7d.winRate).toBe(0.5);
  });
});
