import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  count: vi.fn(),
  findMany: vi.fn(),
  findFirst: vi.fn(),
  upsertLead: vi.fn(),
  requireAuth: vi.fn(async (req: { user?: unknown }) => {
    req.user = {
      sub: '0x0000000000000000000000000000000000000009',
      authMethod: 'embedded-identity',
    };
  }),
}));

vi.mock('../src/auth/middleware.js', () => ({ requireAuth: mocks.requireAuth }));

vi.mock('../src/lib/db.js', () => ({
  prisma: {
    smartMoney: { upsert: mocks.upsertLead },
    traderSpecialty: {
      count: mocks.count,
      findMany: mocks.findMany,
      findFirst: mocks.findFirst,
    },
  },
}));

import { leadsRoutes } from '../src/api/leads.js';
import { MARKET_CATALOG_VERSION } from '../src/markets/catalog.js';
import { TRUSTED_METRIC_VERSION } from '../src/specialists/metrics.js';

describe('specialist trader API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.count.mockResolvedValue(1);
    mocks.findMany.mockResolvedValue([
      {
        themeKey: 'memory_storage',
        catalogVersion: MARKET_CATALOG_VERSION,
        status: 'qualified',
        score: 84,
        confidence: 91,
        realizedPnl90d: 12_500,
        profitFactor: 2.1,
        winRate90d: 0.61,
        payoffRatio90d: 1.7,
        maxDrawdownUsd90d: 2_300,
        activeDays90d: 36,
        closedTrades90d: 74,
        avgHoldingMinutes: 180,
        avgLeverage: 3,
        longBias90d: 0.58,
        themeVolumeUsd90d: 1_200_000,
        themeVolumeShare90d: 0.72,
        weeklyConsistency90d: 0.75,
        sampledFills: 240,
        partialSample: false,
        currentThemePositions: [{ symbol: 'MU', side: 'long' }],
        lastSyncedAt: new Date('2026-08-12T00:00:00.000Z'),
        smartMoney: {
          address: '0x0000000000000000000000000000000000000001',
          perpEquity: 100_000,
          pnlMonth: 5_000,
          volumeMonth: 2_000_000,
        },
      },
    ]);
    mocks.upsertLead.mockResolvedValue({
      address: '0x0000000000000000000000000000000000000002',
    });
  });

  it('returns fresh qualified theme metrics independently from global PnL ranking', async () => {
    const app = Fastify();
    await app.register(leadsRoutes);
    const response = await app.inject({
      method: 'GET',
      url: '/api/leads/specialists?theme=memory_storage',
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      catalogVersion: MARKET_CATALOG_VERSION,
      theme: { key: 'memory_storage' },
      total: 1,
      specialists: [
        {
          address: '0x0000000000000000000000000000000000000001',
          specialty: {
            score: 84,
            confidence: 91,
            realizedPnl90d: 12_500,
            profitFactor: 2.1,
            closedTrades90d: 74,
          },
        },
      ],
    });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ score: 'desc' }, { netRealizedPnl90d: 'desc' }],
      }),
    );
  });

  it('rejects unknown themes instead of silently widening the scope', async () => {
    const app = Fastify();
    await app.register(leadsRoutes);
    const response = await app.inject({
      method: 'GET',
      url: '/api/leads/specialists?theme=not-a-theme',
    });
    await app.close();

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'ThemeNotFound', theme: 'not-a-theme' });
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('does not expose database details while specialist data is unavailable', async () => {
    mocks.count.mockRejectedValueOnce(
      Object.assign(new Error('table does not exist'), { code: 'P2021' }),
    );
    const app = Fastify({ logger: false });
    await app.register(leadsRoutes);
    const response = await app.inject({
      method: 'GET',
      url: '/api/leads/specialists?theme=memory_storage',
    });
    await app.close();

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'SpecialistDataUnavailable' });
    expect(response.body).not.toContain('table does not exist');
  });

  it('lets an authenticated user queue a wallet without pre-labeling it as expert', async () => {
    const app = Fastify();
    await app.register(leadsRoutes);
    const response = await app.inject({
      method: 'POST',
      url: '/api/leads/watch',
      payload: { address: '0x0000000000000000000000000000000000000002' },
    });
    await app.close();

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ status: 'queued' });
    expect(mocks.upsertLead).toHaveBeenCalledWith({
      where: { address: '0x0000000000000000000000000000000000000002' },
      create: {
        address: '0x0000000000000000000000000000000000000002',
        source: 'manual-watch',
        isActive: true,
      },
      update: { isActive: true, specialtiesSyncedAt: null },
    });
  });

  it('returns only persisted specialty evidence from the detail endpoint', async () => {
    mocks.findFirst.mockResolvedValue({
      themeKey: 'memory_storage',
      catalogVersion: MARKET_CATALOG_VERSION,
      status: 'qualified',
      metricVersion: TRUSTED_METRIC_VERSION,
      scoreStatus: 'eligible',
      score: 80,
      confidence: 80,
      realizedPnl90d: 125,
      netRealizedPnl90d: 120,
      fees90d: 5,
      profitFactor: 2,
      winRate90d: 0.6,
      payoffRatio90d: 1.5,
      maxDrawdownUsd90d: 25,
      activeDays90d: 20,
      closedTrades90d: 30,
      roundTripTrades90d: 30,
      avgHoldingMinutes: 30,
      avgLeverage: 2,
      longBias90d: 0.2,
      themeVolumeUsd90d: 1_000,
      themeVolumeShare90d: 0.8,
      weeklyConsistency90d: 0.7,
      sampledFills: 60,
      partialSample: false,
      currentThemePositions: [],
      lastSyncedAt: new Date('2026-08-12T00:00:00.000Z'),
      smartMoney: { address: '0x0000000000000000000000000000000000000001' },
      performanceSeries: [
        { at: '2026-08-01T00:00:00.000Z', cumulativeNetPnlUsd: 120, drawdownUsd: 0 },
      ],
      assetContributions: [{ symbol: 'MU', netPnlUsd: 120, roundTrips: 2 }],
      recentRoundTrips: [{ symbol: 'MU', netPnlUsd: 50 }],
      agentDiligence: { critic: { evidenceKeys: ['scoreStatus'] } },
    });
    const app = Fastify();
    await app.register(leadsRoutes);
    const response = await app.inject({
      method: 'GET',
      url: '/api/leads/0x0000000000000000000000000000000000000001/specialties/memory_storage',
    });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      address: '0x0000000000000000000000000000000000000001',
      performanceSeries: [{ cumulativeNetPnlUsd: 120 }],
      agentDiligence: { critic: { evidenceKeys: ['scoreStatus'] } },
    });
  });
});
