import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const WINTERMUTE = '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00';
const DRACO = '0x8923cdff38a43d1fd59d323c35b900047e431bac';
const WHALE = '0x00000000000000000000000000000000000000aa';
const COMPOUNDER = '0x00000000000000000000000000000000000000bb';
const NOW = Date.now();

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  readLeadMetas: vi.fn(),
  readDisplayNames: vi.fn(),
  getPositions: vi.fn(),
  getAccountSummary: vi.fn(),
}));

vi.mock('../src/auth/middleware.js', () => ({ requireAuth: vi.fn() }));
vi.mock('../src/auth/admin.js', () => ({ requireAdmin: vi.fn() }));
vi.mock('../src/lib/db.js', () => ({
  prisma: {
    smartMoney: {
      findMany: mocks.findMany,
      findFirst: mocks.findFirst,
      findUnique: mocks.findUnique,
      upsert: vi.fn(),
    },
    traderSpecialty: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  },
}));
vi.mock('../src/leads/lead-meta.js', () => ({
  readLeadMetas: mocks.readLeadMetas,
  readDisplayNames: mocks.readDisplayNames,
  writeLeadMeta: vi.fn(),
  writeDisplayNames: vi.fn(),
}));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: vi.fn(async () => null),
    mget: vi.fn(async () => []),
    set: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 0),
    smembers: vi.fn(async () => []),
    sadd: vi.fn(async () => 0),
    srem: vi.fn(async () => 0),
  },
}));
vi.mock('../src/hyperliquid/account.js', () => ({
  getPositions: mocks.getPositions,
  getAccountSummary: mocks.getAccountSummary,
  getRecentFills: vi.fn(),
  getOpenOrders: vi.fn(),
  getFillsByTime: vi.fn(),
  getFillsByTimeWindow: vi.fn(),
  USER_FILLS_PAGE_SIZE: 2000,
}));

import { leadsRoutes } from '../src/api/leads.js';
import { clearLeaderboardCache } from '../src/leads/leaderboard-service.js';
import { clearSignalStreamCache } from '../src/leads/signal-stream.js';
import type { LeadMeta } from '../src/leads/steady-alpha.js';

function row(address: string, overrides: Record<string, unknown> = {}) {
  return {
    address,
    source: 'hl-stats',
    cohort: 'smart_money',
    htRank: null,
    walletAgeAt: null,
    perpEquity: 200_000,
    openValue: null,
    bias: null,
    pnlDay: 1_000,
    pnlWeek: 8_000,
    pnlMonth: 40_000,
    pnlAllTime: 300_000,
    pnlPercentAllTime: 80,
    volumeDay: 500_000,
    volumeWeek: 3_000_000,
    volumeMonth: 9_000_000,
    volumeAllTime: 90_000_000,
    sharpe30d: null,
    winRate30d: null,
    maxDrawdown30d: null,
    lastSyncedAt: new Date(NOW),
    ...overrides,
  };
}

function meta(overrides: Partial<LeadMeta> = {}): LeadMeta {
  return {
    version: 2,
    updatedAt: NOW,
    fullAt: NOW,
    totalEquity: 200_000,
    lastActiveAt: NOW - 3_600_000,
    tradesPerDay7d: 5,
    tradesPerDay30d: 5,
    openFrequency7d: 2,
    orders7d: 35,
    positionCount: 3,
    effectiveLeverage: 2,
    minPositionFraction: 0.05,
    topCoins: ['BTC'],
    roi30dPct: 25,
    sharpeRatio: 2.8,
    maxDrawdown30d: 0.07,
    winRate30d: 0.58,
    positions: [
      {
        coin: 'BTC',
        side: 'LONG',
        notionalUsd: 50_000,
        leverage: 3,
        entryPx: 100_000,
        markPx: 101_000,
      },
    ],
    signals: [
      {
        id: 'BTC:1',
        time: NOW - 600_000,
        coin: 'BTC',
        side: 'LONG',
        action: 'OPEN',
        notionalUsd: 50_000,
        price: 101_000,
        leverage: 3,
      },
    ],
    ...overrides,
  };
}

async function build() {
  const app = Fastify();
  await app.register(leadsRoutes);
  return app;
}

