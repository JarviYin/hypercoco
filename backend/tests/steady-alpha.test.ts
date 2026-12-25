import { describe, expect, it } from 'vitest';
import type { HlStatsWallet } from '../src/hyperliquid/hl-stats-source.js';
import { planEnrichment } from '../src/leads/activity-enricher.js';
import { KOL_REGISTRY, getKolEntry, kolBadge } from '../src/leads/kol-registry.js';
import {
  type FillLike,
  type LeadMeta,
  computeReturnStats,
  computeSteadyAlphaScore,
  deriveSignals,
  simulateCopy,
  summarizeFillActivity,
} from '../src/leads/steady-alpha.js';
import { selectUniverse } from '../src/leads/universe-sync.js';

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function meta(overrides: Partial<LeadMeta> = {}): LeadMeta {
  return {
    version: 2,
    updatedAt: NOW,
    fullAt: NOW,
    totalEquity: 200_000,
    lastActiveAt: NOW - HOUR,
    tradesPerDay7d: 5,
    tradesPerDay30d: 5,
    openFrequency7d: 2,
    orders7d: 35,
    positionCount: 3,
    effectiveLeverage: 2.5,
    minPositionFraction: 0.3,
    topCoins: ['BTC'],
    roi30dPct: 25,
    sharpeRatio: 2.8,
    maxDrawdown30d: 0.07,
    winRate30d: 0.58,
    followerSimTrades30d: 10,
    rwaVolumeSharePct: 0,
    positions: [],
    signals: [],
    ...overrides,
  };
}

const base = {
  pnlDay: 1_000,
  pnlWeek: 8_000,
  pnlMonth: 40_000,
  pnlAllTime: 300_000,
  volumeDay: 500_000,
  volumeWeek: 3_000_000,
  perpEquity: 200_000,
  now: NOW,
};

function fill(oid: number, time: number, extra: Partial<FillLike> = {}): FillLike {
  return {
    coin: 'BTC',
    px: '100000',
    size: '0.1',
    closedPnl: '0',
    direction: 'Open Long',
    time,
    oid,
    ...extra,
  };
}

describe('computeSteadyAlphaScore', () => {
  it('ranks an active $200K compounder above a dormant $50M whale', () => {
    const active = computeSteadyAlphaScore({ ...base, meta: meta() });
    const whale = computeSteadyAlphaScore({
      pnlDay: 0,
      pnlWeek: 0,
      pnlMonth: 900_000,
      pnlAllTime: 40_000_000,
      volumeDay: 0,
      volumeWeek: 0,
      perpEquity: 50_000_000,
      now: NOW,
      meta: meta({
        totalEquity: 50_000_000,
        lastActiveAt: NOW - 20 * DAY,
        tradesPerDay7d: 0,
        positionCount: 1,
        sharpeRatio: 2.5,
        roi30dPct: 2,
      }),
    });
    expect(active.activityState).toBe('ACTIVE');
    expect(whale.activityState).toBe('DORMANT');
    expect(whale.tags).toContain('DORMANT');
    expect(active.score).toBeGreaterThan(whale.score + 30);
  });

  it('gives no bonus for raw equity', () => {
    const small = computeSteadyAlphaScore({ ...base, meta: meta({ totalEquity: 100_000 }) });
    const huge = computeSteadyAlphaScore({ ...base, meta: meta({ totalEquity: 80_000_000 }) });
    expect(huge.score).toBe(small.score);
  });

  it('decays institutional market makers and 20+ position bots', () => {
    const retail = computeSteadyAlphaScore({ ...base, meta: meta() });
    const mm = computeSteadyAlphaScore({
      ...base,
      isInstitutionalMm: true,
      meta: meta({ positionCount: 86, tradesPerDay7d: 400 }),
    });
    expect(mm.tags).toEqual(
      expect.arrayContaining(['INSTITUTIONAL_MM', 'HFT_MM_RISK', 'HFT_LATENCY_RISK']),
    );
    expect(mm.score).toBeLessThan(retail.score / 3);
  });

  it('crushes withdrawn wallets with no equity', () => {
    const flat = computeSteadyAlphaScore({
      ...base,
      perpEquity: 0,
      meta: meta({ totalEquity: 0, positionCount: 0 }),
    });
    expect(flat.tags).toContain('NO_EQUITY');
    expect(flat.score).toBeLessThanOrEqual(10);
  });

  it('falls back to a provisional score from window PnL and volume without meta', () => {
    const provisional = computeSteadyAlphaScore({ ...base, meta: null });
    expect(provisional.basis).toBe('provisional');
    expect(provisional.score).toBeGreaterThan(1);
    expect(provisional.score).toBeLessThanOrEqual(99);
    const idle = computeSteadyAlphaScore({ ...base, volumeDay: 0, volumeWeek: 0, meta: null });
    expect(idle.activityState).toBe('DORMANT');
    expect(idle.score).toBeLessThan(provisional.score);
  });

  it('peaks the cadence curve at 1-12 orders a day', () => {
    const at = (perDay: number) =>
      computeSteadyAlphaScore({ ...base, meta: meta({ tradesPerDay7d: perDay }) }).components.freq;
    expect(at(0)).toBe(0);
    expect(at(6)).toBeGreaterThan(at(0.5));
    expect(at(6)).toBeGreaterThan(at(30));
    expect(at(30)).toBeGreaterThan(at(60));
  });
});

