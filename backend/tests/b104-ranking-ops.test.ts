import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  followFindMany: vi.fn(async () => [] as Array<{ smartMoney?: { address?: string } }>),
  smartMoneyFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  copyTradeFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  copyTradeUpdateMany: vi.fn(async () => ({ count: 1 })),
  userFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  userUpdate: vi.fn(async () => ({})),
  userUpdateMany: vi.fn(async () => ({ count: 1 })),
  snapshotCreate: vi.fn(async () => ({})),
  getAccountSummary: vi.fn(),
  getPositions: vi.fn(async () => []),
  getRecentFills: vi.fn(async () => []),
  redisGet: vi.fn(async () => null as string | null),
  redisSet: vi.fn(async () => 'OK'),
  redisDel: vi.fn(async () => 1),
  redisMget: vi.fn(async () => [] as Array<string | null>),
}));

vi.mock('../src/lib/db.js', () => ({
  prisma: {
    follow: { findMany: mocks.followFindMany },
    smartMoney: { findMany: mocks.smartMoneyFindMany },
    copyTrade: {
      findMany: mocks.copyTradeFindMany,
      updateMany: mocks.copyTradeUpdateMany,
    },
    user: {
      findMany: mocks.userFindMany,
      update: mocks.userUpdate,
      updateMany: mocks.userUpdateMany,
    },
    userEquitySnapshot: { create: mocks.snapshotCreate },
  },
}));

vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: mocks.redisGet,
    set: mocks.redisSet,
    del: mocks.redisDel,
    mget: mocks.redisMget,
    on: vi.fn(),
  },
}));

vi.mock('../src/hyperliquid/account.js', () => ({
  USER_FILLS_PAGE_SIZE: 2000,
  getAccountSummary: mocks.getAccountSummary,
  getPortfolio: vi.fn(async () => []),
  getPositions: mocks.getPositions,
  getRecentFills: mocks.getRecentFills,
}));

import { candidateAddresses, positionShape } from '../src/leads/activity-enricher.js';
import {
  evaluateBoutiqueSteady,
  evaluateCopyableAlpha,
  simulate30dFollowerBacktest,
} from '../src/leads/copyable-alpha.js';
import { clearKolPositionsCache, refreshKolLivePositions } from '../src/leads/kol-positions.js';
import { KOL_REGISTRY } from '../src/leads/kol-registry.js';
import type { FillLike, LeadMeta } from '../src/leads/steady-alpha.js';
import { runCopyFillAudit } from '../src/workers/copy-fill-audit.js';
import type { CopyAuditInfoClient } from '../src/workers/copy-fill-audit.js';
import { runEquitySnapshot } from '../src/workers/equity-snapshot.js';
import { runSpecialtyMetricsSync } from '../src/workers/specialty-sync.js';

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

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

function baseMeta(overrides: Partial<LeadMeta> = {}): LeadMeta {
  return {
    version: 2,
    updatedAt: NOW,
    fullAt: NOW,
    totalEquity: 250_000,
    lastActiveAt: NOW - 2 * HOUR,
    tradesPerDay7d: 3,
    tradesPerDay30d: 3,
    openFrequency7d: 1.5,
    orders7d: 21,
    positionCount: 2,
    effectiveLeverage: 3,
    minPositionFraction: 0.1,
    topCoins: ['BTC', 'ETH'],
    roi30dPct: 22,
    sharpeRatio: 5.5,
    maxDrawdown30d: 0.08,
    winRate30d: 0.62,
    avgHoldMinutes: 180,
    profitFactor30d: 2.2,
    singleTradeOutlier: 0.25,
    followerSimRoi30dPct: 18,
    followerSimWinRatePct: 60,
    followerSimTrades30d: 12,
    positions: [],
    signals: [],
    ...overrides,
  };
}