describe('v2.0 leaderboard API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearLeaderboardCache();
    clearSignalStreamCache();
    mocks.findFirst.mockResolvedValue({ lastSyncedAt: new Date(NOW) });
    mocks.readDisplayNames.mockResolvedValue(new Map([[DRACO, 'Draco']]));
  });

  it('puts an active compounder above a dormant whale and strips institutional MMs', async () => {
    mocks.findMany.mockResolvedValue([
      row(WHALE, { perpEquity: 50_000_000, pnlDay: 0, pnlWeek: 0, volumeDay: 0, volumeWeek: 0 }),
      row(WINTERMUTE, { perpEquity: 30_000_000 }),
      row(COMPOUNDER),
    ]);
    mocks.readLeadMetas.mockResolvedValue(
      new Map([
        [
          WHALE,
          meta({
            totalEquity: 50_000_000,
            lastActiveAt: NOW - 30 * 86_400_000,
            tradesPerDay7d: 0,
            positionCount: 1,
            sharpeRatio: 2.5,
          }),
        ],
        [WINTERMUTE, meta({ positionCount: 86, tradesPerDay7d: 400 })],
        [COMPOUNDER, meta()],
      ]),
    );
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/api/leads/leaderboard' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe('copyable_alpha');
    expect(body.orderBy).toBe('copyableAlpha');
    expect(body.excludedCount).toBe(2);
    const addresses = body.wallets.map((w: { address: string }) => w.address);
    expect(addresses).not.toContain(WINTERMUTE);
    expect(addresses).not.toContain(WHALE);
    expect(addresses[0]).toBe(COMPOUNDER);
    const top = body.wallets[0];
    expect(top).toMatchObject({
      copyable: true,
      excludeReasons: [],
      sharpeRatio: 2.8,
      tradesPerDay: 5,
      positionCount: 3,
      scoreBasis: 'full',
      activityState: 'ACTIVE',
      kol: null,
    });
    expect(top.copyableAlphaScore).toBeGreaterThan(0);
    expect(typeof top.lastActiveAt).toBe('string');
    expect(top.volumeMonth).toBe(9_000_000);
    await app.close();
  });

  it('auto-match returns Top-3 low-correlation copyable traders', async () => {
    mocks.findMany.mockResolvedValue([row(DRACO), row(COMPOUNDER)]);
    mocks.readLeadMetas.mockResolvedValue(
      new Map([
        [DRACO, meta({ topCoins: ['SOL', 'HYPE'] })],
        [COMPOUNDER, meta({ topCoins: ['BTC', 'ETH'] })],
      ]),
    );
    const app = await build();
    const res = await app.inject({
      method: 'POST',
      url: '/api/leads/auto-match',
      payload: { capitalUsd: 1_000, riskProfile: 'balanced' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.capitalUsd).toBe(1_000);
    expect(body.riskProfile).toBe('balanced');
    expect(body.matches.length).toBe(2);
    expect(body.matches[0].recommendedConfig.sizingMode).toBe('fixed_notional');
    await app.close();
  });

  it('serves the same board on the /api/leaderboard alias', async () => {
    mocks.findMany.mockResolvedValue([row(COMPOUNDER)]);
    mocks.readLeadMetas.mockResolvedValue(new Map([[COMPOUNDER, meta()]]));
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/api/leaderboard?limit=5' });
    expect(res.statusCode).toBe(200);
    expect(res.json().wallets).toHaveLength(1);
    await app.close();
  });

  it('kol_verified decorates wallets with the badge and keeps famous-but-flat KOLs searchable', async () => {
    mocks.findMany.mockResolvedValue([row(DRACO)]);
    mocks.readLeadMetas.mockResolvedValue(new Map([[DRACO, meta()]]));
    const app = await build();
    const res = await app.inject({
      method: 'GET',
      url: '/api/leads/leaderboard?mode=kol_verified',
    });
    const [wallet] = res.json().wallets;
    expect(wallet.kol).toMatchObject({
      kolName: 'Draco',
      archetype: 'STEADY_ALPHA',
      isInstitutionalMm: false,
    });
    expect(wallet.hlDisplayName).toBe('Draco');
    await app.close();
  });

  it('small_cap_fit keeps only books a $1K account can copy', async () => {
    mocks.findMany.mockResolvedValue([row(COMPOUNDER), row(WHALE)]);
    mocks.readLeadMetas.mockResolvedValue(
      new Map([
        [COMPOUNDER, meta({ minPositionFraction: 0.05 })], // $200 min capital
        [WHALE, meta({ minPositionFraction: 0.001 })], // $10,000 min capital
      ]),
    );
    const app = await build();
    const res = await app.inject({
      method: 'GET',
      url: '/api/leads/leaderboard?mode=small_cap_fit',
    });
    expect(res.json().wallets.map((w: { address: string }) => w.address)).toEqual([COMPOUNDER]);
    await app.close();
  });

  it('degrades to a provisional score when Redis has no enrichment and excludes from copyable_alpha', async () => {
    mocks.findMany.mockResolvedValue([row(COMPOUNDER)]);
    mocks.readLeadMetas.mockResolvedValue(new Map());
    const app = await build();
    const copyableRes = await app.inject({ method: 'GET', url: '/api/leads/leaderboard' });
    expect(copyableRes.json().wallets).toEqual([]);
    expect(copyableRes.json().excludedCount).toBe(1);

    const res = await app.inject({
      method: 'GET',
      url: '/api/leads/leaderboard?mode=steady_alpha',
    });
    const [wallet] = res.json().wallets;
    expect(wallet.scoreBasis).toBe('provisional');
    expect(wallet.copyable).toBe(false);
    expect(wallet.boutiqueEligible).toBe(false);
    expect(wallet.excludeReasons).toContain('UNENRICHED_META');
    expect(wallet.steadyAlphaScore).toBeGreaterThan(1);
    expect(wallet.sharpeRatio).toBeNull();
    await app.close();
  });

  it('honours explicit orderBy and pagination', async () => {
    mocks.findMany.mockResolvedValue([
      row(COMPOUNDER, { pnlWeek: 1 }),
      row(WHALE, { pnlWeek: 99_000 }),
    ]);
    mocks.readLeadMetas.mockResolvedValue(new Map());
    const app = await build();
    const res = await app.inject({
      method: 'GET',
      url: '/api/leads/leaderboard?curated=false&orderBy=pnlWeek&limit=1',
    });
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.wallets).toHaveLength(1);
    expect(body.wallets[0].address).toBe(WHALE);
    await app.close();
  });

  it('rejects an unknown mode', async () => {
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/api/leads/leaderboard?mode=nope' });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe('signal stream API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearLeaderboardCache();
    clearSignalStreamCache();
    mocks.readDisplayNames.mockResolvedValue(new Map());
  });

  it('returns time-ordered signals from the enrichment, tagged with score and KOL', async () => {
    mocks.findMany.mockResolvedValue([row(DRACO), row(COMPOUNDER)]);
    mocks.readLeadMetas.mockResolvedValue(
      new Map([
        [DRACO, meta()],
        [
          COMPOUNDER,
          meta({
            signals: [
              {
                id: 'ETH:9',
                time: NOW - 60_000,
                coin: 'ETH',
                side: 'SHORT',
                action: 'ADD',
                notionalUsd: 9_000,
                price: 3_000,
                leverage: null,
              },
            ],
          }),
        ],
      ]),
    );
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/api/leads/signal-stream' });
    expect(res.statusCode).toBe(200);
    const { signals, updatedAt } = res.json();
    expect(typeof updatedAt).toBe('string');
    const real = signals.filter((s: { action: string }) => s.action !== 'HOLD');
    expect(real[0]).toMatchObject({
      coin: 'ETH',
      side: 'SHORT',
      action: 'ADD',
      address: COMPOUNDER,
    });
    const draco = real.find((s: { address: string }) => s.address === DRACO);
    expect(draco.kol.kolName).toBe('Draco');
    expect(draco.steadyAlphaScore).toBeGreaterThan(0);
    for (let i = 1; i < signals.length; i += 1) {
      expect(signals[i - 1].ts).toBeGreaterThanOrEqual(signals[i].ts);
    }
    await app.close();
  });

  it('drops signals older than 48 hours', async () => {
    mocks.findMany.mockResolvedValue([row(COMPOUNDER)]);
    mocks.readLeadMetas.mockResolvedValue(
      new Map([
        [
          COMPOUNDER,
          meta({
            positions: [],
            signals: [
              {
                id: 'BTC:old',
                time: NOW - 5 * 86_400_000,
                coin: 'BTC',
                side: 'LONG',
                action: 'OPEN',
                notionalUsd: 1,
                price: 1,
                leverage: null,
              },
            ],
          }),
        ],
      ]),
    );
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/api/leads/signal-stream' });
    expect(res.json().signals).toEqual([]);
    await app.close();
  });

  it('caps signal-stream to max 1 per (address, coin) and max 2 per address', async () => {
    mocks.findMany.mockResolvedValue([row(DRACO)]);
    mocks.readLeadMetas.mockResolvedValue(
      new Map([
        [
          DRACO,
          meta({
            positions: [],
            signals: [
              {
                id: 'BTC:1',
                time: NOW - 10_000,
                coin: 'BTC',
                side: 'LONG',
                action: 'ADD',
                notionalUsd: 20_000,
                price: 100_000,
                leverage: 3,
              },
              {
                id: 'BTC:2',
                time: NOW - 20_000,
                coin: 'BTC',
                side: 'LONG',
                action: 'OPEN',
                notionalUsd: 10_000,
                price: 99_500,
                leverage: 3,
              },
              {
                id: 'ETH:1',
                time: NOW - 30_000,
                coin: 'ETH',
                side: 'SHORT',
                action: 'OPEN',
                notionalUsd: 15_000,
                price: 3_000,
                leverage: 3,
              },
              {
                id: 'SOL:1',
                time: NOW - 40_000,
                coin: 'SOL',
                side: 'LONG',
                action: 'OPEN',
                notionalUsd: 5_000,
                price: 200,
                leverage: 3,
              },
            ],
          }),
        ],
      ]),
    );
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/api/leads/signal-stream' });
    expect(res.statusCode).toBe(200);
    const { signals } = res.json();
    expect(signals).toHaveLength(2);
    expect(signals.map((s: { coin: string }) => s.coin)).toEqual(['BTC', 'ETH']);
    await app.close();
  });
});

