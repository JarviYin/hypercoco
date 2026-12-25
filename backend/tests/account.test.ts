import { describe, expect, it } from 'vitest';
import { HlAccountClient } from '../src/hyperliquid/account-client.js';
import {
  getAccountSummary,
  getFillsByTimeWindow,
  getOpenOrders,
  getPositions,
  getRecentFills,
} from '../src/hyperliquid/account.js';

// Minimal fakes that satisfy the parts of InfoClient we use.
function makeFakeClient(
  overrides: Partial<{
    clearinghouseState: unknown;
    stockClearinghouseState: unknown;
    spotClearinghouseState: unknown;
    userVaultEquities: unknown;
    portfolio: unknown;
    frontendOpenOrders: unknown;
    userFills: unknown;
    userFillsByTime: unknown;
  }>,
): HlAccountClient {
  // The stock (HIP-3) dex is a SEPARATE clearinghouse: in production the
  // `dex: 'xyz'` calls hit a different account with disjoint positions/orders.
  // A dex-blind fake returned the SAME perp data for the stock leg, so the
  // merged lists doubled (4 positions, 2 orders) and totalEquity counted the
  // perp account twice. Honor the `dex` arg: only the default (perp) dex has
  // data unless the test explicitly provides a stock fixture.
  const fakeInfo = {
    clearinghouseState: async (args: { dex?: string } = {}) =>
      args.dex === 'xyz'
        ? (overrides.stockClearinghouseState ?? { marginSummary: {}, assetPositions: [] })
        : overrides.clearinghouseState,
    // getAccountSummary now fans out to spot/vault/portfolio too; default each
    // to an empty shape so the perp-only assertions are unaffected.
    spotClearinghouseState: async () => overrides.spotClearinghouseState ?? { balances: [] },
    userVaultEquities: async () => overrides.userVaultEquities ?? [],
    portfolio: async () => overrides.portfolio ?? [],
    frontendOpenOrders: async (args: { dex?: string } = {}) =>
      args.dex === 'xyz' ? [] : (overrides.frontendOpenOrders ?? []),
    userFills: async () => overrides.userFills ?? [],
    userFillsByTime: async (args: { startTime?: number; endTime?: number | null }) =>
      typeof overrides.userFillsByTime === 'function'
        ? (
            overrides.userFillsByTime as (input: {
              startTime?: number;
              endTime?: number | null;
            }) => unknown
          )(args)
        : (overrides.userFillsByTime ?? []),
    // biome-ignore lint/suspicious/noExplicitAny: minimal fake for tests
  } as any;
  return new HlAccountClient({ info: fakeInfo });
}

