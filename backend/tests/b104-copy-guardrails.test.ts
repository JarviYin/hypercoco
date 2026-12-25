import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ADDR = '0x0000000000000000000000000000000000000001';
const LEAD_A = '0x0000000000000000000000000000000000000002';
const LEAD_B = '0x0000000000000000000000000000000000000003';
const AUTH_AT = new Date('2026-12-01T00:00:00Z');

const mocks = vi.hoisted(() => ({
  env: {
    COPY_ENGINE_MODE: 'live' as 'live' | 'shadow',
    EXECUTOR_MODE: 'live' as 'live' | 'simulated',
    ENABLE_SCHEDULER: true,
    LOG_LEVEL: 'silent',
    COPY_ENGINE_INTERVAL_SECONDS: 120,
    HL_WS_URL: 'wss://example.invalid/ws',
  },
  requireAuth: vi.fn(async (req: { user?: unknown }) => {
    req.user = { sub: USER_ADDR, authMethod: 'embedded-identity' };
  }),
  findUser: vi.fn(),
  findLead: vi.fn(),
  findSpecialty: vi.fn(),
  findFollows: vi.fn(),
  findFollow: vi.fn(),
  upsertFollow: vi.fn(),
  updateFollow: vi.fn(),
  updateManyFollow: vi.fn(),
  findCopyTrades: vi.fn(),
  findCopyTrade: vi.fn(),
  groupByCopyTrades: vi.fn(),
  getLiveReadiness: vi.fn(),
  readinessBlockers: vi.fn(),
  logEventOnce: vi.fn(),
  getCoinMeta: vi.fn(),
  getAccountSummary: vi.fn(),
  getPositions: vi.fn(),
  redisGet: vi.fn(),
  redisMget: vi.fn(),
  redisSet: vi.fn(),
  redisEval: vi.fn(),
  recordRuntimeHealth: vi.fn(),
  planClosePosition: vi.fn(),
  planTrade: vi.fn(),
  executePlan: vi.fn(),
  prepareTradeExecution: vi.fn(),
  claimTradeExecution: vi.fn(),
  completeTradeExecution: vi.fn(),
  failTradeExecution: vi.fn(),
  prepareCopyTrade: vi.fn(),
  recordCopyTrade: vi.fn(),
  recordFailedCopyTrade: vi.fn(),
  recordReconciledFlatClose: vi.fn(),
  recordSkippedCopyTrade: vi.fn(),
  notifyCopyReduceSuccess: vi.fn(async () => {}),
  notifyCopyTradeSuccess: vi.fn(async () => {}),
  notifyCopyTradeFailed: vi.fn(async () => {}),
  notifyCopyGuardrail: vi.fn(async () => {}),
  alertAdmins: vi.fn(async () => {}),
  loggerWarn: vi.fn(),
}));

vi.mock('../src/auth/middleware.js', () => ({ requireAuth: mocks.requireAuth }));
vi.mock('../src/lib/db.js', () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
    smartMoney: { findUnique: mocks.findLead },
    traderSpecialty: { findUnique: mocks.findSpecialty },
    follow: {
      findMany: mocks.findFollows,
      findUnique: mocks.findFollow,
      upsert: mocks.upsertFollow,
      update: mocks.updateFollow,
      updateMany: mocks.updateManyFollow,
    },
    copyTrade: {
      findMany: mocks.findCopyTrades,
      findUnique: mocks.findCopyTrade,
      groupBy: mocks.groupByCopyTrades,
    },
  },
}));
vi.mock('../src/lib/env.js', () => ({ env: mocks.env }));
vi.mock('../src/lib/events.js', () => ({ logEventOnce: mocks.logEventOnce }));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: mocks.redisGet,
    mget: mocks.redisMget,
    set: mocks.redisSet,
    eval: mocks.redisEval,
  },
}));
vi.mock('../src/lib/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: mocks.loggerWarn, error: vi.fn() },
}));
vi.mock('../src/lib/runtime-health.js', () => ({
  recordRuntimeHealth: mocks.recordRuntimeHealth,
  getRuntimeHealth: vi.fn(() => null),
}));
vi.mock('../src/lib/admin-alert.js', () => ({ alertAdmins: mocks.alertAdmins }));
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
vi.mock('../src/hyperliquid/planner.js', () => ({
  planClosePosition: mocks.planClosePosition,
  planTrade: mocks.planTrade,
  NoPositionError: class NoPositionError extends Error {},
}));
vi.mock('../src/hyperliquid/confirm-gate.js', () => ({
  ExecutorError: class ExecutorError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));
vi.mock('../src/hyperliquid/executor.js', () => ({
  executePlan: mocks.executePlan,
}));
vi.mock('../src/live-agent/execution-store.js', () => ({
  prepareTradeExecution: mocks.prepareTradeExecution,
  claimTradeExecution: mocks.claimTradeExecution,
  completeTradeExecution: mocks.completeTradeExecution,
  failTradeExecution: mocks.failTradeExecution,
  ownedPreparedExecution: vi.fn(),
}));
vi.mock('../src/follows/notifier.js', () => ({
  mapTriggerType: (t: string) => (t === 'close' ? 'close' : t === 'decrease' ? 'modify' : 'open'),
  notifyCopyReduceSuccess: mocks.notifyCopyReduceSuccess,
  notifyCopyTradeSuccess: mocks.notifyCopyTradeSuccess,
  notifyCopyTradeFailed: mocks.notifyCopyTradeFailed,
  notifyCopyGuardrail: mocks.notifyCopyGuardrail,
  prepareCopyTrade: mocks.prepareCopyTrade,
  recordCopyTrade: mocks.recordCopyTrade,
  recordFailedCopyTrade: mocks.recordFailedCopyTrade,
  recordReconciledFlatClose: mocks.recordReconciledFlatClose,
  recordSkippedCopyTrade: mocks.recordSkippedCopyTrade,
}));

import { followsRoutes } from '../src/api/follows.js';
import {
  enforceContinuousStopLoss,
  evaluateEntryPriceDrift,
  evaluateLeadStyleDrift,
  leadLockKey,
  runCopyEngine,
  runCopyEngineForLead,
  slCooldownKey,
} from '../src/follows/copy-engine.js';
import { createLeadSnapshot } from '../src/follows/event-identity.js';
import {
  DEFAULT_FOLLOW_V21_CONFIG,
  normalizeFollowV21Config,
} from '../src/follows/follow-config.js';
import { checkStopLossLiquidationBuffer } from '../src/follows/live-authorization.js';
import { computeTargetSize } from '../src/follows/sizing.js';
import { startWsMirror, stopWsMirror } from '../src/follows/ws-mirror.js';

async function buildApp() {
  const app = Fastify();
  await app.register(followsRoutes);
  await app.ready();
  return app;
}

function makeFollow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'follow-1',
    userId: 'user-1',
    enabled: true,
    state: 'active',
    notionalRatio: '0.5',
    maxLeverage: 5,
    stopLossPct: '0.05',
    takeProfitPct: null,
    liveAuthorizedAt: AUTH_AT,
    liveAuthorizationVersion: 1,
    authorizationRevision: 1,
    scopeType: null,
    scopeKey: null,
    scopeSymbols: null,
    closeRequestId: null,
    smartMoney: {
      address: LEAD_A,
      maxDrawdown30d: '0.12',
      lastSyncedAt: new Date(),
    },
    user: { id: 'user-1', address: USER_ADDR },
    ...overrides,
  };
}

