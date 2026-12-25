import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ADDR = '0x1111111111111111111111111111111111111111';
const TRADER_ADDR = '0x2222222222222222222222222222222222222222';

const mocks = vi.hoisted(() => ({
  favorites: new Set<string>(),
  getPositions: vi.fn(async () => []),
  getAccountSummary: vi.fn(async () => ({ totalEquity: '100000' })),
  smartMoneyFindMany: vi.fn(async () => []),
}));

vi.mock('../src/auth/middleware.js', () => ({
  requireAuth: vi.fn(async (req: { user?: unknown }) => {
    req.user = { sub: USER_ADDR, chainId: 42161 };
  }),
}));
vi.mock('../src/auth/admin.js', () => ({ requireAdmin: vi.fn() }));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: vi.fn(async () => null),
    mget: vi.fn(async () => []),
    set: vi.fn(async () => 'OK'),
    sadd: vi.fn(async (_k: string, v: string) => {
      mocks.favorites.add(v);
      return 1;
    }),
    srem: vi.fn(async (_k: string, v: string) => {
      mocks.favorites.delete(v);
      return 1;
    }),
    smembers: vi.fn(async () => [...mocks.favorites]),
  },
}));
vi.mock('../src/hyperliquid/account.js', () => ({
  getPositions: mocks.getPositions,
  getAccountSummary: mocks.getAccountSummary,
  getFillsByTime: vi.fn(async () => []),
  getRecentFills: vi.fn(async () => []),
  getOpenOrders: vi.fn(async () => []),
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: {
    smartMoney: {
      findMany: mocks.smartMoneyFindMany,
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
    },
    traderSpecialty: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  },
}));

import { leadsRoutes } from '../src/api/leads.js';
import { evaluateBoutiqueSteady } from '../src/leads/copyable-alpha.js';
import { clearKolPositionsCache } from '../src/leads/kol-positions.js';
import { KOL_REGISTRY } from '../src/leads/kol-registry.js';

describe('HyperCoco v3.3 boutique steady filter, KOL positions & favorites', () => {
  beforeEach(() => {
    mocks.favorites.clear();
    clearKolPositionsCache();
  });

  it('validates every KOL entry has a canonical 42-char lowercase EVM address and riskTier', () => {
    const seen = new Set<string>();
    for (const entry of KOL_REGISTRY) {
      expect(entry.address).toMatch(/^0x[a-f0-9]{40}$/);
      expect(seen.has(entry.address)).toBe(false);
      seen.add(entry.address);
      expect(['low', 'medium', 'high']).toContain(entry.riskTier);
      expect(entry.style.length).toBeGreaterThan(2);
    }
  });

  it('excludes high-leverage gamblers and awards S / A+ grades to steady compounders', () => {
    const steady = evaluateBoutiqueSteady({
      copyable: true,
      copyableAlphaScore: 82,
      totalEquity: 250_000,
      effectiveLeverage: 3.2,
      maxDrawdown30d: 0.09,
      roi30dPct: 24,
      pnlDay: 1200,
      pnlWeek: 8400,
      pnlMonth: 35_000,
      pnlAllTime: 120_000,
      sharpeRatio: 5.4,
      winRate30d: 0.65,
      followerSimRoi30dPct: 18,
      profitFactor30d: 1.9,
      singleTradeOutlier: 0.25,
      followerSimTrades30d: 14,
      tradesPerDay: 2.4,
      hasMeta: true,
      kolRiskTier: 'low',
      isRwaSpecialist: true,
    });
    expect(steady.boutiqueEligible).toBe(true);
    expect(steady.steadyGrade).toBe('S');
    expect(steady.steadyHighlights).toEqual(
      expect.arrayContaining([
        'LOW_DD',
        'MULTI_TF_PROFIT',
        'LOW_LEVERAGE',
        'VERIFIED_KOL',
        'STOCKS_SPECIALIST',
        'HIGH_SHARPE',
      ]),
    );

    const gambler = evaluateBoutiqueSteady({
      copyable: true,
      copyableAlphaScore: 76,
      totalEquity: 120_000,
      effectiveLeverage: 22,
      maxDrawdown30d: 0.42,
      roi30dPct: 60,
      pnlDay: 5000,
      pnlWeek: 12_000,
      pnlMonth: 45_000,
      sharpeRatio: 0.9,
      singleTradeOutlier: 0.85,
      followerSimTrades30d: 4,
      tradesPerDay: 1.5,
      kolRiskTier: 'high',
    });
    expect(gambler.boutiqueEligible).toBe(false);
    expect(gambler.steadyGrade).toBe('B');
  });

  it('serves GET /api/leads/kol-positions sorted with active positions first and supports favorites CRUD', async () => {
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr === KOL_REGISTRY[0]!.address) {
        return [
          {
            coin: 'xyz:NVDA',
            side: 'long',
            size: '10',
            entryPx: '125',
            positionValue: '1300',
            unrealizedPnl: '50',
            returnOnEquity: '0.2',
            leverage: { type: 'cross', value: 5 },
            funding: { allTime: '1', sinceOpen: '0.5' },
          },
        ];
      }
      return [];
    });

    const app = Fastify();
    await app.register(leadsRoutes);

    const kolRes = await app.inject({ method: 'GET', url: '/api/leads/kol-positions' });
    expect(kolRes.statusCode).toBe(200);
    const kolJson = kolRes.json();
    expect(kolJson.activeKols).toBe(1);
    expect(kolJson.kols[0].address).toBe(KOL_REGISTRY[0]!.address);
    expect(kolJson.kols[0].positions[0]).toMatchObject({
      coin: 'xyz:NVDA',
      side: 'long',
      positionValueUsd: 1300,
      unrealizedPnlUsd: 50,
    });

    const addRes = await app.inject({
      method: 'POST',
      url: `/api/leads/favorites/${TRADER_ADDR}`,
    });
    expect(addRes.statusCode).toBe(200);
    expect(addRes.json().addresses).toEqual([TRADER_ADDR]);

    const listRes = await app.inject({ method: 'GET', url: '/api/leads/favorites' });
    expect(listRes.json().addresses).toEqual([TRADER_ADDR]);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/leads/favorites/${TRADER_ADDR}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().addresses).toEqual([]);
  });
});
