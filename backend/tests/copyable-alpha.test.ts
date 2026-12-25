import { describe, expect, it } from 'vitest';
import { selectAutoMatches } from '../src/leads/auto-match.js';
import { evaluateCopyableAlpha, simulate30dFollowerBacktest } from '../src/leads/copyable-alpha.js';
import type { ScoredWallet } from '../src/leads/leaderboard-service.js';
import type { FillLike, LeadMeta } from '../src/leads/steady-alpha.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function baseMeta(overrides: Partial<LeadMeta> = {}): LeadMeta {
  return {
    version: 2,
    updatedAt: NOW,
    fullAt: NOW,
    totalEquity: 250_000,
    lastActiveAt: NOW - 2 * HOUR,
    tradesPerDay7d: 4,
    tradesPerDay30d: 4,
    openFrequency7d: 2,
    orders7d: 28,
    positionCount: 3,
    effectiveLeverage: 3,
    minPositionFraction: 0.1,
    topCoins: ['BTC', 'ETH'],
    roi30dPct: 22,
    sharpeRatio: 2.6,
    maxDrawdown30d: 0.09,
    winRate30d: 0.6,
    avgHoldMinutes: 180,
    profitFactor30d: 2.1,
    singleTradeOutlier: 0.25,
    followerSimRoi30dPct: 18.5,
    followerSimWinRatePct: 58,
    followerSimTrades30d: 24,
    positions: [],
    signals: [],
    ...overrides,
  };
}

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

describe('evaluateCopyableAlpha — 5 hard exclusion gates', () => {
  const cleanInput = () => ({
    totalEquity: 250_000,
    volumeMonth: 3_000_000,
    volumeWeek: 800_000,
    volumeDay: 120_000,
    pnlDay: 1_500,
    pnlWeek: 9_000,
    pnlMonth: 45_000,
    pnlAllTime: 300_000,
    roi30dPct: 22,
    sharpeRatio: 2.6,
    maxDrawdown30d: 0.09,
    tradesPerDay: 4,
    lastActiveAt: NOW - 2 * HOUR,
    positionCount: 3,
    effectiveLeverage: 3,
    isInstitutionalMm: false,
    meta: baseMeta(),
    now: NOW,
  });

  it('passes a clean steady compounder', () => {
    const res = evaluateCopyableAlpha(cleanInput());
    expect(res.copyable).toBe(true);
    expect(res.excludeReasons).toEqual([]);
    expect(res.copyableAlphaScore).toBeGreaterThanOrEqual(60);
  });

  it('excludes HFT_MM_BOT by institutional flag, >15 positions, or >30 trades/day', () => {
    expect(
      evaluateCopyableAlpha({ ...cleanInput(), isInstitutionalMm: true }).excludeReasons,
    ).toContain('HFT_MM_BOT');
    expect(evaluateCopyableAlpha({ ...cleanInput(), positionCount: 16 }).excludeReasons).toContain(
      'HFT_MM_BOT',
    );
    expect(evaluateCopyableAlpha({ ...cleanInput(), tradesPerDay: 31 }).excludeReasons).toContain(
      'HFT_MM_BOT',
    );
  });

  it('excludes DORMANT_OR_EMPTY when equity < $10K or inactive > 7d', () => {
    expect(evaluateCopyableAlpha({ ...cleanInput(), totalEquity: 9_500 }).excludeReasons).toContain(
      'DORMANT_OR_EMPTY',
    );
    expect(
      evaluateCopyableAlpha({ ...cleanInput(), lastActiveAt: NOW - 8 * DAY }).excludeReasons,
    ).toContain('DORMANT_OR_EMPTY');
  });

  it('excludes DEGEN_OR_LUCKY on >35% DD, >15x leverage, or >70% single-trade outlier', () => {
    expect(
      evaluateCopyableAlpha({ ...cleanInput(), maxDrawdown30d: 0.4 }).excludeReasons,
    ).toContain('DEGEN_OR_LUCKY');
    expect(
      evaluateCopyableAlpha({ ...cleanInput(), effectiveLeverage: 18 }).excludeReasons,
    ).toContain('DEGEN_OR_LUCKY');
    expect(
      evaluateCopyableAlpha({
        ...cleanInput(),
        meta: baseMeta({ singleTradeOutlier: 0.82, followerSimTrades30d: 5 }),
      }).excludeReasons,
    ).toContain('DEGEN_OR_LUCKY');
  });

  it('excludes LATENCY_SCALPER when avgHoldMinutes < 15', () => {
    const res = evaluateCopyableAlpha({
      ...cleanInput(),
      meta: baseMeta({ avgHoldMinutes: 9 }),
    });
    expect(res.copyable).toBe(false);
    expect(res.excludeReasons).toContain('LATENCY_SCALPER');
  });

  it('excludes SLOW_MEGA_WHALE when equity > $15M and monthly turnover < 0.5x', () => {
    const res = evaluateCopyableAlpha({
      ...cleanInput(),
      totalEquity: 25_000_000,
      volumeMonth: 5_000_000,
    });
    expect(res.copyable).toBe(false);
    expect(res.excludeReasons).toContain('SLOW_MEGA_WHALE');
  });
});