describe('Beta 1.0.4 — Ranking, Data Hygiene & Ops fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.followFindMany.mockResolvedValue([]);
    mocks.smartMoneyFindMany.mockResolvedValue([]);
    mocks.copyTradeFindMany.mockResolvedValue([]);
    mocks.copyTradeUpdateMany.mockResolvedValue({ count: 1 });
    mocks.userFindMany.mockResolvedValue([]);
    mocks.userUpdate.mockResolvedValue({});
    mocks.userUpdateMany.mockResolvedValue({ count: 1 });
    mocks.snapshotCreate.mockResolvedValue({});
    mocks.getPositions.mockResolvedValue([]);
    mocks.getRecentFills.mockResolvedValue([]);
    mocks.redisGet.mockResolvedValue(null);
    mocks.redisSet.mockResolvedValue('OK');
    mocks.redisMget.mockResolvedValue([]);
    clearKolPositionsCache();
  });

  describe('copyable-alpha backtest & gates', () => {
    it('groups partial closing fills by oid so 10 partial fills do not defeat singleTradeOutlier', () => {
      const fills: FillLike[] = [
        // Trade 1: big winner split across 10 partial closing fills sharing oid=100
        fill(10, NOW - 10 * DAY, { direction: 'Open Long', size: '1.0', px: '100000' }),
        ...Array.from({ length: 10 }, (_, idx) =>
          fill(100, NOW - 10 * DAY + 120 * MIN + idx * 100, {
            direction: 'Close Long',
            size: '0.1',
            px: '100900',
            closedPnl: '90', // total = 900
          }),
        ),
        // Trade 2: small win
        fill(11, NOW - 6 * DAY, { direction: 'Open Long', size: '0.1', px: '100000' }),
        fill(101, NOW - 6 * DAY + 120 * MIN, {
          direction: 'Close Long',
          size: '0.1',
          px: '100500',
          closedPnl: '50',
        }),
        // Trade 3: small win
        fill(12, NOW - 4 * DAY, { direction: 'Open Long', size: '0.1', px: '100000' }),
        fill(102, NOW - 4 * DAY + 120 * MIN, {
          direction: 'Close Long',
          size: '0.1',
          px: '100500',
          closedPnl: '50',
        }),
      ];

      const bt = simulate30dFollowerBacktest(fills, 10_000, NOW);
      expect(bt.followerSimTrades30d).toBe(3);
      expect(bt.singleTradeOutlier).toBeCloseTo(0.9, 5);
    });

    it('charges round-trip 11 bps fee drag instead of single-side 5.5 bps', () => {
      // Hold 15m => lagPenaltyBps = 18 bps; + 11 bps round-trip = 29 bps on $100k = $290 drag
      const fills: FillLike[] = [
        fill(1, NOW - 5 * DAY, { direction: 'Open Long', size: '1.0', px: '100000' }),
        fill(2, NOW - 5 * DAY + 15 * MIN, {
          direction: 'Close Long',
          size: '1.0',
          px: '100000',
          closedPnl: '300',
        }),
      ];
      const bt = simulate30dFollowerBacktest(fills, 10_000, NOW);
      // 300 - 290 = 10 USD on 10,000 = +0.10% (single-side 5.5 bps would have yielded +0.65%)
      expect(bt.followerSimRoi30dPct).toBeCloseTo(0.1, 2);
    });

    it('rejects unenriched meta==null wallets from copyable unless verified', () => {
      const base = {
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
        tradesPerDay: null,
        lastActiveAt: null,
        positionCount: null,
        effectiveLeverage: null,
        meta: null,
        now: NOW,
      };
      const unverified = evaluateCopyableAlpha(base);
      expect(unverified.copyable).toBe(false);
      expect(unverified.excludeReasons).toContain('UNENRICHED_META');

      const verified = evaluateCopyableAlpha({ ...base, isVerifiedLead: true });
      expect(verified.copyable).toBe(true);
    });

    it('enforces >=5 closed trades, positive followerSimRoi30dPct, PF>=1.15, and no flat-0x loophole', () => {
      const validBoutique = {
        copyable: true,
        copyableAlphaScore: 85,
        totalEquity: 250_000,
        effectiveLeverage: 3.0,
        maxDrawdown30d: 0.08,
        roi30dPct: 24,
        pnlDay: 1_200,
        pnlWeek: 8_000,
        pnlMonth: 35_000,
        pnlAllTime: 120_000,
        sharpeRatio: 5.5,
        winRate30d: 0.62,
        followerSimRoi30dPct: 16,
        profitFactor30d: 1.8,
        singleTradeOutlier: 0.25,
        followerSimTrades30d: 10,
        tradesPerDay: 2.0,
        hasMeta: true,
      };

      expect(evaluateBoutiqueSteady(validBoutique).steadyGrade).toBe('S');

      // < 5 closed trades fails
      expect(
        evaluateBoutiqueSteady({ ...validBoutique, followerSimTrades30d: 4 }).boutiqueEligible,
      ).toBe(false);

      // meta == null fails
      expect(evaluateBoutiqueSteady({ ...validBoutique, hasMeta: false }).boutiqueEligible).toBe(
        false,
      );

      // negative followerSimRoi30dPct fails
      const negSim = evaluateBoutiqueSteady({ ...validBoutique, followerSimRoi30dPct: -1.5 });
      expect(negSim.boutiqueEligible).toBe(false);
      expect(negSim.steadyGrade).toBe('B');

      // profitFactor30d < 1.15 fails
      const lowPf = evaluateBoutiqueSteady({ ...validBoutique, profitFactor30d: 1.1 });
      expect(lowPf.boutiqueEligible).toBe(false);
      expect(lowPf.steadyGrade).toBe('B');

      // Flat wallet (effectiveLeverage = 0 or null): never LOW_LEVERAGE, never Grade S or A+
      const flatZero = evaluateBoutiqueSteady({ ...validBoutique, effectiveLeverage: 0 });
      expect(flatZero.steadyHighlights).not.toContain('LOW_LEVERAGE');
      expect(flatZero.steadyGrade).toBe('A');

      const flatNull = evaluateBoutiqueSteady({ ...validBoutique, effectiveLeverage: null });
      expect(flatNull.steadyHighlights).not.toContain('LOW_LEVERAGE');
      expect(flatNull.steadyGrade).toBe('A');
    });

    it('positionShape returns effectiveLeverage: null when flat (0 positions)', () => {
      expect(positionShape([], 250_000)).toEqual({
        effectiveLeverage: null,
        minPositionFraction: null,
      });
    });
  });

  describe('actively followed leads unioned into candidateAddresses', () => {
    it('places active/paused followed leads at the front of activity-enricher candidates', async () => {
      const followedAddr = '0x10b6f072fa000000000000000000000000000001';
      mocks.followFindMany.mockResolvedValueOnce([
        { smartMoney: { address: followedAddr.toUpperCase() } },
      ]);
      const list = await candidateAddresses();
      expect(list[0]).toBe(followedAddr);
    });
  });

  describe('KOL registry deduplication & inactive sorting', () => {
    it('contains only one TheWhiteWhaleHL entry and no duplicate dead address', () => {
      const whiteWhales = KOL_REGISTRY.filter((k) => k.kolHandle === 'TheWhiteWhaleHL');
      expect(whiteWhales).toHaveLength(1);
      expect(
        KOL_REGISTRY.some((k) => k.address === '0xd5ff5491f6f3c80438e02c281726757baf4d1070'),
      ).toBe(false);
    });

    it('tags <$100 equity + 0-position KOLs as inactive: true and sorts them at the bottom', async () => {
      const publicKols = KOL_REGISTRY.filter((k) => !k.isInstitutionalMm);
      const deadAddr = publicKols[0]!.address;
      const fundedFlatAddr = publicKols[1]!.address;

      mocks.getAccountSummary.mockImplementation(async (addr: string) => {
        if (addr === deadAddr) return { totalEquity: 25 };
        if (addr === fundedFlatAddr) return { totalEquity: 50_000 };
        return { totalEquity: 10_000 };
      });
      mocks.getPositions.mockResolvedValue([]);

      const res = await refreshKolLivePositions();
      const deadEntry = res.kols.find((k) => k.address === deadAddr);
      const fundedEntry = res.kols.find((k) => k.address === fundedFlatAddr);
      expect(deadEntry?.inactive).toBe(true);
      expect(fundedEntry?.inactive).toBe(false);
      // Dead inactive KOL must be sorted after funded non-inactive KOLs
      expect(res.kols[res.kols.length - 1]?.address).toBe(deadAddr);
    });
  });

  describe('copy-fill-audit 24h SL reconciliation & 72h cutoff', () => {
    it('reconciles EXTERNAL_FLAT_RECONCILED using closest closing fill within 24h prior and queries 72h window', async () => {
      const triggeredAt = new Date('2026-12-17T12:00:00.000Z');
      const slCloseTime = triggeredAt.getTime() - 6 * HOUR; // 6h earlier (> old 10m window, within 24h)
      const olderCloseTime = triggeredAt.getTime() - 18 * HOUR; // unrelated earlier close

      mocks.copyTradeFindMany.mockResolvedValueOnce([
        {
          id: 'ct-sl-1',
          coin: 'xyz:NVDA',
          copyOid: null,
          reasonCode: 'EXTERNAL_FLAT_RECONCILED',
          expectedPrice: '120',
          filledSizeCoin: null,
          side: 'long',
          triggerType: 'close',
          triggeredAt,
          follow: { user: { address: `0x${'b'.repeat(40)}` } },
        },
      ]);

      const client: CopyAuditInfoClient = {
        userFillsByTime: vi.fn(async () => [
          {
            oid: 500,
            coin: 'xyz:NVDA',
            dir: 'Close Long',
            side: 'A',
            px: '130',
            sz: '1',
            fee: '0.1',
            feeToken: 'USDC',
            closedPnl: '15',
            time: olderCloseTime,
          },
          {
            oid: 501,
            coin: 'xyz:NVDA',
            dir: 'Close Long',
            side: 'A',
            px: '114',
            sz: '1',
            fee: '0.06',
            feeToken: 'USDC',
            closedPnl: '-6',
            time: slCloseTime,
          },
        ]),
      };

      const res = await runCopyFillAudit(client);
      expect(res).toEqual({ inspected: 1, reconciled: 1, unresolved: 0 });
      expect(mocks.copyTradeUpdateMany).toHaveBeenCalledWith({
        where: { id: 'ct-sl-1', fillPrice: null },
        data: expect.objectContaining({
          fillPrice: 114,
          realizedPnlUsd: -6,
          feeUsd: 0.06,
        }),
      });

      // Verify 72h cutoff on findMany query
      const findArgs = mocks.copyTradeFindMany.mock.calls[0]?.[0] as {
        where: { triggeredAt: { gte: Date } };
      };
      const ageHours = (Date.now() - findArgs.where.triggeredAt.gte.getTime()) / HOUR;
      expect(ageHours).toBeGreaterThan(71.5);
      expect(ageHours).toBeLessThan(72.5);
    });
  });

  describe('equity-snapshot unified-margin non-double-counting', () => {
    it('records perpEquityUsd = totalEquity - spotUsdc so perp + spot == totalEquity', async () => {
      mocks.userFindMany.mockResolvedValueOnce([
        { id: 'u1', address: '0x1111111100000000000000000000000000000001', fundedAt: null },
        { id: 'u2', address: '0x1111111100000000000000000000000000000002', fundedAt: new Date() },
      ]);
      mocks.getAccountSummary
        .mockResolvedValueOnce({
          totalEquity: 464.02,
          perp: { accountValue: '0' },
          spot: { usdcBalance: 464.02 },
        })
        .mockResolvedValueOnce({
          totalEquity: 1000,
          perp: { accountValue: '1000' },
          spot: { usdcBalance: 0 },
        });

      const res = await runEquitySnapshot();
      expect(res).toEqual({ users: 2, newlyFunded: 1 });
      expect(mocks.snapshotCreate).toHaveBeenNthCalledWith(1, {
        data: {
          userId: 'u1',
          perpEquityUsd: '0.0000',
          spotEquityUsd: '464.0200',
        },
      });
      expect(mocks.snapshotCreate).toHaveBeenNthCalledWith(2, {
        data: {
          userId: 'u2',
          perpEquityUsd: '1000.0000',
          spotEquityUsd: '0.0000',
        },
      });
      // Unified user with $464.02 total equity still gets fundedAt stamped
      expect(mocks.userUpdate).toHaveBeenCalledTimes(1);
    });
  });

  describe('ops subtraction switches (specialty-metrics)', () => {
    it('skips runSpecialtyMetricsSync cleanly when SPECIALTY_METRICS_ENABLED is false (default)', async () => {
      const res = await runSpecialtyMetricsSync();
      expect(res).toEqual({ processed: 0, acted: false });
      expect(mocks.smartMoneyFindMany).not.toHaveBeenCalled();
    });
  });
});