describe('Beta 1.0.4 Copy Engine Capital Protection, Accounting & API Guardrails', () => {
  const redisStore = new Map<string, string>();
  const riskKey = (id: string, revision = 1) => `follow:risk:${id}:${revision}`;
  const putRiskConfig = (id: string, config: Record<string, unknown>, authorizationRevision = 1) =>
    redisStore.set(
      riskKey(id, authorizationRevision),
      JSON.stringify({ id, authorizationRevision, config }),
    );

  beforeEach(() => {
    vi.clearAllMocks();
    redisStore.clear();
    mocks.env.COPY_ENGINE_MODE = 'live';
    mocks.env.EXECUTOR_MODE = 'live';
    mocks.env.ENABLE_SCHEDULER = true;
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'kms-1',
    });
    mocks.findLead.mockResolvedValue({ id: 'lead-1', address: LEAD_A });
    mocks.getLiveReadiness.mockResolvedValue({ canConfirm: true });
    mocks.readinessBlockers.mockReturnValue([]);
    mocks.getCoinMeta.mockResolvedValue({ maxLeverage: 20 });
    mocks.getAccountSummary.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === USER_ADDR
        ? { totalEquity: 1_000, perpCollateralAvailable: 1_000 }
        : { totalEquity: 100_000, perpCollateralAvailable: 100_000 },
    );
    mocks.getPositions.mockResolvedValue([]);
    mocks.findFollows.mockResolvedValue([]);
    mocks.findFollow.mockResolvedValue({
      id: 'follow-1',
      userId: 'user-1',
      state: 'active',
      enabled: true,
      maxLeverage: 5,
      stopLossPct: '0.05',
      liveAuthorizedAt: AUTH_AT,
      liveAuthorizationVersion: 1,
      authorizationRevision: 1,
      scopeSymbols: null,
      smartMoney: { id: 'lead-1', address: LEAD_A },
    });
    mocks.upsertFollow.mockResolvedValue({
      id: 'follow-1',
      enabled: true,
      state: 'active',
      maxLeverage: 5,
      stopLossPct: '0.05',
      takeProfitPct: '0.15',
    });
    mocks.updateFollow.mockResolvedValue({
      id: 'follow-1',
      enabled: true,
      state: 'active',
      maxLeverage: 5,
      stopLossPct: '0.05',
      takeProfitPct: '0.15',
    });
    mocks.updateManyFollow.mockResolvedValue({ count: 1 });
    mocks.findCopyTrades.mockResolvedValue([]);
    mocks.findCopyTrade.mockResolvedValue(null);
    mocks.groupByCopyTrades.mockResolvedValue([]);

    mocks.redisGet.mockImplementation(async (key: string) => redisStore.get(key) ?? null);
    mocks.redisMget.mockImplementation(async (...keys: string[]) =>
      keys.map((k) => {
        const stored = redisStore.get(k);
        if (stored) return stored;
        const match = /^follow:risk:([^:]+):(\d+)$/.exec(k);
        if (!match) return null;
        return JSON.stringify({
          id: match[1],
          authorizationRevision: Number(match[2]),
          config: DEFAULT_FOLLOW_V21_CONFIG,
        });
      }),
    );
    mocks.redisSet.mockImplementation(async (key: string, val: string, ...args: unknown[]) => {
      const hasNx = args.includes('NX');
      if (hasNx && redisStore.has(key)) return null;
      redisStore.set(key, val);
      return 'OK';
    });
    mocks.redisEval.mockImplementation(
      async (_lua: string, _num: number, key: string, token: string) => {
        if (redisStore.get(key) === token) {
          redisStore.delete(key);
          return 1;
        }
        return 0;
      },
    );
  });

  afterEach(() => {
    stopWsMirror();
    vi.unstubAllGlobals();
  });

  // ── 1. FollowV21Config normalization ──
  it('normalizes legacy FollowV21Config with backwards-compatible defaults and clamps new fields', () => {
    const legacy = normalizeFollowV21Config({
      sizingMode: 'fixed_notional',
      fixedOrderUsd: 50,
    });
    expect(legacy).toEqual({
      ...DEFAULT_FOLLOW_V21_CONFIG,
      sizingMode: 'fixed_notional',
      fixedOrderUsd: 50,
    });

    const clamped = normalizeFollowV21Config({
      maxEntryDriftPct: 0.5, // > 0.10
      slCooldownMinutes: 9999, // > 1440
      maxDailyLossUsd: 2, // < 5
      autoPauseOnLeadDrift: false,
      lastAutoPauseReason: '  DAILY_LOSS_LIMIT_REACHED  ',
    });
    expect(clamped.maxEntryDriftPct).toBe(0.1);
    expect(clamped.slCooldownMinutes).toBe(1440);
    expect(clamped.maxDailyLossUsd).toBe(5);
    expect(clamped.autoPauseOnLeadDrift).toBe(false);
    expect(clamped.lastAutoPauseReason).toBe('DAILY_LOSS_LIMIT_REACHED');

    const floorClamped = normalizeFollowV21Config({
      maxEntryDriftPct: 0.0001,
      slCooldownMinutes: -10,
      maxDailyLossUsd: null,
      lastAutoPauseReason: '   ',
    });
    expect(floorClamped.maxEntryDriftPct).toBe(0.002);
    expect(floorClamped.slCooldownMinutes).toBe(0);
    expect(floorClamped.maxDailyLossUsd).toBeNull();
    expect(floorClamped.lastAutoPauseReason).toBeNull();
  });

  // ── 2. Hard leverage-safe SL guard ──
  it('enforces hard stopLossPct * maxLeverage <= 0.70 across preflight, create, patch, and re-authorization', async () => {
    // IEEE-754 exact boundary checks (0.14 * 5 = 0.7000000000000001 in JS!)
    expect(checkStopLossLiquidationBuffer(0.14, 5).ok).toBe(true);
    expect(checkStopLossLiquidationBuffer(0.07, 10).ok).toBe(true);
    expect(checkStopLossLiquidationBuffer(0.035, 20).ok).toBe(true);
    expect(checkStopLossLiquidationBuffer(0.05, 20).ok).toBe(false);

    const app = await buildApp();

    // Preflight 20x + 5% SL -> 400 SL_EXCEEDS_LIQUIDATION_BUFFER
    const preflightRes = await app.inject({
      method: 'POST',
      url: '/api/follows/preflight',
      payload: {
        leadAddress: LEAD_A,
        notionalRatio: 0.5,
        maxLeverage: 20,
        stopLossPct: 0.05,
        authorizationVersion: 1,
      },
    });
    expect(preflightRes.statusCode).toBe(400);
    expect(preflightRes.json()).toMatchObject({
      error: 'SL_EXCEEDS_LIQUIDATION_BUFFER',
      maxSafeStopLossPct: 0.035,
    });

    // POST /api/follows 10x + 8% SL -> 400 SL_EXCEEDS_LIQUIDATION_BUFFER
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: {
        leadAddress: LEAD_A,
        notionalRatio: 0.5,
        maxLeverage: 10,
        stopLossPct: 0.08,
        confirmLiveExecution: true,
        authorizationVersion: 1,
      },
    });
    expect(createRes.statusCode).toBe(400);
    expect(createRes.json()).toMatchObject({ error: 'SL_EXCEEDS_LIQUIDATION_BUFFER' });
    expect(mocks.upsertFollow).not.toHaveBeenCalled();

    // PATCH /api/follows/:id uses effective (existing stopLossPct=0.10, patched maxLeverage=8) -> 0.80 > 0.70!
    mocks.findFollow.mockResolvedValue({
      id: 'follow-1',
      userId: 'user-1',
      state: 'active',
      enabled: true,
      maxLeverage: 5,
      stopLossPct: '0.10',
      liveAuthorizedAt: AUTH_AT,
      scopeSymbols: null,
    });
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/follows/follow-1',
      payload: { maxLeverage: 8 },
    });
    expect(patchRes.statusCode).toBe(400);
    expect(patchRes.json()).toMatchObject({
      error: 'SL_EXCEEDS_LIQUIDATION_BUFFER',
      stopLossPct: 0.1,
      maxLeverage: 8,
    });
    expect(mocks.updateFollow).not.toHaveBeenCalled();

    // POST /api/follows/:id/authorization 15x + 5% SL -> 400 SL_EXCEEDS_LIQUIDATION_BUFFER
    const authRes = await app.inject({
      method: 'POST',
      url: '/api/follows/follow-1/authorization',
      payload: {
        notionalRatio: 0.5,
        maxLeverage: 15,
        stopLossPct: 0.05,
        confirmLiveExecution: true,
      },
    });
    expect(authRes.statusCode).toBe(400);
    expect(authRes.json()).toMatchObject({ error: 'SL_EXCEEDS_LIQUIDATION_BUFFER' });

    await app.close();
  });

  // ── 3. API guardrail persistence + clearing lastAutoPauseReason on resume ──
  it('persists takeProfitPct and new guardrails on create/patch and clears lastAutoPauseReason on resume', async () => {
    const app = await buildApp();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/follows',
      payload: {
        leadAddress: LEAD_A,
        notionalRatio: 0.5,
        maxLeverage: 5,
        stopLossPct: 0.05,
        takeProfitPct: 0.15,
        maxEntryDriftPct: 0.02,
        slCooldownMinutes: 90,
        maxDailyLossUsd: 50,
        autoPauseOnLeadDrift: true,
        confirmLiveExecution: true,
        authorizationVersion: 1,
      },
    });
    expect(createRes.statusCode).toBe(200);
    expect(mocks.upsertFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ takeProfitPct: 0.15 }),
        update: expect.objectContaining({ takeProfitPct: 0.15 }),
      }),
    );
    expect(createRes.json().follow.v21Config).toMatchObject({
      maxEntryDriftPct: 0.02,
      slCooldownMinutes: 90,
      maxDailyLossUsd: 50,
      autoPauseOnLeadDrift: true,
      lastAutoPauseReason: null,
    });

    // Simulate auto-pause persisted in Redis, then explicit resume via PATCH { state: 'active' }
    redisStore.set(
      'follow:v21:cfg:follow-1',
      JSON.stringify({
        ...DEFAULT_FOLLOW_V21_CONFIG,
        lastAutoPauseReason: 'DAILY_LOSS_LIMIT_REACHED',
      }),
    );
    mocks.findFollow.mockResolvedValue({
      id: 'follow-1',
      userId: 'user-1',
      state: 'paused',
      enabled: true,
      maxLeverage: 5,
      stopLossPct: '0.05',
      liveAuthorizedAt: AUTH_AT,
      scopeSymbols: null,
    });
    const patchResume = await app.inject({
      method: 'PATCH',
      url: '/api/follows/follow-1',
      payload: { state: 'active', takeProfitPct: 0.25, maxDailyLossUsd: 100 },
    });
    expect(patchResume.statusCode).toBe(200);
    expect(patchResume.json().follow.v21Config).toMatchObject({
      maxDailyLossUsd: 100,
      lastAutoPauseReason: null,
    });
    expect(mocks.updateFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'active',
          pausedAt: null,
          takeProfitPct: 0.25,
        }),
      }),
    );

    await app.close();
  });

  // ── 4. GET /api/follows: lifetime counts + funding sign proof + leadHealth + portfolioSummary ──
  it('returns true lifetime groupBy counts, proves funding sign in netPnlUsd, and exposes leadHealth & portfolioSummary', async () => {
    const staleDate = new Date(Date.now() - 36 * 3_600_000); // 36h stale
    putRiskConfig('follow-paid', {
      ...DEFAULT_FOLLOW_V21_CONFIG,
      lastAutoPauseReason: 'LEAD_STYLE_DRIFT_PAUSED',
    });
    mocks.findFollows.mockResolvedValue([
      {
        id: 'follow-paid',
        authorizationRevision: 1,
        enabled: true,
        state: 'paused',
        maxLeverage: 5,
        stopLossPct: '0.05',
        takeProfitPct: '0.20',
        copyTrades: [{ id: 'preview-1' }], // only 1 preview row, NOT lifetime count!
        smartMoney: {
          address: LEAD_A,
          cohort: 'smart_money',
          perpEquity: '500000',
          pnlAllTime: '120000',
          maxDrawdown30d: '0.4110',
          lastSyncedAt: staleDate,
        },
      },
      {
        id: 'follow-received',
        authorizationRevision: 1,
        enabled: true,
        state: 'active',
        maxLeverage: 5,
        stopLossPct: '0.05',
        takeProfitPct: null,
        copyTrades: [],
        smartMoney: {
          address: LEAD_B,
          cohort: 'smart_money',
          perpEquity: '1000000',
          pnlAllTime: '300000',
          maxDrawdown30d: '0.0800',
          lastSyncedAt: new Date(),
        },
      },
    ]);
    // True lifetime counts via groupBy (far larger than 8-row preview)
    mocks.groupByCopyTrades.mockResolvedValue([
      { followId: 'follow-paid', orderActionStatus: 'ok', _count: { _all: 37 } },
      { followId: 'follow-paid', orderActionStatus: 'skipped', _count: { _all: 3873 } },
      { followId: 'follow-paid', orderActionStatus: 'failed', _count: { _all: 2 } },
      { followId: 'follow-received', orderActionStatus: 'ok', _count: { _all: 10 } },
    ]);
    // Live positions:
    // BTC long: HL cumFunding.sinceOpen = "+12.50" (PAID funding -> fundingUsd = -12.50, REDUCES netPnlUsd)
    // ETH short: HL cumFunding.sinceOpen = "-8.25" (RECEIVED funding -> fundingUsd = +8.25, INCREASES netPnlUsd)
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'BTC',
        side: 'long',
        size: '0.1',
        entryPx: '50000',
        positionValue: '5100',
        unrealizedPnl: '100',
        returnOnEquity: '0.10',
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '12.50', sinceOpen: '12.50' },
      },
      {
        coin: 'ETH',
        side: 'short',
        size: '-1',
        entryPx: '3000',
        positionValue: '2950',
        unrealizedPnl: '50',
        returnOnEquity: '0.08',
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '-8.25', sinceOpen: '-8.25' },
      },
    ]);
    mocks.findCopyTrades.mockImplementation(
      async ({ where }: { where: { followId: string; orderActionStatus: unknown } }) => {
        if (where.orderActionStatus !== 'ok') return [];
        if (where.followId === 'follow-paid') {
          return [
            {
              id: 'ok-btc',
              followId: 'follow-paid',
              coin: 'BTC',
              side: 'long',
              triggerType: 'open',
              orderActionStatus: 'ok',
              filledSizeCoin: '0.1',
              filledNotionalUsd: '5000',
              feeUsd: '2.50',
              slippageUsd: '0',
              realizedPnlUsd: '20.00',
              netPnlUsd: '17.50',
              reasonCode: null,
              triggeredAt: new Date('2026-12-10T00:00:00Z'),
            },
          ];
        }
        if (where.followId === 'follow-received') {
          return [
            {
              id: 'ok-eth',
              followId: 'follow-received',
              coin: 'ETH',
              side: 'short',
              triggerType: 'open',
              orderActionStatus: 'ok',
              filledSizeCoin: '1',
              filledNotionalUsd: '3000',
              feeUsd: '1.00',
              slippageUsd: '0',
              realizedPnlUsd: '10.00',
              netPnlUsd: '9.00',
              reasonCode: null,
              triggeredAt: new Date('2026-12-10T00:00:00Z'),
            },
          ];
        }
        return [];
      },
    );

    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/follows' });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json();
    const [fPaid, fRecv] = body.follows;

    // Paid funding reduces netPnlUsd: 20 (realized) + 100 (unrealized) - 2.50 (fees) - 12.50 (funding paid) = 105.00
    expect(fPaid.fundingUsd).toBe(-12.5);
    expect(fPaid.netPnlUsd).toBe(105);
    expect(fPaid.audit.fundingUsd).toBe(-12.5);
    expect(fPaid.counts).toEqual({ ok: 37, skipped: 3873, failed: 2 });
    expect(fPaid.takeProfitPct).toBe(0.2);
    expect(fPaid.v21Config.lastAutoPauseReason).toBe('LEAD_STYLE_DRIFT_PAUSED');
    expect(fPaid.leadHealth.maxDrawdown30d).toBe(0.411);
    expect(fPaid.leadHealth.staleHours).toBeGreaterThanOrEqual(35.9);
    expect(fPaid.leadHealth.autoPausedReason).toBe('LEAD_STYLE_DRIFT_PAUSED');

    // Received funding increases netPnlUsd: 10 (realized) + 50 (unrealized) - 1.00 (fees) + 8.25 (funding received) = 67.25
    expect(fRecv.fundingUsd).toBe(8.25);
    expect(fRecv.netPnlUsd).toBe(67.25);
    expect(fRecv.counts).toEqual({ ok: 10, skipped: 0, failed: 0 });

    // Portfolio summary aggregates accurately across both follows
    expect(body.portfolioSummary).toMatchObject({
      activeFollowsCount: 1,
      pausedFollowsCount: 1,
      realizedPnlUsd: 30,
      unrealizedPnlUsd: 150,
      totalFeesUsd: 3.5,
      fundingUsd: -4.25,
      netPnlUsd: 172.25,
      counts: { ok: 47, skipped: 3873, failed: 2 },
    });
  });

  // ── 5. Proportional sizing base (totalEquity bounded by availableMarginUsd) ──
  it('sizes proportional positions off totalEquity while bounding by availableMarginUsd safety cap', () => {
    // Position #2: totalEquity=$1000, availableMargin=$300 (after pos #1), lead opens 10% position at 5x, ratio 0.5
    // Matches lead weight: 0.10 * $1000 * 0.5 = $50 (NOT shrunk to 0.10 * $300 * 0.5 = $15!)
    const pos2 = computeTargetSize({
      leadNotionalUsd: 10_000,
      leadEquityUsd: 100_000,
      followerEquityUsd: 1_000,
      availableMarginUsd: 300,
      leadLeverage: 5,
      notionalRatio: 0.5,
      followerMaxLeverage: 5,
    });
    expect(pos2.shouldCopy).toBe(true);
    expect(pos2.targetNotionalUsd).toBe(50);
    expect(pos2.capped).toBe(false);

    // When availableMargin is tight ($4 @ 5x -> maxSafe = $4 * 5 * 0.95 = $19), clamp safely to $19
    const clamped = computeTargetSize({
      leadNotionalUsd: 10_000,
      leadEquityUsd: 100_000,
      followerEquityUsd: 1_000,
      availableMarginUsd: 4,
      leadLeverage: 5,
      notionalRatio: 0.5,
      followerMaxLeverage: 5,
    });
    expect(clamped.shouldCopy).toBe(true);
    expect(clamped.targetNotionalUsd).toBeCloseTo(19);
    expect(clamped.capped).toBe(true);

    // When availableMargin is $0, refuse safely
    const empty = computeTargetSize({
      leadNotionalUsd: 10_000,
      leadEquityUsd: 100_000,
      followerEquityUsd: 1_000,
      availableMarginUsd: 0,
      leadLeverage: 5,
      notionalRatio: 0.5,
      followerMaxLeverage: 5,
    });
    expect(empty.shouldCopy).toBe(false);
  });

  // ── 6. Per-lead lock & ws-mirror subscribes to active + paused ──
  it('uses per-lead lock for runCopyEngineForLead so Lead B is not blocked by global tick lock or Lead A', async () => {
    // Global poll lock and Lead A's lock are both held!
    redisStore.set('copyeng:tick:lock', 'other-tick');
    redisStore.set(leadLockKey(LEAD_A), 'poll-lead-a');

    const followB = makeFollow({
      id: 'follow-b',
      smartMoney: { address: LEAD_B, maxDrawdown30d: '0.05', lastSyncedAt: new Date() },
    });
    mocks.findFollows.mockResolvedValue([followB]);
    redisStore.set(
      `copyeng:lead:${LEAD_B}`,
      JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000)),
    );
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_B
        ? [
            {
              coin: 'ETH',
              side: 'long',
              size: '10',
              entryPx: '3000',
              positionValue: '30000',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );

    await runCopyEngineForLead(LEAD_B);

    // Lead B acquired its own lock, processed, and released it without touching global TICK_LOCK_KEY
    expect(mocks.redisSet).toHaveBeenCalledWith(
      leadLockKey(LEAD_B),
      expect.stringMatching(/^ws-/),
      'PX',
      expect.any(Number),
      'NX',
    );
    expect(redisStore.get('copyeng:tick:lock')).toBe('other-tick');
    expect(redisStore.has(leadLockKey(LEAD_B))).toBe(false);
    expect(mocks.planTrade).toHaveBeenCalledTimes(1);
  });

  it('ws-mirror subscribes to both active and paused follows so paused follows get real-time exit mirroring', async () => {
    mocks.findFollows.mockResolvedValue([{ smartMoney: { address: LEAD_A } }]);
    class FakeWs {
      static OPEN = 1;
      readyState = 1;
      sent: string[] = [];
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      addEventListener(type: string, fn: (ev: unknown) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {}
      emit(type: string) {
        for (const fn of this.listeners.get(type) ?? []) fn({});
      }
      static last: FakeWs | null = null;
      constructor() {
        FakeWs.last = this;
      }
    }
    vi.stubGlobal('WebSocket', FakeWs);

    startWsMirror();
    FakeWs.last!.emit('open');
    await Promise.resolve();

    expect(mocks.findFollows).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          state: { in: ['active', 'paused'] },
        }),
      }),
    );
  });

  // ── 7. Transient follower summary failure ──
  it('skips follower without writing followerEquity=0 skipped trade or advancing lead snapshot on transient summary failure', async () => {
    const follow = makeFollow();
    mocks.findFollows.mockResolvedValue([follow]);
    const origSnap = JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000));
    redisStore.set(`copyeng:lead:${LEAD_A}`, origSnap);
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '0.5',
              entryPx: '60000',
              positionValue: '30000',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );
    mocks.getAccountSummary.mockImplementation(async (addr: string) => {
      if (addr.toLowerCase() === USER_ADDR) throw new Error('502 Bad Gateway');
      return { totalEquity: 100_000, perpCollateralAvailable: 100_000 };
    });

    await runCopyEngine();

    expect(mocks.recordSkippedCopyTrade).not.toHaveBeenCalled();
    expect(mocks.planTrade).not.toHaveBeenCalled();
    // Only this follower's cursor stays behind. The shared legacy key may
    // advance without making another follower miss a later change.
    expect(redisStore.get(`copyeng:follow:${follow.id}:lead:${LEAD_A}`)).toBe(origSnap);
  });

  it('keeps A’s exit when B times out on the WS open and polling observes a flat lead', async () => {
    const first = makeFollow({ id: 'first' });
    const second = makeFollow({ id: 'second', user: { id: 'second-user', address: LEAD_B } });
    mocks.findFollows.mockResolvedValue([first, second]);
    const baseline = JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000));
    redisStore.set(`copyeng:lead:${LEAD_A}`, baseline);
    mocks.getAccountSummary.mockImplementation(async (address: string) => {
      if (address.toLowerCase() === LEAD_B) throw new Error('timeout');
      return { totalEquity: 10_000, perpCollateralAvailable: 10_000 };
    });
    let open = true;
    mocks.getPositions.mockImplementation(async (address: string) =>
      open && address.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '0.5',
              entryPx: '60000',
              positionValue: '30000',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );
    mocks.planTrade.mockResolvedValue({
      id: 'preview',
      intent: 'open',
      blocked: true,
      warnings: ['mock block'],
      derived: { entryPx: 60000, sizeCoin: 0.001, sizeUsd: 60, leverage: 3 },
      actions: [],
    });
    await runCopyEngineForLead(LEAD_A);
    expect(redisStore.get(`copyeng:follow:second:lead:${LEAD_A}`)).toBe(baseline);
    expect(redisStore.get(`copyeng:follow:first:lead:${LEAD_A}`)).toContain('BTC');
    open = false;
    await runCopyEngine();
    await runCopyEngineForLead(LEAD_A);
    const exits = mocks.recordSkippedCopyTrade.mock.calls
      .map(([row]) => row)
      .filter((row) => row.triggerType === 'close');
    expect(exits).toHaveLength(1);
    expect(exits[0].followId).toBe('first');
  });

  it('keeps each follow cursor independent so a lead close reaches every follower', async () => {
    const first = makeFollow({ id: 'follow-first' });
    const second = makeFollow({ id: 'follow-second' });
    mocks.findFollows.mockResolvedValue([first, second]);
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(
        createLeadSnapshot(
          { BTC: { coin: 'BTC', side: 'long', size: 1, notionalUsd: 50_000, leverage: 3 } },
          AUTH_AT.getTime() + 60_000,
        ),
      ),
    );
    mocks.getPositions.mockResolvedValue([]);

    await runCopyEngine();

    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: first.id,
        triggerType: 'close',
        change: expect.objectContaining({ coin: 'BTC' }),
      }),
    );
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: second.id,
        triggerType: 'close',
        change: expect.objectContaining({ coin: 'BTC' }),
      }),
    );
    expect(redisStore.get(`copyeng:follow:${first.id}:lead:${LEAD_A}`)).toBeTruthy();
    expect(redisStore.get(`copyeng:follow:${second.id}:lead:${LEAD_A}`)).toBeTruthy();
  });

  it('fails closed for opens without an approved revision-bound risk configuration', async () => {
    const follow = makeFollow();
    mocks.findFollows.mockResolvedValue([follow]);
    mocks.redisMget.mockResolvedValue([null]);
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000)),
    );
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '0.5',
              entryPx: '60000',
              positionValue: '30000',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );

    await runCopyEngine();

    expect(mocks.planTrade).not.toHaveBeenCalled();
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({ followId: follow.id, reasonCode: 'RISK_CONFIG_UNAVAILABLE' }),
    );
  });

  it('rechecks a changed authorization revision before claiming a new opening order', async () => {
    const follow = makeFollow();
    mocks.findFollows.mockResolvedValue([follow]);
    mocks.findFollow.mockResolvedValue({
      enabled: true,
      state: 'active',
      liveAuthorizedAt: AUTH_AT,
      liveAuthorizationVersion: 1,
      authorizationRevision: 2,
    });
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000)),
    );
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '0.5',
              entryPx: '60000',
              positionValue: '30000',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );
    mocks.planTrade.mockResolvedValue({
      id: 'open-plan',
      intent: 'open',
      blocked: false,
      warnings: [],
      expiresAt: Date.now() + 60_000,
      derived: { entryPx: 60_000, sizeCoin: 0.00025, sizeUsd: 15, leverage: 3 },
      actions: [{ step: 'order', payload: {} }],
    });

    await runCopyEngine();

    expect(mocks.claimTradeExecution).not.toHaveBeenCalled();
    expect(mocks.executePlan).not.toHaveBeenCalled();
    expect(mocks.recordFailedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        errorMessage: expect.stringContaining('authorization was revoked'),
      }),
    );
  });

  // ── 8. Anti-Chase Entry Drift Guard ──
  it('blocks adverse entry price drift (> maxEntryDriftPct) with ENTRY_PRICE_DRIFT_EXCEEDED while allowing favorable drift', async () => {
    // Pure unit checks
    expect(
      evaluateEntryPriceDrift({
        side: 'long',
        leadEntryPx: 100,
        markPx: 102,
        maxEntryDriftPct: 0.015,
      }),
    ).toEqual({ exceeded: true, driftPct: 0.02 });
    expect(
      evaluateEntryPriceDrift({
        side: 'short',
        leadEntryPx: 100,
        markPx: 98,
        maxEntryDriftPct: 0.015,
      }),
    ).toEqual({ exceeded: true, driftPct: 0.02 });
    // Favorable price (better than lead) is never blocked
    expect(
      evaluateEntryPriceDrift({
        side: 'long',
        leadEntryPx: 100,
        markPx: 96,
        maxEntryDriftPct: 0.015,
      }),
    ).toEqual({ exceeded: false, driftPct: 0 });

    // End-to-end through runCopyEngine
    const follow = makeFollow();
    mocks.findFollows.mockResolvedValue([follow]);
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000)),
    );
    // Lead entryPx = 100, current markPx = 20400 / 200 = 102 (+2.0% > 1.5% default cap)
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'SOL',
              side: 'long',
              size: '200',
              entryPx: '100',
              positionValue: '20400',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );

    await runCopyEngine();

    expect(mocks.planTrade).not.toHaveBeenCalled();
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: follow.id,
        reasonCode: 'ENTRY_PRICE_DRIFT_EXCEEDED',
      }),
    );
  });

  // ── 9. Post-SL Coin Cooldown ──
  it('sets follow:slcd:<followId>:<coin> on STOP_LOSS_TRIGGERED and blocks re-entry with SL_COOLDOWN_ACTIVE', async () => {
    const follow = makeFollow();
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'open-nvda',
        followId: follow.id,
        coin: 'xyz:NVDA',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '10',
        triggeredAt: AUTH_AT,
      },
    ]);
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'xyz:NVDA',
        side: 'long',
        size: '10',
        entryPx: '100',
        positionValue: '920', // -8% breach >= 5% SL
        leverage: { type: 'cross', value: 5 },
      },
    ]);
    const closePlan = {
      id: 'sl-nvda',
      intent: 'close',
      blocked: false,
      warnings: [],
      expiresAt: Date.now() + 60_000,
      derived: { entryPx: 92, sizeCoin: 10, sizeUsd: 920, leverage: 5 },
      actions: [{ step: 'order', payload: { orders: [{}] } }],
    };
    mocks.planClosePosition.mockResolvedValue(closePlan);
    mocks.prepareTradeExecution.mockResolvedValue({
      id: 'exec-sl-nvda',
      status: 'prepared',
      request: { plan: closePlan },
    });
    mocks.claimTradeExecution.mockResolvedValue(true);
    mocks.executePlan.mockResolvedValue({
      planId: 'sl-nvda',
      simulated: false,
      executedAt: Date.now(),
      actions: [{ step: 'order', status: 'ok', oid: 42, filledSize: 10 }],
    });
    mocks.completeTradeExecution.mockResolvedValue({ id: 'exec-sl-nvda', status: 'filled' });

    const triggered = await enforceContinuousStopLoss([follow as never]);
    expect(triggered).toBe(1);
    expect(mocks.redisSet).toHaveBeenCalledWith(
      slCooldownKey(follow.id, 'xyz:NVDA'),
      expect.stringMatching(/^slcd:/),
      'EX',
      3600,
    );

    // Now lead immediately opens xyz:NVDA again -> blocked by SL_COOLDOWN_ACTIVE!
    mocks.planTrade.mockClear();
    mocks.recordSkippedCopyTrade.mockClear();
    mocks.findFollows.mockResolvedValue([follow]);
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000)),
    );
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'xyz:NVDA',
              side: 'long',
              size: '200',
              entryPx: '92',
              positionValue: '18400',
              leverage: { type: 'cross', value: 5 },
            },
          ]
        : [],
    );

    await runCopyEngine();

    expect(mocks.planTrade).not.toHaveBeenCalled();
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: follow.id,
        reasonCode: 'SL_COOLDOWN_ACTIVE',
      }),
    );
  });

  // ── 10. Daily Loss Circuit Breaker ──
  it('auto-pauses follow and records DAILY_LOSS_LIMIT_REACHED when 24h realized net PnL <= -maxDailyLossUsd', async () => {
    const follow = makeFollow();
    mocks.findFollows.mockResolvedValue([follow]);
    putRiskConfig(follow.id, { ...DEFAULT_FOLLOW_V21_CONFIG, maxDailyLossUsd: 50 });
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000)),
    );
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '0.5',
              entryPx: '60000',
              positionValue: '30000',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );
    mocks.findCopyTrades.mockResolvedValue([
      { realizedPnlUsd: '-35', feeUsd: '1', netPnlUsd: '-36' },
      { realizedPnlUsd: '-20', feeUsd: '1', netPnlUsd: '-21' },
    ]);

    await runCopyEngine();

    expect(mocks.planTrade).not.toHaveBeenCalled();
    expect(mocks.updateManyFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: follow.id, state: 'active', authorizationRevision: 1 },
        data: expect.objectContaining({ state: 'paused', pausedAt: expect.any(Date) }),
      }),
    );
    expect(JSON.parse(redisStore.get(riskKey(follow.id, 2))!).config).toMatchObject({
      lastAutoPauseReason: 'DAILY_LOSS_LIMIT_REACHED',
    });
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: follow.id,
        reasonCode: 'DAILY_LOSS_LIMIT_REACHED',
      }),
    );
    expect(mocks.notifyCopyGuardrail).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        reasonCode: 'DAILY_LOSS_LIMIT_REACHED',
      }),
    );
  });

  // ── 11. Lead Style-Drift Auto-Pause ──
  it('auto-pauses new opens on lead style drift (DD > 30%, stale > 24h, or leverage spike) while still mirroring exits', async () => {
    // Pure detector verifies decimal DD, percent-encoded DD, stale >24h, and leverage > max(2*maxLev, 15)
    expect(evaluateLeadStyleDrift({ maxDrawdown30d: 0.411, followMaxLeverage: 5 }).drifted).toBe(
      true,
    );
    expect(evaluateLeadStyleDrift({ maxDrawdown30d: 41.1, followMaxLeverage: 5 }).drifted).toBe(
      true,
    );
    expect(
      evaluateLeadStyleDrift({
        maxDrawdown30d: 0.1,
        lastSyncedAt: new Date(Date.now() - 30 * 3_600_000),
        followMaxLeverage: 5,
      }).drifted,
    ).toBe(true);
    expect(
      evaluateLeadStyleDrift({
        maxDrawdown30d: 0.1,
        lastSyncedAt: new Date(),
        leadPositionLeverage: 20,
        followMaxLeverage: 5,
      }).drifted,
    ).toBe(true);
    expect(
      evaluateLeadStyleDrift({
        maxDrawdown30d: 0.15,
        lastSyncedAt: new Date(),
        leadPositionLeverage: 10,
        followMaxLeverage: 5,
      }).drifted,
    ).toBe(false);

    // End-to-end: lead has 41.1% 30d DD and opens BTC long
    const driftedFollow = makeFollow({
      smartMoney: {
        address: LEAD_A,
        maxDrawdown30d: '0.4110',
        lastSyncedAt: new Date(),
      },
    });
    mocks.findFollows.mockResolvedValue([driftedFollow]);
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(createLeadSnapshot({}, AUTH_AT.getTime() + 60_000)),
    );
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_A
        ? [
            {
              coin: 'BTC',
              side: 'long',
              size: '0.5',
              entryPx: '60000',
              positionValue: '30000',
              leverage: { type: 'cross', value: 3 },
            },
          ]
        : [],
    );

    await runCopyEngine();

    expect(mocks.planTrade).not.toHaveBeenCalled();
    expect(mocks.updateManyFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: driftedFollow.id, state: 'active', authorizationRevision: 1 },
        data: expect.objectContaining({ state: 'paused' }),
      }),
    );
    expect(JSON.parse(redisStore.get(riskKey(driftedFollow.id, 2))!).config).toMatchObject({
      lastAutoPauseReason: 'LEAD_STYLE_DRIFT_PAUSED',
    });
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: driftedFollow.id,
        reasonCode: 'LEAD_STYLE_DRIFT_PAUSED',
      }),
    );
    expect(mocks.notifyCopyGuardrail).toHaveBeenCalledWith(
      expect.objectContaining({ reasonCode: 'LEAD_STYLE_DRIFT_PAUSED' }),
    );
  });

  // ── 12. SL Ownership-Drift Visibility ──
  it('logs warning and emits throttled SL_SKIPPED_OWNERSHIP_DRIFT alert when continuous SL hits acctOwned mismatch', async () => {
    const follow = makeFollow();
    // Ledger says 1 ETH owned, but live exchange holds 2.5 ETH (user added 1.5 ETH manually)
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'open-eth',
        followId: follow.id,
        coin: 'ETH',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '1',
        triggeredAt: AUTH_AT,
      },
    ]);
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'ETH',
        side: 'long',
        size: '2.5',
        entryPx: '3000',
        positionValue: '6750', // markPx=2700 -> -10% >= -5% SL
        leverage: { type: 'cross', value: 5 },
      },
    ]);

    const triggered = await enforceContinuousStopLoss([follow as never]);
    expect(triggered).toBe(0);
    expect(mocks.planClosePosition).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ followId: follow.id, coin: 'ETH' }),
      'copy-engine: continuous SL skipped due to position ownership drift',
    );
    expect(mocks.notifyCopyGuardrail).toHaveBeenCalledTimes(1);
    expect(mocks.notifyCopyGuardrail).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        coin: 'ETH',
        reasonCode: 'SL_SKIPPED_OWNERSHIP_DRIFT',
      }),
    );

    // Second tick within throttle window does NOT spam duplicate alerts
    mocks.notifyCopyGuardrail.mockClear();
    await enforceContinuousStopLoss([follow as never]);
    expect(mocks.notifyCopyGuardrail).not.toHaveBeenCalled();
  });

  // ── 13. EXTERNAL_FLAT_RECONCILED triggers post-SL cooldown ──
  it('sets follow:slcd:<followId>:<coin> when EXTERNAL_FLAT_RECONCILED reconciles a flat position on reduce', async () => {
    const follow = makeFollow();
    mocks.findFollows.mockResolvedValue([follow]);
    redisStore.set(
      `copyeng:lead:${LEAD_A}`,
      JSON.stringify(
        createLeadSnapshot(
          { BTC: { coin: 'BTC', side: 'long', size: 1, notionalUsd: 50_000, leverage: 5 } },
          AUTH_AT.getTime() + 60_000,
        ),
      ),
    );
    // Lead closes BTC; follower is already flat on HL (SL fired externally), ledger still has open BTC
    mocks.getPositions.mockResolvedValue([]);
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'open-btc-1',
        followId: follow.id,
        coin: 'BTC',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '0.01',
        triggeredAt: AUTH_AT,
      },
    ]);

    await runCopyEngine();

    expect(mocks.recordReconciledFlatClose).toHaveBeenCalledTimes(1);
    expect(mocks.redisSet).toHaveBeenCalledWith(
      slCooldownKey(follow.id, 'BTC'),
      expect.stringMatching(/^slcd:/),
      'EX',
      3600,
    );
  });
});