describe('sim-preview API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUnique.mockResolvedValue({ id: 'lead1' });
    mocks.getAccountSummary.mockResolvedValue({ totalEquity: 1_000_000 });
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'BTC',
        side: 'long',
        size: '4',
        entryPx: '99000',
        positionValue: '400000',
        leverage: { type: 'cross', value: 3 },
      },
      {
        coin: 'DOGE',
        side: 'short',
        size: '10000',
        entryPx: '0.2',
        positionValue: '2000',
        leverage: { type: 'cross', value: 5 },
      },
    ]);
  });

  async function post(address: string, body: unknown) {
    const app = await build();
    const res = await app.inject({
      method: 'POST',
      url: `/api/leads/${address}/sim-preview`,
      payload: body as object,
    });
    await app.close();
    return res;
  }

  it('sizes the lead book with the $10 minimum and fee model', async () => {
    const res = await post(DRACO, { capitalUsd: 1_000, ratioPct: 100, maxLeverage: 2 });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      mode: 'SIM',
      address: DRACO,
      ratioSource: 'requested',
      passCount: 1,
      skipCount: 1,
      fullyCopyable: false,
      minNotionalUsd: 10,
      feeModelBps: 5.5,
    });
    expect(body.kol.kolName).toBe('Draco');
    const btc = body.positions.find((p: { coin: string }) => p.coin === 'BTC');
    expect(btc).toMatchObject({ status: 'FILLED', leverage: 2, markPx: 100_000 });
    expect(btc.targetNotionalUsd).toBeCloseTo(400);
    expect(body.estFeeUsd).toBeCloseTo(0.22);
    expect(mocks.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { address: DRACO } }),
    );
  });

  it('picks the smallest viable ratio when none is supplied', async () => {
    const res = await post(DRACO, { capitalUsd: 50_000 });
    const body = res.json();
    expect(body.ratioSource).toBe('recommended');
    expect(body.ratioPct).toBe(10);
    expect(body.skipCount).toBe(0);
    expect(body.fullyCopyable).toBe(true);
  });

  it('404s on an untracked wallet without touching Hyperliquid', async () => {
    mocks.findUnique.mockResolvedValue(null);
    const res = await post(WHALE, { capitalUsd: 1_000 });
    expect(res.statusCode).toBe(404);
    expect(mocks.getPositions).not.toHaveBeenCalled();
  });

  it('validates the body', async () => {
    expect((await post(DRACO, { capitalUsd: 1 })).statusCode).toBe(400);
    expect((await post(DRACO, { capitalUsd: 1_000, ratioPct: 500 })).statusCode).toBe(400);
    expect((await post('0xnope', { capitalUsd: 1_000 })).statusCode).toBe(400);
  });

  it('reports upstream failures as 502', async () => {
    mocks.getPositions.mockRejectedValue(new Error('HL down'));
    const res = await post(DRACO, { capitalUsd: 1_000 });
    expect(res.statusCode).toBe(502);
  });
});