describe('summarizeFillActivity', () => {
  it('counts one market sweep of many partial fills as ONE order', () => {
    const fills = [
      ...Array.from({ length: 40 }, (_, i) => fill(1, NOW - HOUR - i)),
      fill(2, NOW - 2 * HOUR),
    ];
    const summary = summarizeFillActivity(fills, NOW, 7);
    expect(summary.orders).toBe(2);
    expect(summary.openOrders).toBe(2);
    expect(summary.lastActiveAt).toBe(NOW - HOUR);
  });

  it('computes the rate over the observed span when fills are truncated', () => {
    const fills = Array.from({ length: 48 }, (_, i) => fill(i, NOW - i * HOUR));
    const full = summarizeFillActivity(fills, NOW, 7);
    const truncated = summarizeFillActivity(fills, NOW, 7, { truncated: true });
    expect(truncated.tradesPerDay).toBeGreaterThan(full.tradesPerDay ?? 0);
    expect(truncated.tradesPerDay).toBeCloseTo(48 / (47 / 24), 0);
  });

  it('reports a dormant wallet as zero activity but keeps lastActiveAt', () => {
    const summary = summarizeFillActivity([fill(1, NOW - 40 * DAY)], NOW, 7);
    expect(summary.orders).toBe(0);
    expect(summary.tradesPerDay).toBe(0);
    expect(summary.lastActiveAt).toBe(NOW - 40 * DAY);
  });

  it('scores close fills for win rate', () => {
    const summary = summarizeFillActivity(
      [
        fill(1, NOW - HOUR, { direction: 'Close Long', closedPnl: '50' }),
        fill(2, NOW - 2 * HOUR, { direction: 'Close Long', closedPnl: '-20' }),
        fill(3, NOW - 3 * HOUR, { direction: 'Close Long', closedPnl: '10' }),
      ],
      NOW,
      7,
    );
    expect(summary.winRate).toBeCloseTo(2 / 3);
  });
});

describe('deriveSignals', () => {
  const positions = [
    {
      coin: 'ETH',
      side: 'LONG' as const,
      notionalUsd: 5_000,
      leverage: 3,
      entryPx: 3000,
      markPx: 3010,
    },
  ];

  it('maps directions to OPEN / REDUCE / CLOSE and the new side on flips', () => {
    const signals = deriveSignals(
      [
        fill(1, NOW - 1 * HOUR, { coin: 'BTC', direction: 'Open Short' }),
        fill(2, NOW - 2 * HOUR, { coin: 'ETH', direction: 'Close Long', closedPnl: '5' }),
        fill(3, NOW - 3 * HOUR, { coin: 'SOL', direction: 'Close Short', closedPnl: '5' }),
        fill(4, NOW - 4 * HOUR, { coin: 'HYPE', direction: 'Short > Long' }),
      ],
      positions,
    );
    const by = (coin: string) => signals.find((s) => s.coin === coin);
    expect(by('BTC')).toMatchObject({ action: 'OPEN', side: 'SHORT' });
    expect(by('ETH')).toMatchObject({ action: 'REDUCE', side: 'LONG', leverage: 3 });
    expect(by('SOL')).toMatchObject({ action: 'CLOSE', side: 'SHORT' });
    expect(by('HYPE')).toMatchObject({ action: 'OPEN', side: 'LONG' });
    expect(signals[0]?.coin).toBe('BTC');
  });

  it('marks a repeated open on the same coin as ADD', () => {
    const signals = deriveSignals([fill(1, NOW - 5 * HOUR), fill(2, NOW - 1 * HOUR)], []);
    expect(signals.map((s) => s.action)).toEqual(['ADD', 'OPEN']);
  });

  it('excludes Hyperliquid spot pairs (PURR/USDC and @142) from perp signals and fill activity', () => {
    const mixedFills = [
      fill(1, NOW - 1 * HOUR, { coin: 'PURR/USDC', direction: 'Sell', px: '0.25', size: '1000' }),
      fill(2, NOW - 2 * HOUR, { coin: '@142', direction: 'Buy', px: '1.5', size: '500' }),
      fill(3, NOW - 3 * HOUR, { coin: 'xyz:NVDA', direction: 'Open Long', px: '130', size: '10' }),
      fill(4, NOW - 4 * HOUR, { coin: 'BTC', direction: 'Open Short', px: '95000', size: '0.1' }),
    ];
    const signals = deriveSignals(mixedFills, []);
    expect(signals.map((s) => s.coin)).toEqual(['xyz:NVDA', 'BTC']);

    const activity = summarizeFillActivity(mixedFills, NOW, 7);
    expect(activity.orders).toBe(2);
    expect(activity.topCoins).not.toContain('PURR/USDC');
    expect(activity.topCoins).not.toContain('@142');
    expect(activity.topCoins).toEqual(expect.arrayContaining(['BTC', 'xyz:NVDA']));
  });
});

