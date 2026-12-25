import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const address = '0x0000000000000000000000000000000000000001';
const leadAddress = '0x0000000000000000000000000000000000000002';

const mocks = vi.hoisted(() => ({
  env: {
    COPY_ENGINE_MODE: 'live' as 'live' | 'shadow',
    EXECUTOR_MODE: 'live' as 'live' | 'simulated',
    ENABLE_SCHEDULER: true,
    LOG_LEVEL: 'silent',
    COPY_ENGINE_INTERVAL_SECONDS: 120,
  },
  requireAuth: vi.fn(async (req: { user?: unknown }) => {
    req.user = { sub: address, authMethod: 'embedded-identity' };
  }),
  findUser: vi.fn(),
  findLead: vi.fn(),
  findSpecialty: vi.fn(),
  findCopyTrades: vi.fn(),
  upsertFollow: vi.fn(),
  findFollow: vi.fn(),
  updateFollow: vi.fn(),
  updateManyFollow: vi.fn(),
  findFollows: vi.fn(),
  getLiveReadiness: vi.fn(),
  readinessBlockers: vi.fn(),
  logEventOnce: vi.fn(),
  getCoinMeta: vi.fn(),
  getAccountSummary: vi.fn(),
  getPositions: vi.fn(),
}));

vi.mock('../src/auth/middleware.js', () => ({ requireAuth: mocks.requireAuth }));
vi.mock('../src/lib/db.js', () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
    smartMoney: { findUnique: mocks.findLead },
    traderSpecialty: { findUnique: mocks.findSpecialty },
    copyTrade: { findMany: mocks.findCopyTrades },
    follow: {
      upsert: mocks.upsertFollow,
      findUnique: mocks.findFollow,
      findMany: mocks.findFollows,
      update: mocks.updateFollow,
      updateMany: mocks.updateManyFollow,
    },
  },
}));
vi.mock('../src/lib/env.js', () => ({ env: mocks.env }));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: vi.fn(async () => null),
    mget: vi.fn(async () => []),
    set: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 0),
    eval: vi.fn(async () => 1),
    smembers: vi.fn(async () => []),
    sadd: vi.fn(async () => 0),
    srem: vi.fn(async () => 0),
  },
}));
vi.mock('../src/lib/events.js', () => ({ logEventOnce: mocks.logEventOnce }));
vi.mock('../src/live-agent/readiness.js', () => ({
  getLiveReadiness: mocks.getLiveReadiness,
  readinessBlockers: mocks.readinessBlockers,
}));
vi.mock('../src/hyperliquid/trading-client.js', () => ({
  HlTradingClient: class {
    getCoinMeta = mocks.getCoinMeta;
  },
}));
vi.mock('../src/hyperliquid/account.js', () => ({
  getAccountSummary: mocks.getAccountSummary,
  getPositions: mocks.getPositions,
}));

import { followsRoutes } from '../src/api/follows.js';
import { MARKET_CATALOG_VERSION, getThemeSymbols } from '../src/markets/catalog.js';
import { TRUSTED_METRIC_VERSION } from '../src/specialists/metrics.js';

async function buildApp() {
  const app = Fastify();
  await app.register(followsRoutes);
  await app.ready();
  return app;
}

function authorizationPayload() {
  return {
    leadAddress,
    notionalRatio: 0.5,
    maxLeverage: 5,
    stopLossPct: 0.05,
    confirmLiveExecution: true,
    authorizationVersion: 1,
  };
}