describe('simulate30dFollowerBacktest', () => {
  it('computes FIFO hold minutes, profit factor, and 2-min lag net ROI', () => {
    const fills: FillLike[] = [
      fill(1, NOW - 10 * DAY, { direction: 'Open Long', size: '0.5', px: '100000' }),
      fill(2, NOW - 10 * DAY + 120 * MIN, {
        direction: 'Close Long',
        size: '0.5',
        px: '102000',
        closedPnl: '1000',
      }),
      fill(3, NOW - 5 * DAY, { direction: 'Open Short', size: '0.5', px: '100000' }),
      fill(4, NOW - 5 * DAY + 60 * MIN, {
        direction: 'Close Short',
        size: '0.5',
        px: '100400',
        closedPnl: '-200',
      }),
    ];
    const bt = simulate30dFollowerBacktest(fills, 10_000, NOW);
    expect(bt.followerSimTrades30d).toBe(2);
    expect(bt.avgHoldMinutes).toBeGreaterThanOrEqual(85);
    expect(bt.avgHoldMinutes).toBeLessThanOrEqual(95);
    expect(bt.profitFactor30d).toBeCloseTo(5, 1);
    expect(bt.followerSimWinRatePct).toBeCloseTo(50);
    // Raw net = +800 on 10,000 = +8%, minus lag+fee drag -> slightly below +8%
    expect(bt.followerSimRoi30dPct).toBeGreaterThan(6);
    expect(bt.followerSimRoi30dPct).toBeLessThan(8);
  });

  it('detects single-trade outlier when >= 3 closed trades exist', () => {
    const fills: FillLike[] = [
      fill(1, NOW - 8 * DAY, { direction: 'Open Long' }),
      fill(2, NOW - 8 * DAY + 60 * MIN, { direction: 'Close Long', closedPnl: '900' }),
      fill(3, NOW - 6 * DAY, { direction: 'Open Long' }),
      fill(4, NOW - 6 * DAY + 60 * MIN, { direction: 'Close Long', closedPnl: '50' }),
      fill(5, NOW - 4 * DAY, { direction: 'Open Long' }),
      fill(6, NOW - 4 * DAY + 60 * MIN, { direction: 'Close Long', closedPnl: '50' }),
    ];
    const bt = simulate30dFollowerBacktest(fills, 10_000, NOW);
    expect(bt.singleTradeOutlier).toBeCloseTo(0.9);
  });
});

describe('selectAutoMatches', () => {
  function scored(address: string, score: number, topCoins: string[], dd = 0.08): ScoredWallet {
    return {
      row: { address } as ScoredWallet['row'],
      meta: baseMeta({ topCoins, maxDrawdown30d: dd }),
      score: {
        score,
        basis: 'full',
        activityState: 'ACTIVE',
        totalEquity: 200_000,
        roi30dPct: 20,
        tags: [],
        components: { sharpe: 20, freq: 20, dd: 15, roi: 10, fit: 10, decay: 1 },
      },
      extras: {
        totalEquity: 200_000,
        roi30dPct: 20,
        sharpeRatio: 2.5,
        winRate30d: 0.6,
        maxDrawdown30d: dd,
        tradesPerDay: 4,
        openFrequency: 2,
        lastActiveAt: new Date(NOW - HOUR).toISOString(),
        positionCount: 3,
        effectiveLeverage: 3,
        singleTradeOutlier: 0.25,
        dataStaleHours: 0.5,
        topCoins,
        steadyAlphaScore: score,
        copyable: true,
        excludeReasons: [],
        avgHoldMinutes: 180,
        profitFactor30d: 2.1,
        followerSimRoi30dPct: 16,
        followerSimWinRatePct: 60,
        followerSimTrades30d: 20,
        copyableAlphaScore: score,
        isRwaSpecialist: true,
        rwaAlphaScore: score,
        rwaVolumeSharePct: 50,
        rwaSimRoi30dPct: 16,
        rwaTrades30d: 10,
        rwaPositionCount: 2,
        rwaTopCoins: topCoins,
        rwaSectors: ['ai_chips'],
        leadProfile: null,
        scoreBasis: 'full',
        activityState: 'ACTIVE',
        tags: [],
        hlDisplayName: address,
        kol: null,
      },
    };
  }

  it('picks 3 low-correlation copyable traders with fixed_notional configs', () => {
    const pool = [
      scored('0x1', 95, ['BTC', 'ETH']),
      scored('0x2', 92, ['BTC', 'ETH']), // high overlap with 0x1
      scored('0x3', 88, ['SOL', 'HYPE']),
      scored('0x4', 85, ['NVDA', 'GOLD']),
    ];
    const res = selectAutoMatches(pool, { capitalUsd: 1_000, riskProfile: 'balanced' });
    expect(res.matches).toHaveLength(3);
    expect(res.matches.map((m) => m.address)).toEqual(['0x1', '0x3', '0x4']);
    expect(res.matches[0]?.recommendedConfig).toMatchObject({
      sizingMode: 'fixed_notional',
      fixedOrderUsd: 120,
      maxOpenPositions: 5,
      maxLeverage: 5,
    });
    expect(res.summary.perTradeUsd).toBe(120);
    expect(res.summary.totalMaxOpenPositions).toBe(15);
  });
});
