import { describe, expect, it } from 'vitest';
import { ALL_COHORTS, classify } from '../src/hyperliquid/cohort.js';
import {
  ApiKeyMissingError,
  HyperTrackerClient,
  HyperTrackerHttpError,
} from '../src/hyperliquid/leaderboard-client.js';

describe('cohort.classify', () => {
  it('flags a millionaire as Money Printer + Whale', () => {
    const { pnlCohort, sizeCohort } = classify({ perpEquity: 800_000, pnlAllTime: 2_500_000 });
    expect(pnlCohort.slug).toBe('money_printer');
    expect(sizeCohort.slug).toBe('whale');
  });

  it('flags a $300k-pnl trader as Smart Money', () => {
    const { pnlCohort } = classify({ perpEquity: 50_000, pnlAllTime: 300_000 });
    expect(pnlCohort.slug).toBe('smart_money');
  });

  it('classifies a small loser as Exit Liquidity + Fish', () => {
    const { pnlCohort, sizeCohort } = classify({ perpEquity: 5_000, pnlAllTime: -3_000 });
    expect(pnlCohort.slug).toBe('exit_liquidity');
    expect(sizeCohort.slug).toBe('fish');
  });

  it('classifies a giga-loser correctly', () => {
    const { pnlCohort } = classify({ perpEquity: 1_000, pnlAllTime: -2_500_000 });
    expect(pnlCohort.slug).toBe('giga_rekt');
  });

  it('classifies the smallest accounts as Shrimp', () => {
    const { sizeCohort } = classify({ perpEquity: 100, pnlAllTime: 50 });
    expect(sizeCohort.slug).toBe('shrimp');
  });

  it('all 16 cohorts are defined', () => {
    expect(ALL_COHORTS).toHaveLength(16);
    const slugs = ALL_COHORTS.map((c) => c.slug);
    expect(new Set(slugs).size).toBe(16); // unique
  });
});

describe('HyperTrackerClient', () => {
  it('throws ApiKeyMissingError when no key configured', async () => {
    const client = new HyperTrackerClient({ apiKey: '' });
    await expect(client.getPerpLeaderboard()).rejects.toBeInstanceOf(ApiKeyMissingError);
  });

  it('parses a valid leaderboard response', async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          totalCount: 1,
          data: [
            {
              address: '0xABC0000000000000000000000000000000000001',
              age: '2025-01-01T00:00:00Z',
              perpEquity: 600_000,
              openValue: 1_200_000,
              openValueLong: 800_000,
              exposureRatio: 2.0,
              bias: 0.33,
              pnlDay: 1000,
              pnlWeek: 5000,
              pnlMonth: 20_000,
              pnlAllTime: 1_500_000,
              volumeDay: 100_000,
              volumeWeek: 700_000,
              volumeMonth: 3_000_000,
              volumeAllTime: 30_000_000,
              pnlPercentDay: 0.001,
              pnlPercentWeek: 0.005,
              pnlPercentMonth: 0.02,
              pnlPercentAllTime: 1.5,
              rank: 1,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;
    const client = new HyperTrackerClient({ apiKey: 'fake_key', fetchImpl: fakeFetch });
    const res = await client.getPerpLeaderboard({ limit: 25 });
    expect(res.totalCount).toBe(1);
    expect(res.data[0]?.address).toBe('0xABC0000000000000000000000000000000000001');
    expect(res.data[0]?.rank).toBe(1);
  });

  it('throws HyperTrackerHttpError on 4xx (non-429)', async () => {
    const fakeFetch = (async () =>
      new Response('forbidden', { status: 403 })) as unknown as typeof fetch;
    const client = new HyperTrackerClient({
      apiKey: 'fake_key',
      fetchImpl: fakeFetch,
      maxRetries: 0,
    });
    await expect(client.getPerpLeaderboard()).rejects.toBeInstanceOf(HyperTrackerHttpError);
  });
});