describe('real copy authorization API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.env.COPY_ENGINE_MODE = 'live';
    mocks.env.EXECUTOR_MODE = 'live';
    mocks.env.ENABLE_SCHEDULER = true;
    mocks.findUser.mockResolvedValue({ id: 'user-1' });
    mocks.findLead.mockResolvedValue({ id: 'lead-1' });
    mocks.findSpecialty.mockResolvedValue({
      metricVersion: TRUSTED_METRIC_VERSION,
      scoreStatus: 'eligible',
      status: 'qualified',
      lastSyncedAt: new Date(),
    });
    mocks.findCopyTrades.mockResolvedValue([]);
    mocks.getCoinMeta.mockResolvedValue({ maxLeverage: 20 });
    mocks.getAccountSummary.mockImplementation(async (requestedAddress: string) =>
      requestedAddress.toLowerCase() === leadAddress
        ? { totalEquity: 10_000, perpCollateralAvailable: 10_000 }
        : { totalEquity: 1_000, perpCollateralAvailable: 1_000 },
    );
    mocks.getPositions.mockResolvedValue([]);
    mocks.getLiveReadiness.mockResolvedValue({ canConfirm: true });
    mocks.readinessBlockers.mockReturnValue([]);
    mocks.upsertFollow.mockResolvedValue({ id: 'follow-1', enabled: true });
    mocks.findFollow.mockResolvedValue({ id: 'follow-1', userId: 'user-1' });
    mocks.updateFollow.mockResolvedValue({ id: 'follow-1', enabled: false });
    mocks.updateManyFollow.mockResolvedValue({ count: 1 });
    mocks.findFollows.mockResolvedValue([]);
  });

  it('requires an explicit versioned real-money authorization', async () => {
    const app = await buildApp();
    const payload = authorizationPayload();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: { ...payload, confirmLiveExecution: false },
    });
    await app.close();

    expect(response.statusCode).toBe(400);
    expect(mocks.upsertFollow).not.toHaveBeenCalled();
  });

  it('does not persist an authorization while the operator switch is off', async () => {
    mocks.env.COPY_ENGINE_MODE = 'shadow';
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: authorizationPayload(),
    });
    await app.close();

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: 'LiveCopyUnavailable' });
    expect(mocks.upsertFollow).not.toHaveBeenCalled();
  });

  it('does not persist an authorization when live execution is not ready', async () => {
    mocks.getLiveReadiness.mockResolvedValue({ canConfirm: false });
    mocks.readinessBlockers.mockReturnValue(['ACCOUNT_NOT_FUNDED']);
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: authorizationPayload(),
    });
    await app.close();

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: 'LiveCopyNotReady',
      blockers: ['ACCOUNT_NOT_FUNDED'],
    });
    expect(mocks.upsertFollow).not.toHaveBeenCalled();
  });

  it('persists live authorization only after consent and readiness pass', async () => {
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: authorizationPayload(),
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ executionMode: 'live' });
    expect(mocks.upsertFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          liveAuthorizedAt: expect.any(Date),
          liveAuthorizationVersion: 1,
        }),
        update: expect.objectContaining({
          liveAuthorizedAt: expect.any(Date),
          liveAuthorizationVersion: 1,
        }),
      }),
    );
  });

  it('persists an exact frozen theme for V2 and rejects stale symbol lists', async () => {
    const app = await buildApp();
    const scope = {
      type: 'theme',
      key: 'memory_storage',
      symbols: getThemeSymbols('memory_storage'),
      catalogVersion: MARKET_CATALOG_VERSION,
    };
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: { ...authorizationPayload(), authorizationVersion: 2, scope },
    });
    expect(response.statusCode).toBe(200);
    expect(mocks.upsertFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          liveAuthorizationVersion: 2,
          scopeType: 'theme',
          scopeKey: 'memory_storage',
          scopeSymbols: scope.symbols,
          scopeCatalogVersion: MARKET_CATALOG_VERSION,
        }),
      }),
    );

    mocks.upsertFollow.mockClear();
    const stale = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: {
        ...authorizationPayload(),
        authorizationVersion: 2,
        scope: { ...scope, symbols: ['MU'] },
      },
    });
    await app.close();
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'FollowScopeChanged' });
    expect(mocks.upsertFollow).not.toHaveBeenCalled();
  });

  it('fails closed when V2 specialty metrics are legacy', async () => {
    mocks.findSpecialty.mockResolvedValue({
      metricVersion: 'legacy',
      scoreStatus: 'legacy',
      status: 'qualified',
      lastSyncedAt: new Date(),
    });
    const scope = {
      type: 'theme',
      key: 'memory_storage',
      symbols: getThemeSymbols('memory_storage'),
      catalogVersion: MARKET_CATALOG_VERSION,
    };
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: { ...authorizationPayload(), authorizationVersion: 2, scope },
    });
    await app.close();

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'LEAD_SPECIALTY_NOT_ELIGIBLE' });
    expect(mocks.upsertFollow).not.toHaveBeenCalled();
  });

  it('returns deterministic preflight sizing and API compatibility aliases', async () => {
    mocks.findLead.mockResolvedValue({ id: 'lead-1', address: leadAddress });
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'MU',
        side: 'long',
        size: '10',
        positionValue: '1000',
        leverage: { value: 2 },
      },
    ]);
    const scope = {
      type: 'theme',
      key: 'memory_storage',
      symbols: getThemeSymbols('memory_storage'),
      catalogVersion: MARKET_CATALOG_VERSION,
    };
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows/preflight',
      payload: {
        ...authorizationPayload(),
        authorizationVersion: 2,
        scope,
        notionalRatio: 0.3,
      },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      ready: true,
      leadThemeExposurePct: 0.1,
      estimatedNotionalUsd: 30,
      estimatedMarginUsd: 15,
      maxLeverage: 20,
      executionPollSeconds: 120,
      futureChangesOnly: true,
    });
  });

  it('uses median single-position notional for full-account multi-position preflight estimates', async () => {
    mocks.findLead.mockResolvedValue({ id: 'lead-1', address: leadAddress });
    mocks.getAccountSummary.mockImplementation(async (requestedAddress: string) =>
      requestedAddress.toLowerCase() === leadAddress
        ? { totalEquity: 100_000, perpCollateralAvailable: 100_000 }
        : { totalEquity: 300, perpCollateralAvailable: 300 },
    );
    // 5 small positions ($500, $1000, $1500, $2000, $10000 -> total $15k, median $1500 = 1.5%)
    // For follower $300 @ 50%: median single order = $300 * 0.5 * 0.015 = $2.25 (< $10 HL min!)
    // Summing all 5 would falsely claim $22.50 (shouldCopy: true)!
    mocks.getPositions.mockResolvedValue([
      { coin: 'BTC', side: 'long', size: '1', positionValue: '10000', leverage: { value: 3 } },
      { coin: 'ETH', side: 'long', size: '1', positionValue: '2000', leverage: { value: 3 } },
      { coin: 'SOL', side: 'long', size: '1', positionValue: '1500', leverage: { value: 3 } },
      { coin: 'LINK', side: 'long', size: '1', positionValue: '1000', leverage: { value: 3 } },
      { coin: 'AVAX', side: 'long', size: '1', positionValue: '500', leverage: { value: 3 } },
    ]);
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows/preflight',
      payload: {
        leadAddress,
        notionalRatio: 0.5,
        maxLeverage: 5,
        stopLossPct: 0.05,
        authorizationVersion: 1,
      },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    // Median single position ($1500 / $100k = 1.5%) → $2.25 raw, lifted to $11.50 via
    // allowMinFloorLift: true parity with live execution (NOT $22.50 from summing all 5!).
    expect(response.json()).toMatchObject({
      leadThemeExposurePct: 0.15,
      estimate: {
        shouldCopy: true,
        notionalUsd: 11.5,
        liftedToMin: true,
        reason: expect.stringContaining('HL min floor'),
      },
    });
  });

  it('does not resume a stopped authorization', async () => {
    mocks.findFollow.mockResolvedValue({
      id: 'follow-1',
      userId: 'user-1',
      state: 'stopped',
      smartMoney: { id: 'lead-1' },
    });
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows/follow-1/resume',
    });
    await app.close();

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'FollowNotPaused' });
    expect(mocks.updateFollow).not.toHaveBeenCalled();
  });

  it('returns the same persisted close request without creating a second one', async () => {
    mocks.findFollow.mockResolvedValue({
      id: 'follow-1',
      userId: 'user-1',
      state: 'close_requested',
      closeRequestId: 'close-request-1',
    });
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows/follow-1/stop',
      payload: { closeManagedPositions: true },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      closeStatus: 'requested',
      closeRequestId: 'close-request-1',
    });
    expect(mocks.updateFollow).not.toHaveBeenCalled();
  });

  it('does not let an ordinary stop cancel a pending managed close', async () => {
    mocks.findFollow.mockResolvedValue({
      id: 'follow-1',
      userId: 'user-1',
      state: 'close_requested',
      closeRequestId: 'close-request-1',
    });
    const app = await buildApp();
    const response = await app.inject({ method: 'POST', url: '/api/follows/follow-1/stop' });
    await app.close();

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: 'FollowClosePending',
      closeRequestId: 'close-request-1',
    });
    expect(mocks.updateManyFollow).not.toHaveBeenCalled();
  });

  it('returns the persisted blocked close status instead of pretending it is newly requested', async () => {
    mocks.findFollow.mockResolvedValue({
      id: 'follow-1',
      userId: 'user-1',
      state: 'close_requested',
      closeRequestId: 'close-request-1',
      closeManagedStatus: 'blocked',
      closeManagedAttemptCount: 1,
      closeManagedBlockerCode: 'MANAGED_CLOSE_REQUIRES_REVIEW',
      closeManagedErrorMessage: 'position remains live',
    });
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows/follow-1/stop',
      payload: { closeManagedPositions: true },
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      closeStatus: 'blocked',
      closeRequestId: 'close-request-1',
      closeProgress: {
        status: 'blocked',
        blockerCode: 'MANAGED_CLOSE_REQUIRES_REVIEW',
      },
    });
  });

  it('uses a conditional write so a concurrent close request cannot be overwritten', async () => {
    mocks.updateManyFollow.mockResolvedValue({ count: 0 });
    mocks.findFollow
      .mockResolvedValueOnce({
        id: 'follow-1',
        userId: 'user-1',
        state: 'active',
        closeRequestId: null,
      })
      .mockResolvedValueOnce({
        id: 'follow-1',
        userId: 'user-1',
        state: 'close_requested',
        closeRequestId: 'racing-close',
      });
    const app = await buildApp();
    const response = await app.inject({ method: 'POST', url: '/api/follows/follow-1/stop' });
    await app.close();

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: 'FollowClosePending',
      closeRequestId: 'racing-close',
    });
    expect(mocks.updateManyFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ state: { not: 'close_requested' } }),
      }),
    );
  });

  it('aggregates the complete execution ledger and leaves unreconciled exposure unknown', async () => {
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'kms-1',
    });
    mocks.findFollows.mockResolvedValue([
      {
        id: 'follow-1',
        enabled: true,
        state: 'active',
        copyTrades: [],
        smartMoney: { address: leadAddress, cohort: null, perpEquity: null, pnlAllTime: null },
      },
    ]);
    mocks.findCopyTrades.mockResolvedValue([
      {
        followId: 'follow-1',
        orderActionStatus: 'ok',
        filledNotionalUsd: '100',
        feeUsd: '0.10',
        slippageUsd: '0.20',
        realizedPnlUsd: '5',
        netPnlUsd: '4.90',
      },
      {
        followId: 'follow-1',
        orderActionStatus: 'ok',
        filledNotionalUsd: '50',
        feeUsd: '0.05',
        slippageUsd: '-0.05',
        realizedPnlUsd: '0',
        netPnlUsd: '-0.05',
      },
    ]);
    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/api/follows' });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json().follows[0]).toMatchObject({
      exposureUsd: 0,
      unrealizedPnlUsd: 0,
      feesUsd: 0.15,
      totalFeesUsd: 0.15,
      realizedPnlUsd: 5,
      netPnlUsd: 4.85,
      slippageBps: 10,
      executionSuccessRate: 1,
      executionPollSeconds: 120,
    });
  });

  it('computes live Core + HIP-3 xyz exposure, unrealized PnL, realized PnL, skipBreakdown & riskStatus', async () => {
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'kms-1',
    });
    mocks.findFollows.mockResolvedValue([
      {
        id: 'follow-live',
        enabled: true,
        state: 'active',
        stopLossPct: '0.05',
        maxLeverage: 5,
        copyTrades: [],
        smartMoney: { address: leadAddress, cohort: null, perpEquity: null, pnlAllTime: null },
      },
    ]);
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'xyz:NVDA',
        side: 'long',
        size: '2',
        entryPx: '125',
        positionValue: '260',
        unrealizedPnl: '10',
        returnOnEquity: '0.2',
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '0.5', sinceOpen: '0.4' },
      },
      {
        coin: 'BTC',
        side: 'short',
        size: '-0.01',
        entryPx: '50000',
        positionValue: '490',
        unrealizedPnl: '10',
        returnOnEquity: '0.1',
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '-0.2', sinceOpen: '-0.2' },
      },
    ]);
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'ct-1',
        followId: 'follow-live',
        coin: 'xyz:NVDA',
        side: 'long',
        triggerType: 'open',
        orderActionStatus: 'ok',
        filledSizeCoin: '2',
        filledNotionalUsd: '250',
        feeUsd: '0.10',
        slippageUsd: '0',
        realizedPnlUsd: '0',
        netPnlUsd: '-0.10',
        reasonCode: null,
        triggeredAt: new Date('2026-12-08T10:00:00Z'),
      },
      {
        id: 'ct-2',
        followId: 'follow-live',
        coin: 'BTC',
        side: 'short',
        triggerType: 'open',
        orderActionStatus: 'ok',
        filledSizeCoin: '0.01',
        filledNotionalUsd: '500',
        feeUsd: '0.20',
        slippageUsd: '0',
        realizedPnlUsd: '0',
        netPnlUsd: '-0.20',
        reasonCode: null,
        triggeredAt: new Date('2026-12-08T10:05:00Z'),
      },
      // Simulate an EXTERNAL_FLAT_RECONCILED close that has null fee/realizedPnl (must NOT wipe out PnL!)
      {
        id: 'ct-3',
        followId: 'follow-live',
        coin: 'ETH',
        side: 'long',
        triggerType: 'open',
        orderActionStatus: 'ok',
        filledSizeCoin: '0.1',
        filledNotionalUsd: '300',
        feeUsd: '0.12',
        slippageUsd: '0',
        realizedPnlUsd: '0',
        netPnlUsd: '-0.12',
        reasonCode: null,
        triggeredAt: new Date('2026-12-08T09:00:00Z'),
      },
      {
        id: 'ct-4',
        followId: 'follow-live',
        coin: 'ETH',
        side: 'long',
        triggerType: 'close',
        orderActionStatus: 'ok',
        filledSizeCoin: '0.1',
        filledNotionalUsd: null,
        feeUsd: null,
        slippageUsd: null,
        realizedPnlUsd: '15.00',
        netPnlUsd: null,
        reasonCode: 'EXTERNAL_FLAT_RECONCILED',
        triggeredAt: new Date('2026-12-08T09:30:00Z'),
      },
      {
        id: 'ct-5',
        followId: 'follow-live',
        coin: 'SOL',
        side: 'long',
        triggerType: 'open',
        orderActionStatus: 'skipped',
        filledSizeCoin: null,
        filledNotionalUsd: null,
        feeUsd: null,
        slippageUsd: null,
        realizedPnlUsd: null,
        netPnlUsd: null,
        reasonCode: 'MAX_OPEN_POSITIONS_REACHED',
        triggeredAt: new Date('2026-12-08T10:10:00Z'),
      },
    ]);

    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/api/follows' });
    await app.close();

    expect(response.statusCode).toBe(200);
    const f = response.json().follows[0];
    expect(f.exposureUsd).toBe(750);
    expect(f.unrealizedPnlUsd).toBe(20);
    expect(f.realizedPnlUsd).toBe(15);
    expect(f.totalFeesUsd).toBe(0.42);
    // xyz:NVDA sinceOpen +0.4 (-0.4 funding paid) + BTC sinceOpen -0.2 (+0.2 funding received) = -0.2
    expect(f.fundingUsd).toBe(-0.2);
    expect(f.netPnlUsd).toBe(34.38);
    expect(f.openPositionsCount).toBe(2);
    expect(f.openPositions).toHaveLength(2);
    expect(f.skipBreakdown).toEqual([
      {
        code: 'MAX_OPEN_POSITIONS_REACHED',
        count: 1,
        lastAt: '2026-12-08T10:10:00.000Z',
      },
    ]);
    expect(f.riskStatus).toMatchObject({
      health: 'healthy',
      slLimitPct: 5,
      openPositions: 2,
      maxOpenPositions: 5,
    });
  });

  it('sets nextCheckAt strictly ahead of lastTickAt and caps multi-follow same-coin exposure at 100% of live position', async () => {
    const { recordRuntimeHealth } = await import('../src/lib/runtime-health.js');
    recordRuntimeHealth('copy-engine', 'healthy');
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'kms-1',
    });
    mocks.findFollows.mockResolvedValue([
      {
        id: 'follow-a',
        enabled: true,
        state: 'active',
        stopLossPct: '0.05',
        maxLeverage: 5,
        copyTrades: [],
        smartMoney: { address: leadAddress, cohort: null, perpEquity: null, pnlAllTime: null },
      },
      {
        id: 'follow-b',
        enabled: true,
        state: 'active',
        stopLossPct: '0.05',
        maxLeverage: 5,
        copyTrades: [],
        smartMoney: {
          address: '0x0000000000000000000000000000000000000003',
          cohort: null,
          perpEquity: null,
          pnlAllTime: null,
        },
      },
    ]);
    // Live position is 10 ETH ($30,000 notional, $1,000 uPnL), while Follow A claims 8 ETH
    // and Follow B claims 6 ETH (14 ETH total > 10 ETH live).
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'ETH',
        side: 'long',
        size: '10',
        entryPx: '2900',
        positionValue: '30000',
        unrealizedPnl: '1000',
        returnOnEquity: '0.1',
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '0', sinceOpen: '0' },
      },
    ]);
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'ct-a',
        followId: 'follow-a',
        coin: 'ETH',
        side: 'long',
        triggerType: 'open',
        orderActionStatus: 'ok',
        filledSizeCoin: '8',
        filledNotionalUsd: '24000',
        feeUsd: '0',
        slippageUsd: '0',
        realizedPnlUsd: '0',
        netPnlUsd: '0',
        reasonCode: null,
        triggeredAt: new Date('2026-12-08T10:00:00Z'),
      },
      {
        id: 'ct-b',
        followId: 'follow-b',
        coin: 'ETH',
        side: 'long',
        triggerType: 'open',
        orderActionStatus: 'ok',
        filledSizeCoin: '6',
        filledNotionalUsd: '18000',
        feeUsd: '0',
        slippageUsd: '0',
        realizedPnlUsd: '0',
        netPnlUsd: '0',
        reasonCode: null,
        triggeredAt: new Date('2026-12-08T10:05:00Z'),
      },
    ]);

    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/api/follows' });
    await app.close();

    expect(response.statusCode).toBe(200);
    const body = response.json();
    const [fa, fb] = body.follows;
    expect(fa.lastTickAt).toBeTruthy();
    expect(fa.nextCheckAt).toBeTruthy();
    expect(Date.parse(fa.nextCheckAt) - Date.parse(fa.lastTickAt)).toBe(120_000);
    expect(fa.audit.nextCheckAt).toBe(fa.nextCheckAt);

    // Combined attributed exposure & uPnL across both follows must equal 100% of live position (not 140%!)
    expect(fa.exposureUsd + fb.exposureUsd).toBeCloseTo(30_000, 1);
    expect(fa.unrealizedPnlUsd + fb.unrealizedPnlUsd).toBeCloseTo(1_000, 1);
  });

  it('revokes unattended execution when a follow is stopped', async () => {
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/follows/follow-1/stop',
    });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(mocks.updateManyFollow).toHaveBeenCalledWith({
      where: { id: 'follow-1', userId: 'user-1', state: { not: 'close_requested' } },
      data: {
        enabled: false,
        state: 'stopped',
        stoppedAt: expect.any(Date),
        liveAuthorizedAt: null,
      },
    });
  });

  it('preflight passes lightweight: true to getLiveReadiness and both getAccountSummary calls', async () => {
    mocks.findLead.mockResolvedValue({ id: 'lead-1', address: leadAddress });
    const app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/follows/preflight',
      payload: {
        leadAddress,
        notionalRatio: 0.25,
        maxLeverage: 5,
        stopLossPct: 0.05,
        authorizationVersion: 1,
      },
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    expect(mocks.getLiveReadiness).toHaveBeenCalledWith(address, { lightweight: true });
    expect(mocks.getAccountSummary).toHaveBeenCalledWith(address, undefined, {
      lightweight: true,
    });
    expect(mocks.getAccountSummary).toHaveBeenCalledWith(leadAddress, undefined, {
      lightweight: true,
    });
  });
});