describe('hl-account handlers', () => {
  it('getAccountSummary aggregates margin + position count', async () => {
    const client = makeFakeClient({
      clearinghouseState: {
        marginSummary: {
          accountValue: '10000',
          totalNtlPos: '5000',
          totalRawUsd: '10000',
          totalMarginUsed: '500',
        },
        crossMarginSummary: {
          accountValue: '10000',
          totalNtlPos: '5000',
          totalRawUsd: '10000',
          totalMarginUsed: '500',
        },
        crossMaintenanceMarginUsed: '250',
        withdrawable: '9500',
        assetPositions: [{ position: {} }, { position: {} }],
        time: Date.now(),
      },
    });
    const s = await getAccountSummary(`0x${'a'.repeat(40)}`, client);
    expect(s.perp.accountValue).toBe('10000');
    expect(s.perp.withdrawable).toBe('9500');
    expect(s.perp.positionCount).toBe(2);
    expect(s.perp.marginUsageRatio).toBeCloseTo(0.05, 5);
  });

  it('getAccountSummary handles zero-equity account (ratio = null)', async () => {
    const client = makeFakeClient({
      clearinghouseState: {
        marginSummary: {
          accountValue: '0',
          totalNtlPos: '0',
          totalRawUsd: '0',
          totalMarginUsed: '0',
        },
        crossMarginSummary: {
          accountValue: '0',
          totalNtlPos: '0',
          totalRawUsd: '0',
          totalMarginUsed: '0',
        },
        crossMaintenanceMarginUsed: '0',
        withdrawable: '0',
        assetPositions: [],
        time: Date.now(),
      },
    });
    const s = await getAccountSummary(`0x${'b'.repeat(40)}`, client);
    expect(s.perp.marginUsageRatio).toBeNull();
    expect(s.perp.positionCount).toBe(0);
  });

  it('deducts spot USDC hold (stock margin / open spot orders) from perpCollateralAvailable', async () => {
    const client = makeFakeClient({
      clearinghouseState: {
        marginSummary: {
          accountValue: '0',
          totalNtlPos: '0',
          totalRawUsd: '0',
          totalMarginUsed: '100',
        },
        crossMarginSummary: {
          accountValue: '0',
          totalNtlPos: '0',
          totalRawUsd: '0',
          totalMarginUsed: '100',
        },
        crossMaintenanceMarginUsed: '50',
        withdrawable: '0',
        assetPositions: [],
        time: Date.now(),
      },
      spotClearinghouseState: {
        balances: [{ coin: 'USDC', total: '1000', hold: '600', entryNtl: '1000' }],
      },
      stockClearinghouseState: {
        marginSummary: {
          accountValue: '620',
          totalMarginUsed: '600',
        },
        withdrawable: '0',
        assetPositions: [{ position: {} }],
      },
    });
    const s = await getAccountSummary(`0x${'9'.repeat(40)}`, client);
    // usdcFree = 1000 - 600 = 400; perpCollateralAvailable = 0 + 400 - 100 = 300 (NOT 900!)
    expect(s.perpCollateralAvailable).toBe(300);
    expect(s.withdrawableTotal).toBe(400);
  });

  it('getPositions maps long/short side correctly', async () => {
    const client = makeFakeClient({
      clearinghouseState: {
        marginSummary: {
          accountValue: '0',
          totalNtlPos: '0',
          totalRawUsd: '0',
          totalMarginUsed: '0',
        },
        crossMarginSummary: {
          accountValue: '0',
          totalNtlPos: '0',
          totalRawUsd: '0',
          totalMarginUsed: '0',
        },
        crossMaintenanceMarginUsed: '0',
        withdrawable: '0',
        assetPositions: [
          {
            position: {
              coin: 'BTC',
              szi: '0.5',
              entryPx: '95000',
              positionValue: '47500',
              unrealizedPnl: '500',
              returnOnEquity: '0.01',
              liquidationPx: '85000',
              marginUsed: '1000',
              maxLeverage: 40,
              leverage: { type: 'cross', value: 10 },
              cumFunding: { allTime: '-10', sinceOpen: '-5', sinceChange: '-2' },
            },
          },
          {
            position: {
              coin: 'ETH',
              szi: '-2',
              entryPx: '3500',
              positionValue: '7000',
              unrealizedPnl: '-100',
              returnOnEquity: '-0.05',
              liquidationPx: '4200',
              marginUsed: '350',
              maxLeverage: 25,
              leverage: { type: 'isolated', value: 5, rawUsd: '700' },
              cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
            },
          },
        ],
        time: Date.now(),
      },
    });
    const positions = await getPositions(`0x${'c'.repeat(40)}`, client);
    expect(positions).toHaveLength(2);
    expect(positions[0]?.side).toBe('long');
    expect(positions[0]?.coin).toBe('BTC');
    expect(positions[1]?.side).toBe('short');
    expect(positions[1]?.leverage.type).toBe('isolated');
  });

  it('getOpenOrders maps B/A side to buy/sell', async () => {
    const client = makeFakeClient({
      frontendOpenOrders: [
        {
          coin: 'BTC',
          side: 'B',
          oid: 12345,
          limitPx: '95000',
          origSz: '0.1',
          sz: '0.05',
          reduceOnly: false,
          triggerCondition: 'N/A',
          orderType: 'Limit',
          timestamp: 1700000000000,
        },
      ],
    });
    const orders = await getOpenOrders(`0x${'d'.repeat(40)}`, client);
    expect(orders).toHaveLength(1);
    expect(orders[0]?.side).toBe('buy');
    expect(orders[0]?.remainingSize).toBe('0.05');
  });

  it('getRecentFills slices to limit and maps direction', async () => {
    const fills = Array.from({ length: 10 }, (_, i) => ({
      coin: 'ETH',
      px: '3500',
      sz: '1',
      side: 'A',
      time: 1700000000000 + i,
      startPosition: '5',
      dir: 'Close Long',
      closedPnl: '50',
      hash: '0xabc' as const,
      oid: i,
      feeToken: 'USDC',
      fee: '0.1',
    }));
    const client = makeFakeClient({ userFills: fills });
    const out = await getRecentFills(`0x${'e'.repeat(40)}`, 3, client);
    expect(out).toHaveLength(3);
    expect(out[0]?.side).toBe('sell');
    expect(out[0]?.direction).toBe('Close Long');
  });

  it('paginates forwards, deduplicates by tid, and proves a short terminal page', async () => {
    const fill = (tid: number, time: number) => ({
      coin: 'ETH',
      px: '3500',
      sz: '1',
      side: 'A',
      time,
      startPosition: '5',
      dir: 'Close Long',
      closedPnl: '50',
      hash: '0xabc' as const,
      oid: tid,
      feeToken: 'USDC',
      fee: '0.1',
      tid,
    });
    const first = Array.from({ length: 2000 }, (_, index) => fill(index + 1, 1000 + index));
    const terminal = Array.from({ length: 10 }, (_, index) => fill(index + 2001, 3000 + index));
    const startTimes: number[] = [];
    const client = makeFakeClient({
      userFillsByTime: ({
        startTime,
        endTime,
      }: { startTime?: number; endTime?: number | null }) => {
        startTimes.push(startTime ?? -1);
        if (startTime === 2999 && endTime === 2999) return [first.at(-1)];
        return (startTime ?? 0) < 3000 ? first : terminal;
      },
    });
    const result = await getFillsByTimeWindow(`0x${'f'.repeat(40)}`, 1, client, { endTime: 8000 });
    expect(result).toMatchObject({
      pagesFetched: 3,
      rawFillsFetched: 2011,
      uniqueFillsFetched: 2010,
      fullWindow: true,
      completeness: 'complete',
      retentionLimitReached: false,
    });
    expect(startTimes).toEqual([1, 2999, 3000]);
    expect(result.fills[0]?.tid).toBe(1);
    expect(result.fills.at(-1)?.tid).toBe(2010);
  });

  it('fails closed at Hyperliquid retention ceiling when older history is unavailable', async () => {
    const fill = (tid: number, time: number) => ({
      coin: 'ETH',
      px: '3500',
      sz: '1',
      side: 'A',
      time,
      startPosition: '5',
      dir: 'Close Long',
      closedPnl: '50',
      hash: '0xabc' as const,
      oid: tid,
      feeToken: 'USDC',
      fee: '0.1',
      tid,
    });
    const client = makeFakeClient({
      userFillsByTime: ({
        startTime,
        endTime,
      }: { startTime?: number; endTime?: number | null }) => {
        if (startTime === endTime) return [fill(startTime ?? 0, startTime ?? 0)];
        const first = startTime ?? 1;
        return Array.from({ length: 2000 }, (_, index) => fill(first + index, first + index));
      },
    });
    const result = await getFillsByTimeWindow(`0x${'1'.repeat(40)}`, 1, client, {
      // Even when the retained page ends exactly at the requested boundary,
      // 10,000 rows cannot prove that older rows in the window were preserved.
      endTime: 10_000,
    });
    expect(result).toMatchObject({
      pagesFetched: 10,
      rawFillsFetched: 10_005,
      fullWindow: false,
      completeness: 'retention_limit',
      retentionLimitReached: true,
    });
  });

  it('fails closed instead of skipping fills when requested-start millisecond is saturated', async () => {
    const fill = (tid: number) => ({
      coin: 'ETH',
      px: '3500',
      sz: '1',
      side: 'A',
      time: 1,
      startPosition: '5',
      dir: 'Close Long',
      closedPnl: '50',
      hash: '0xabc' as const,
      oid: tid,
      feeToken: 'USDC',
      fee: '0.1',
      tid,
    });
    const client = makeFakeClient({
      userFillsByTime: () => Array.from({ length: 2000 }, (_, index) => fill(index)),
    });
    const result = await getFillsByTimeWindow(`0x${'2'.repeat(40)}`, 1, client, { endTime: 6000 });
    expect(result).toMatchObject({
      fullWindow: false,
      completeness: 'non_progressing_page',
      retentionLimitReached: false,
    });
  });

  it('verifies the final full-page millisecond before calling the requested window complete', async () => {
    const fill = (tid: number, time: number) => ({
      coin: 'ETH',
      px: '3500',
      sz: '1',
      side: 'A',
      time,
      startPosition: '5',
      dir: 'Close Long',
      closedPnl: '50',
      hash: '0xabc' as const,
      oid: tid,
      feeToken: 'USDC',
      fee: '0.1',
      tid,
    });
    const fullPage = Array.from({ length: 2000 }, (_, index) => fill(index + 1, index + 1));
    const client = makeFakeClient({
      userFillsByTime: ({ startTime, endTime }: { startTime?: number; endTime?: number | null }) =>
        startTime === endTime ? [fill(2000, 2000), fill(2001, 2000)] : fullPage,
    });
    const result = await getFillsByTimeWindow(`0x${'3'.repeat(40)}`, 1, client, {
      endTime: 2000,
    });
    expect(result).toMatchObject({
      fullWindow: true,
      completeness: 'complete',
      uniqueFillsFetched: 2001,
      pagesFetched: 2,
    });
  });

  it('deduplicates overlapping pages without tid using the stable fallback identity', async () => {
    const fill = (oid: number, time: number) => ({
      coin: 'ETH',
      px: '3500',
      sz: '1',
      side: 'A',
      time,
      startPosition: '5',
      dir: 'Close Long',
      closedPnl: '50',
      hash: `0x${oid.toString(16).padStart(64, '0')}` as `0x${string}`,
      oid,
      feeToken: 'USDC',
      fee: '0.1',
      tid: undefined,
    });
    const first = Array.from({ length: 2000 }, (_, index) => fill(index + 1, index + 1));
    const terminal = [fill(2000, 2000), fill(2001, 2001)];
    const client = makeFakeClient({
      userFillsByTime: ({
        startTime,
        endTime,
      }: { startTime?: number; endTime?: number | null }) => {
        if (startTime === endTime) return [fill(2000, 2000)];
        return (startTime ?? 0) <= 1 ? first : terminal;
      },
    });
    const result = await getFillsByTimeWindow(`0x${'4'.repeat(40)}`, 1, client, {
      endTime: 4000,
    });
    expect(result).toMatchObject({
      fullWindow: true,
      completeness: 'complete',
      uniqueFillsFetched: 2001,
    });
  });

  it('fails closed when the configured page budget is exhausted', async () => {
    const fill = (tid: number, time: number) => ({
      coin: 'ETH',
      px: '3500',
      sz: '1',
      side: 'A',
      time,
      startPosition: '5',
      dir: 'Close Long',
      closedPnl: '50',
      hash: '0xabc' as const,
      oid: tid,
      feeToken: 'USDC',
      fee: '0.1',
      tid,
    });
    const client = makeFakeClient({
      userFillsByTime: ({
        startTime,
        endTime,
      }: { startTime?: number; endTime?: number | null }) => {
        if (startTime === endTime) return [fill(startTime ?? 0, startTime ?? 0)];
        const cursor = startTime ?? 1;
        return Array.from({ length: 2000 }, (_, index) => fill(cursor + index, cursor + index));
      },
    });
    const result = await getFillsByTimeWindow(`0x${'5'.repeat(40)}`, 1, client, {
      endTime: 10_000,
      maxPages: 1,
    });
    expect(result).toMatchObject({
      fullWindow: false,
      completeness: 'page_limit',
      retentionLimitReached: false,
    });
  });
});
