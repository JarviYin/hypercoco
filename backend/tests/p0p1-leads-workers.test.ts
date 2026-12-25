import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  kv: new Map<string, string>(),
  env: {
    ADMIN_ADDRESSES: '',
    HL_MAINNET: true,
    HYPERCOCO_BUILDER_FEE_BPS: 4,
    SPECIALTY_METRICS_ENABLED: false,
  },
  getPositions: vi.fn(),
  getAccountSummary: vi.fn(),
  getOpenOrders: vi.fn(),
  getRecentFills: vi.fn(),
  getFillsByTime: vi.fn(),
  getFillsByTimeWindow: vi.fn(),
  smartMoneyFindMany: vi.fn(),
  smartMoneyUpdate: vi.fn(),
  traderSpecialtyFindMany: vi.fn(),
  traderSpecialtyUpsert: vi.fn(),
}));

vi.mock('../src/lib/env.js', () => ({ env: mocks.env }));
vi.mock('../src/lib/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: vi.fn(async (k: string) => mocks.kv.get(k) ?? null),
    mget: vi.fn(async () => []),
    set: vi.fn(async (k: string, v: string) => {
      mocks.kv.set(k, v);
      return 'OK';
    }),
  },
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: {
    smartMoney: {
      findMany: mocks.smartMoneyFindMany,
      update: mocks.smartMoneyUpdate,
    },
    traderSpecialty: {
      findMany: mocks.traderSpecialtyFindMany,
      upsert: mocks.traderSpecialtyUpsert,
      update: vi.fn(),
    },
  },
}));
vi.mock('../src/hyperliquid/account.js', () => ({
  getPositions: mocks.getPositions,
  getAccountSummary: mocks.getAccountSummary,
  getOpenOrders: mocks.getOpenOrders,
  getRecentFills: mocks.getRecentFills,
  getFillsByTime: mocks.getFillsByTime,
  getFillsByTimeWindow: mocks.getFillsByTimeWindow,
}));

import { analyzeWallet } from '../src/hyperliquid/wallet-analysis.js';
import {
  clearKolPositionsCache,
  computeKolRoi30d,
  refreshKolLivePositions,
} from '../src/leads/kol-positions.js';
import { KOL_REGISTRY } from '../src/leads/kol-registry.js';
import {
  clearTraderPositionsCache,
  getTraderLivePositions,
} from '../src/leads/trader-positions.js';
import { hlRequestGate, hlUserFillsWeight } from '../src/lib/hl-request-gate.js';
import { fetchAllFills } from '../src/workers/fill-sync.js';
import { runSpecialtyMetricsSync } from '../src/workers/specialty-sync.js';