describe('computeReturnStats', () => {
  function series(dailyPnl: number[], equity = 100_000) {
    const start = Date.UTC(2026, 10, 1);
    let cumulative = 0;
    const pnlHistory: Array<[number, string]> = [];
    const accountValueHistory: Array<[number, string]> = [];
    dailyPnl.forEach((delta, i) => {
      cumulative += delta;
      const t = start + i * DAY + 23 * HOUR;
      pnlHistory.push([t, String(cumulative)]);
      accountValueHistory.push([t, String(equity + cumulative)]);
    });
    return [['month', { pnlHistory, accountValueHistory }]] as const;
  }

  it('gives a high Sharpe to steady gains and a low one to noisy gains', () => {
    const steady = computeReturnStats(
      series(Array.from({ length: 20 }, (_, i) => 900 + (i % 3) * 50)),
    );
    const noisy = computeReturnStats(
      series(Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 6_000 : -5_400))),
    );
    expect(steady.sharpeRatio).not.toBeNull();
    expect(steady.sharpeRatio ?? 0).toBeGreaterThan(noisy.sharpeRatio ?? 0);
    expect(steady.sharpeRatio ?? 0).toBeGreaterThan(5);
    expect(steady.roi30dPct ?? 0).toBeGreaterThan(10);
    expect(steady.maxDrawdown ?? 1).toBeLessThan(0.01);
  });

  it('measures peak-to-trough drawdown', () => {
    const stats = computeReturnStats(
      series([5_000, 5_000, -8_000, -4_000, 3_000, 1_000, 1_000, 1_000]),
    );
    expect(stats.maxDrawdown ?? 0).toBeGreaterThan(0.1);
  });

  it('returns nulls when history is too short', () => {
    expect(computeReturnStats(series([100, 200])).sharpeRatio).toBeNull();
    expect(computeReturnStats(null).roi30dPct).toBeNull();
  });
});

describe('simulateCopy', () => {
  const positions = [
    {
      coin: 'BTC',
      side: 'LONG' as const,
      leadNotionalUsd: 400_000,
      leadLeverage: 3,
      markPx: 100_000,
    },
    { coin: 'DOGE', side: 'SHORT' as const, leadNotionalUsd: 2_000, leadLeverage: 5, markPx: 0.2 },
  ];

  it('fills what clears the $10 minimum and skips the dust', () => {
    const sim = simulateCopy({
      positions,
      leadEquityUsd: 1_000_000,
      capitalUsd: 1_000,
      ratio: 1,
      maxLeverage: 2,
    });
    const btc = sim.positions.find((p) => p.coin === 'BTC');
    const doge = sim.positions.find((p) => p.coin === 'DOGE');
    expect(btc).toMatchObject({ status: 'FILLED', leverage: 2 });
    expect(btc?.targetNotionalUsd).toBeCloseTo(400);
    expect(doge?.status).toBe('SKIPPED');
    expect(sim.passCount).toBe(1);
    expect(sim.skipCount).toBe(1);
    expect(sim.estFeeUsd).toBeCloseTo(400 * 0.00055);
  });

  it('recommends the smallest ratio that clears every position', () => {
    const sim = simulateCopy({
      positions,
      leadEquityUsd: 1_000_000,
      capitalUsd: 5_000,
      ratio: 0.2,
      maxLeverage: 5,
    });
    // smallest fraction 0.002 -> needs ratio 10/(0.002*5000) = 1.0 -> 100%
    expect(sim.recommendedRatioPct).toBe(100);
    expect(sim.fullyCopyable).toBe(true);
    const rich = simulateCopy({
      positions,
      leadEquityUsd: 1_000_000,
      capitalUsd: 50_000,
      ratio: 1,
      maxLeverage: 5,
    });
    expect(rich.recommendedRatioPct).toBe(10);
    expect(rich.minViableCapitalUsd).toBe(5_000);
  });

  it('flags a book that cannot be fully copied at this capital', () => {
    const sim = simulateCopy({
      positions,
      leadEquityUsd: 1_000_000,
      capitalUsd: 500,
      ratio: 1,
      maxLeverage: 5,
    });
    expect(sim.fullyCopyable).toBe(false);
    expect(sim.recommendedRatioPct).toBe(100);
  });
});

describe('planEnrichment', () => {
  const metaAt = (fullAgeMs: number, updatedAgeMs: number): LeadMeta =>
    meta({ fullAt: NOW - fullAgeMs, updatedAt: NOW - updatedAgeMs });

  it('does a full pass for unknown or stale wallets and light passes for hot ones', () => {
    const candidates = ['0xa', '0xb', '0xc', '0xd'];
    const metas = new Map<string, LeadMeta>([
      ['0xa', metaAt(1 * HOUR, 30 * 60_000)], // hot, light-stale
      ['0xb', metaAt(1 * HOUR, 60_000)], // fresh: skip
      ['0xc', metaAt(20 * HOUR, 20 * HOUR)], // full-stale
    ]);
    const plan = planEnrichment(candidates, metas, NOW, { hotRank: 2 });
    expect(plan).toEqual([
      { address: '0xc', mode: 'full' },
      { address: '0xd', mode: 'full' },
      { address: '0xa', mode: 'light' },
    ]);
  });

  it('caps full refreshes per tick', () => {
    const candidates = Array.from({ length: 20 }, (_, i) => `0x${i}`);
    const plan = planEnrichment(candidates, new Map(), NOW, { maxFull: 5 });
    expect(plan).toHaveLength(5);
  });
});

describe('selectUniverse', () => {
  const wallet = (address: string, extra: Partial<HlStatsWallet>): HlStatsWallet => ({
    address,
    perpEquity: 100_000,
    pnlDay: 100,
    pnlWeek: 500,
    pnlMonth: 5_000,
    pnlAllTime: 50_000,
    volumeDay: 10_000,
    volumeWeek: 500_000,
    volumeMonth: 2_000_000,
    volumeAllTime: 10_000_000,
    pnlPercentAllTime: 10,
    roiDay: 0.01,
    roiWeek: 0.03,
    roiMonth: 0.1,
    displayName: null,
    ...extra,
  });

  it('keeps steady compounders that the top-PnL cut would miss, and the KOLs', () => {
    const kol = KOL_REGISTRY[0]?.address ?? '';
    const wallets = [
      wallet('0xwhale', { pnlAllTime: 90_000_000, perpEquity: 50_000_000, pnlMonth: -5 }),
      wallet('0xcompounder', { roiMonth: 0.4 }),
      wallet('0xtiny', { perpEquity: 1_000, roiMonth: 9 }),
      wallet('0xanomaly', { roiMonth: 40 }),
      wallet(kol, { pnlMonth: -10, pnlWeek: -1 }),
    ];
    const selection = selectUniverse(wallets, [kol]);
    const compounders = selection.compounders.map((w) => w.address);
    expect(compounders).toContain('0xcompounder');
    expect(compounders).not.toContain('0xtiny');
    expect(compounders).not.toContain('0xanomaly');
    expect(selection.kols.map((w) => w.address)).toEqual([kol]);
    expect(new Set(selection.union.map((w) => w.address)).size).toBe(selection.union.length);
  });
});

describe('kol registry', () => {
  it('has unique lowercase 0x addresses', () => {
    const seen = new Set<string>();
    for (const entry of KOL_REGISTRY) {
      expect(entry.address).toMatch(/^0x[0-9a-f]{40}$/);
      expect(seen.has(entry.address)).toBe(false);
      seen.add(entry.address);
    }
  });

  it('flags the institutional market makers and resolves badges case-insensitively', () => {
    const wintermute = getKolEntry('0xECB63CAA47C7C4E77F60F1CE858CF28DC2B82B00');
    expect(wintermute?.isInstitutionalMm).toBe(true);
    expect(kolBadge('0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00')?.kolName).toBe('Wintermute');
    expect(kolBadge('0x0000000000000000000000000000000000000001')).toBeNull();
    const tierA = KOL_REGISTRY.filter((k) => k.tier === 'A');
    expect(tierA.length).toBeGreaterThanOrEqual(9);
    expect(tierA.every((k) => !k.isInstitutionalMm)).toBe(true);
  });
});