describe('P0/P1 leads, analysis & specialty workers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.kv.clear();
    clearKolPositionsCache();
    clearTraderPositionsCache();
    mocks.smartMoneyFindMany.mockResolvedValue([]);
    mocks.traderSpecialtyFindMany.mockResolvedValue([]);
    mocks.getPositions.mockResolvedValue([]);
    mocks.getAccountSummary.mockResolvedValue({
      totalEquity: 100_000,
      perp: { marginUsageRatio: 0.1, positionCount: 0 },
    });
    mocks.getOpenOrders.mockResolvedValue([]);
    mocks.getRecentFills.mockResolvedValue([]);
    mocks.getFillsByTime.mockResolvedValue([]);
  });

  it('computeKolRoi30d guards near-zero equity, never uses pnlPercentAllTime, and prefers portfolio ROI', () => {
    // Liquidated account ($30 left, -$14.6M 30D PnL) -> null instead of -48,755,646%
    expect(computeKolRoi30d({ pnl30d: -14_600_000, equityUsd: 30 })).toBeNull();
    // Emptied account ($0 equity, $0 30D PnL) -> null (never falls back to all-time ROI)
    expect(computeKolRoi30d({ pnl30d: 0, equityUsd: 0 })).toBeNull();
    // Normal compounder: $200k equity, +$40k 30d PnL -> starting base $160k -> +25%
    expect(computeKolRoi30d({ pnl30d: 40_000, equityUsd: 200_000 })).toBe(25);
    // Heavy loss still above $100 equity: $500 left, -$100k PnL -> base $100.5k -> -99.5%
    expect(computeKolRoi30d({ pnl30d: -100_000, equityUsd: 500 })).toBe(-99.5);
    // Enriched deposit-adjusted portfolio ROI wins when present
    expect(computeKolRoi30d({ pnl30d: -14_600_000, equityUsd: 30, metaRoi30dPct: -88.4 })).toBe(
      -88.4,
    );
  });

  it('preserves previous KOL positions on transient getPositions error, uses live equity drawdown, and passes limit 2000', async () => {
    const firstKol = KOL_REGISTRY.find((k) => !k.isInstitutionalMm)!;
    mocks.smartMoneyFindMany.mockResolvedValue([
      {
        address: firstKol.address,
        perpEquity: '5000000', // stale DB equity $5M
        pnlWeek: '-100000',
        pnlMonth: '-200000',
        pnlPercentAllTime: '1573.56',
      },
    ]);
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr === firstKol.address
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '2',
              entryPx: '95000',
              positionValue: '190000',
              unrealizedPnl: '2000',
              returnOnEquity: '0.1',
              liquidationPx: '70000',
              marginUsed: '19000',
              maxLeverage: 40,
              leverage: { type: 'cross', value: 10 },
              funding: { allTime: '0', sinceOpen: '0' },
            },
          ]
        : [],
    );
    // Live equity dropped to $50k (real drawdown / withdrawal — must NOT be masked by $5M DB equity)
    mocks.getAccountSummary.mockImplementation(async (addr: string) => ({
      totalEquity: addr === firstKol.address ? 50_000 : 0,
    }));
    mocks.getRecentFills.mockResolvedValue([
      {
        coin: 'BTC',
        side: 'buy',
        px: '95000',
        size: '2',
        closedPnl: '0',
        direction: 'Open Long',
        feeToken: 'USDC',
        fee: '1',
        time: Date.now() - 3_600_000,
        hash: '0x1',
        oid: 1,
        tid: 1,
      },
    ]);

    const first = await refreshKolLivePositions();
    const kol1 = first.kols.find((k) => k.address === firstKol.address)!;
    expect(kol1.equityUsd).toBe(50_000);
    expect(kol1.positions).toHaveLength(1);
    expect(mocks.getRecentFills).toHaveBeenCalledWith(firstKol.address, 2000, undefined, {
      traffic: 'background',
    });

    // Second refresh: getPositions fails transiently for firstKol -> must preserve previous positions!
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr === firstKol.address) throw new Error('502 Bad Gateway');
      return [];
    });
    const second = await refreshKolLivePositions();
    const kol2 = second.kols.find((k) => k.address === firstKol.address)!;
    expect(kol2.positions).toHaveLength(1);
    expect(kol2.positions[0]?.coin).toBe('BTC');

    // Third refresh: minor 1% entryPx jitter (95000 -> 95950) must NOT re-trigger getRecentFills
    mocks.getRecentFills.mockClear();
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr === firstKol.address
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '2.1',
              entryPx: '95950',
              positionValue: '201495',
              unrealizedPnl: '2100',
              returnOnEquity: '0.1',
              liquidationPx: '70000',
              marginUsed: '20000',
              maxLeverage: 40,
              leverage: { type: 'cross', value: 10 },
              funding: { allTime: '0', sinceOpen: '0' },
            },
          ]
        : [],
    );
    await refreshKolLivePositions();
    expect(mocks.getRecentFills).not.toHaveBeenCalled();
  });

  it('returns GET trader positions fast without blocking indefinitely on slow background fills', async () => {
    const addr = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'ETH',
        side: 'long',
        size: '5',
        entryPx: '3000',
        positionValue: '15500',
        unrealizedPnl: '500',
        returnOnEquity: '0.15',
        liquidationPx: '2200',
        marginUsed: '1550',
        maxLeverage: 25,
        leverage: { type: 'cross', value: 10 },
        funding: { allTime: '0', sinceOpen: '0' },
      },
    ]);
    mocks.getAccountSummary.mockResolvedValue({ totalEquity: 25_000 });
    // Simulate a stalled background fills queue that never resolves during the HTTP call
    let releaseFills!: (v: unknown[]) => void;
    mocks.getRecentFills.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseFills = resolve;
        }),
    );

    const started = Date.now();
    const res = await getTraderLivePositions(addr);
    const elapsed = Date.now() - started;

    expect(res.equityUsd).toBe(25_000);
    expect(res.positions).toHaveLength(1);
    expect(res.positions[0]?.coin).toBe('ETH');
    expect(elapsed).toBeLessThan(2_200);

    // Cleanly resolve background fills so no pending handle remains
    releaseFills([]);
  });

  it('coalesces concurrent analyzeWallet calls via inflight deduplication', async () => {
    const addr = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    let releaseFills!: (v: unknown[]) => void;
    mocks.getFillsByTime.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseFills = resolve;
        }),
    );

    const p1 = analyzeWallet(addr);
    const p2 = analyzeWallet(addr);
    await new Promise((r) => setTimeout(r, 10));
    releaseFills([]);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.address).toBe(addr);
    expect(r2.address).toBe(addr);
    expect(mocks.getFillsByTime).toHaveBeenCalledTimes(1);
    expect(mocks.getPositions).toHaveBeenCalledTimes(1);
    expect(mocks.getAccountSummary).toHaveBeenCalledTimes(1);
  });

  it('specialty-sync prioritizes specialtiesSyncedAt: null wallets before stale wallets', async () => {
    (mocks.env as Record<string, unknown>).SPECIALTY_METRICS_ENABLED = true;
    try {
      mocks.smartMoneyFindMany.mockResolvedValueOnce([
        { id: 'unsynced-1', address: '0x3333333333333333333333333333333333333333' },
      ]);
      mocks.getFillsByTimeWindow.mockResolvedValue({
        fills: [],
        requestedStartTime: 0,
        requestedEndTime: Date.now(),
        coverageFrom: null,
        coverageTo: null,
        pagesFetched: 1,
        rawFillsFetched: 0,
        uniqueFillsFetched: 0,
        fullWindow: true,
        completeness: 'complete',
        retentionLimitReached: false,
      });

      await runSpecialtyMetricsSync(1);

      // First query MUST filter strictly for `specialtiesSyncedAt: null`
      expect(mocks.smartMoneyFindMany).toHaveBeenCalledTimes(1);
      expect(mocks.smartMoneyFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { isActive: true, specialtiesSyncedAt: null },
          take: 1,
        }),
      );
    } finally {
      (mocks.env as Record<string, unknown>).SPECIALTY_METRICS_ENABLED = false;
    }
  });

  it('trader-positions invalidates cached wave on side flip and does not poison cache on fills failure', async () => {
    const addr = '0xcccccccccccccccccccccccccccccccccccccccc';
    const baseNow = Date.now();
    const longOpenTs = baseNow - 7_200_000;
    const shortOpenTs = baseNow - 60_000;

    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseNow);
      // 1. Transient getRecentFills failure must NOT poison waveCacheByAddr
      mocks.getPositions.mockResolvedValue([
        {
          coin: 'BTC',
          side: 'long',
          size: '1',
          entryPx: '95000',
          positionValue: '95000',
          unrealizedPnl: '0',
          returnOnEquity: '0',
          liquidationPx: '70000',
          marginUsed: '9500',
          maxLeverage: 40,
          leverage: { type: 'cross', value: 10 },
          funding: { allTime: '0', sinceOpen: '0' },
        },
      ]);
      mocks.getAccountSummary.mockResolvedValue({ totalEquity: 50_000 });
      mocks.getRecentFills.mockRejectedValueOnce(new Error('502 transient'));
      const failedRes = await getTraderLivePositions(addr);
      expect(failedRes.positions[0]?.openedAt).toBeNull();

      // Advance 60s (past 45s memCache TTL, well inside 15m waveCacheByAddr TTL)
      // WITHOUT clearing waveCacheByAddr -> must re-fetch fills and succeed!
      vi.setSystemTime(baseNow + 60_000);
      mocks.kv.clear();
      mocks.getRecentFills.mockResolvedValueOnce([
        {
          coin: 'BTC',
          side: 'buy',
          px: '95000',
          size: '1',
          closedPnl: '0',
          direction: 'Open Long',
          feeToken: 'USDC',
          fee: '1',
          time: longOpenTs,
          hash: '0x1',
          oid: 1,
          tid: 1,
        },
      ]);
      const longRes = await getTraderLivePositions(addr);
      expect(longRes.positions[0]?.side).toBe('long');
      expect(longRes.positions[0]?.openedAt).toBe(new Date(longOpenTs).toISOString());

      // 3. Trader flips BTC long -> short while waveCacheByAddr still has BTC:long fresh.
      vi.setSystemTime(baseNow + 120_000);
      mocks.kv.clear();
      mocks.getPositions.mockResolvedValue([
        {
          coin: 'BTC',
          side: 'short',
          size: '-1',
          entryPx: '96000',
          positionValue: '96000',
          unrealizedPnl: '0',
          returnOnEquity: '0',
          liquidationPx: '120000',
          marginUsed: '9600',
          maxLeverage: 40,
          leverage: { type: 'cross', value: 10 },
          funding: { allTime: '0', sinceOpen: '0' },
        },
      ]);
      mocks.getRecentFills.mockResolvedValueOnce([
        {
          coin: 'BTC',
          side: 'sell',
          px: '96000',
          size: '1',
          closedPnl: '0',
          direction: 'Open Short',
          feeToken: 'USDC',
          fee: '1',
          time: shortOpenTs,
          hash: '0x2',
          oid: 2,
          tid: 2,
        },
      ]);
      const shortRes = await getTraderLivePositions(addr);
      expect(shortRes.positions[0]?.side).toBe('short');
      expect(shortRes.positions[0]?.openedAt).toBe(new Date(shortOpenTs).toISOString());
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves prior KOL snapshot from Redis on cold-start transient getPositions failure', async () => {
    const firstKol = KOL_REGISTRY.find((k) => !k.isInstitutionalMm)!;
    // Seed Redis with prior snapshot (simulating fresh container boot with empty memCache)
    mocks.kv.set(
      'leads:kol-positions:v1',
      JSON.stringify({
        updatedAt: new Date(Date.now() - 60_000).toISOString(),
        totalKols: 1,
        activeKols: 1,
        totalOpenPositions: 1,
        kols: [
          {
            address: firstKol.address,
            name: firstKol.name,
            tier: firstKol.tier,
            riskTier: firstKol.riskTier,
            styleTag: firstKol.styleTag,
            xHandle: firstKol.xHandle,
            equityUsd: 120_000,
            pnl7d: null,
            pnl30d: null,
            roi30d: null,
            totalExposureUsd: 50_000,
            totalUnrealizedPnlUsd: 1_500,
            positionCount: 1,
            positions: [
              {
                coin: 'ETH',
                side: 'long',
                size: 15,
                entryPx: 3200,
                markPx: 3300,
                positionValueUsd: 50_000,
                unrealizedPnlUsd: 1_500,
                roePct: 10,
                leverage: 5,
                leverageType: 'cross',
                liquidationPx: 2500,
                marginUsedUsd: 10_000,
                fundingSinceOpenUsd: 0,
                openedAt: null,
                holdDurationMs: null,
              },
            ],
          },
        ],
      }),
    );
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr === firstKol.address) throw new Error('503 cold-boot outage');
      return [];
    });

    const res = await refreshKolLivePositions();
    const preserved = res.kols.find((k) => k.address === firstKol.address)!;
    expect(preserved.positions).toHaveLength(1);
    expect(preserved.positions[0]?.coin).toBe('ETH');
    expect(preserved.equityUsd).toBe(120_000);
  });

  it('unwraps { at, data } Redis snapshot on cold boot, hydrates openedWaveCache, and caps fills fetches per tick', async () => {
    const publicKols = KOL_REGISTRY.filter((k) => !k.isInstitutionalMm);
    const cachedKol = publicKols[0]!;
    const cachedOpenedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
    mocks.kv.set(
      'leads:kol-positions:v1',
      JSON.stringify({
        at: Date.now() - 60_000,
        data: {
          updatedAt: new Date(Date.now() - 60_000).toISOString(),
          totalKols: 1,
          activeKols: 1,
          kols: [
            {
              address: cachedKol.address,
              handle: cachedKol.kolName,
              displayName: cachedKol.kolName,
              tier: cachedKol.tier,
              style: cachedKol.style,
              riskTier: cachedKol.riskTier,
              equityUsd: 500_000,
              pnl7d: null,
              pnl30d: null,
              roi30d: null,
              openPositionsCount: 1,
              totalExposureUsd: 100_000,
              totalUnrealizedPnlUsd: 2_000,
              positions: [
                {
                  coin: 'BTC',
                  side: 'long',
                  size: 1,
                  entryPx: 90_000,
                  markPx: 92_000,
                  liquidationPx: null,
                  positionValueUsd: 92_000,
                  marginUsedUsd: 18_400,
                  unrealizedPnlUsd: 2_000,
                  roePct: 10.8,
                  leverage: 5,
                  marginMode: 'cross',
                  fundingUsd: 0,
                  openedAt: cachedOpenedAt,
                  holdDurationMs: 3 * 3_600_000,
                },
              ],
            },
          ],
        },
      }),
    );

    // 1) Warm Redis snapshot: first KOL already has cached BTC wave -> 0 fills fetch.
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr === cachedKol.address) {
        return [
          {
            coin: 'BTC',
            side: 'long',
            size: '1',
            entryPx: '90000',
            positionValue: '92000',
            unrealizedPnl: '2000',
            returnOnEquity: '0.1',
            liquidationPx: null,
            marginUsed: '18400',
            leverage: { type: 'cross', value: 5 },
          },
        ];
      }
      return [];
    });
    const warmRes = await refreshKolLivePositions();
    expect(mocks.getRecentFills).not.toHaveBeenCalled();
    expect(warmRes.kols.find((k) => k.address === cachedKol.address)?.positions[0]?.openedAt).toBe(
      cachedOpenedAt,
    );

    // 2) Cold empty Redis with 8 active KOLs -> fills fetches strictly capped at 4 per tick.
    clearKolPositionsCache();
    mocks.kv.clear();
    mocks.getRecentFills.mockClear();
    const activeSet = new Set(publicKols.slice(0, 8).map((k) => k.address));
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (!activeSet.has(addr)) return [];
      return [
        {
          coin: 'ETH',
          side: 'long',
          size: '10',
          entryPx: '3000',
          positionValue: '30000',
          unrealizedPnl: '100',
          returnOnEquity: '0.05',
          liquidationPx: null,
          marginUsed: '6000',
          leverage: { type: 'cross', value: 5 },
        },
      ];
    });
    await refreshKolLivePositions();
    expect(mocks.getRecentFills).toHaveBeenCalledTimes(4);
  });

  it('fill-sync fetchAllFills uses dynamic actualWeight (weight: 20 + hlUserFillsWeight) instead of flat 120w', async () => {
    const spy = vi.spyOn(hlRequestGate, 'run').mockImplementation(async (fn) => fn());
    try {
      const fakeClient = {
        info: {
          userFillsByTime: vi.fn().mockResolvedValue([]),
        },
      } as unknown as Parameters<typeof fetchAllFills>[0];
      const rows = await fetchAllFills(
        fakeClient,
        '0x4444444444444444444444444444444444444444',
        Date.now() - 60_000,
      );
      expect(rows).toEqual([]);
      expect(spy).toHaveBeenCalledWith(expect.any(Function), {
        traffic: 'background',
        weight: 20,
        actualWeight: hlUserFillsWeight,
      });
    } finally {
      spy.mockRestore();
    }
  });
});
