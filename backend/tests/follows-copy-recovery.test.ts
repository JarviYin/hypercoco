import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFollows: vi.fn(),
  updateManyFollow: vi.fn(),
  findFollow: vi.fn(),
  findCopyTrades: vi.fn(),
  findCopyTrade: vi.fn(),
  redisGet: vi.fn(),
  redisMget: vi.fn(),
  redisSet: vi.fn(),
  redisEval: vi.fn(),
  getPositions: vi.fn(),
  getAccountSummary: vi.fn(),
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
  notifyCopyReduceSuccess: vi.fn(),
  notifyCopyTradeSuccess: vi.fn(),
  notifyCopyTradeFailed: vi.fn(),
  alertAdmins: vi.fn(async () => {}),
  env: {
    COPY_ENGINE_MODE: 'live',
    EXECUTOR_MODE: 'live',
    COPY_ENGINE_INTERVAL_SECONDS: 120,
  },
}));

vi.mock('../src/lib/db.js', () => ({
  prisma: {
    follow: {
      findMany: mocks.findFollows,
      updateMany: mocks.updateManyFollow,
      findUnique: mocks.findFollow,
    },
    copyTrade: {
      findMany: mocks.findCopyTrades,
      findUnique: mocks.findCopyTrade,
    },
  },
}));
vi.mock('../src/lib/env.js', () => ({ env: mocks.env }));
vi.mock('../src/lib/redis.js', () => ({
  redis: { get: mocks.redisGet, mget: mocks.redisMget, set: mocks.redisSet, eval: mocks.redisEval },
}));
vi.mock('../src/lib/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../src/lib/runtime-health.js', () => ({
  recordRuntimeHealth: mocks.recordRuntimeHealth,
}));
vi.mock('../src/lib/admin-alert.js', () => ({ alertAdmins: mocks.alertAdmins }));
vi.mock('../src/hyperliquid/account.js', () => ({
  getPositions: mocks.getPositions,
  getAccountSummary: mocks.getAccountSummary,
}));
vi.mock('../src/hyperliquid/planner.js', () => ({
  planClosePosition: mocks.planClosePosition,
  planTrade: mocks.planTrade,
  NoPositionError: class NoPositionError extends Error {},
}));
vi.mock('../src/hyperliquid/executor.js', () => ({
  executePlan: mocks.executePlan,
  ExecutorError: class ExecutorError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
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
  notifyCopyGuardrail: vi.fn(async () => {}),
  prepareCopyTrade: mocks.prepareCopyTrade,
  recordCopyTrade: mocks.recordCopyTrade,
  recordFailedCopyTrade: mocks.recordFailedCopyTrade,
  recordReconciledFlatClose: mocks.recordReconciledFlatClose,
  recordSkippedCopyTrade: mocks.recordSkippedCopyTrade,
}));

import { runCopyEngine } from '../src/follows/copy-engine.js';

const LEAD_ADDR = '0xecb63caa00000000000000000000000000000001';
const USER_ADDR = '0x1111111111111111111111111111111111111232';
const AUTH_AT = new Date('2026-12-03T04:00:00Z');

function activeFollow() {
  return {
    id: 'follow-btc',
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
    smartMoney: { address: LEAD_ADDR },
    user: { id: 'user-1', address: USER_ADDR },
  };
}

function makeSnapshot(positions: Record<string, unknown>) {
  return JSON.stringify({
    version: 1,
    revision: 'rev-1',
    observedAt: AUTH_AT.getTime() + 60_000,
    positions,
  });
}

describe('copy-engine failure recovery & sub-$10 partial reduce protection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redisSet.mockResolvedValue('OK');
    mocks.redisEval.mockResolvedValue(1);
    mocks.redisMget.mockImplementation(async (...keys: string[]) =>
      keys.map((key) => {
        const match = /^follow:risk:([^:]+):(\d+)$/.exec(key);
        return match
          ? JSON.stringify({
              id: match[1],
              authorizationRevision: Number(match[2]),
              config: {
                sizingMode: 'proportional',
                fixedOrderUsd: null,
                maxOpenPositions: 5,
                syncFreshPositions: false,
                freshSyncedAt: null,
                assetScope: 'all',
                maxEntryDriftPct: 0.015,
                slCooldownMinutes: 60,
                maxDailyLossUsd: null,
                autoPauseOnLeadDrift: true,
                lastAutoPauseReason: null,
              },
            })
          : null;
      }),
    );
    mocks.updateManyFollow.mockResolvedValue({ count: 0 });
    mocks.findFollows.mockResolvedValue([activeFollow()]);
    mocks.findFollow.mockResolvedValue({
      enabled: true,
      state: 'active',
      liveAuthorizedAt: AUTH_AT,
      liveAuthorizationVersion: 1,
      authorizationRevision: 1,
    });
    mocks.getAccountSummary.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_ADDR
        ? { totalEquity: 100_000, perpCollateralAvailable: 100_000 }
        : { totalEquity: 300, perpCollateralAvailable: 300 },
    );
  });

  it('skips sub-$10 partial reduce instead of sending a doomed minTradeNtlRejected order', async () => {
    // Lead reduces BTC long from 1.0 to 0.8 (20% trim)
    mocks.redisGet.mockResolvedValue(
      makeSnapshot({
        BTC: { coin: 'BTC', side: 'long', size: 1.0, notionalUsd: 54_000, leverage: 3 },
      }),
    );
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr.toLowerCase() === LEAD_ADDR) {
        return [
          {
            coin: 'BTC',
            side: 'long',
            size: '0.8',
            positionValue: '43200',
            leverage: { value: 3 },
          },
        ];
      }
      // Follower holds 0.00028 BTC ($15.12), matching ledger
      return [
        {
          coin: 'BTC',
          side: 'long',
          size: '0.00028',
          positionValue: '15.12',
          leverage: { value: 3 },
        },
      ];
    });
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'open-1',
        coin: 'BTC',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '0.00028',
        triggeredAt: AUTH_AT,
      },
    ]);
    // 20% trim of 0.00028 = 0.00006 BTC = $3.24 (< $10), remaining = $11.88 (>= $10)
    mocks.planClosePosition.mockResolvedValue({
      id: 'close-plan',
      intent: 'close',
      blocked: false,
      warnings: [],
      expiresAt: Date.now() + 60_000,
      derived: { sizeCoin: 0.00006, sizeUsd: 3.24, entryPx: 54_000 },
      actions: [{ step: 'order', payload: { orders: [{}] } }],
    });

    await runCopyEngine();

    expect(mocks.executePlan).not.toHaveBeenCalled();
    expect(mocks.recordFailedCopyTrade).not.toHaveBeenCalled();
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: 'follow-btc',
        reasonCode: 'REDUCE_BELOW_MIN_NOTIONAL',
      }),
    );
  });

  it('promotes sub-$10 partial reduce to a full close when remaining position would be dust (<$10)', async () => {
    // Lead reduces BTC long by 50% (leaving follower with $7.56 dust < $10)
    mocks.redisGet.mockResolvedValue(
      makeSnapshot({
        BTC: { coin: 'BTC', side: 'long', size: 1.0, notionalUsd: 54_000, leverage: 3 },
      }),
    );
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr.toLowerCase() === LEAD_ADDR) {
        return [
          {
            coin: 'BTC',
            side: 'long',
            size: '0.5',
            positionValue: '27000',
            leverage: { value: 3 },
          },
        ];
      }
      return [
        {
          coin: 'BTC',
          side: 'long',
          size: '0.00028',
          positionValue: '15.12',
          leverage: { value: 3 },
        },
      ];
    });
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'open-1',
        coin: 'BTC',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '0.00028',
        triggeredAt: AUTH_AT,
      },
    ]);
    const fullClosePlan = {
      id: 'close-full',
      intent: 'close',
      blocked: false,
      warnings: [],
      expiresAt: Date.now() + 60_000,
      derived: { sizeCoin: 0.00028, sizeUsd: 15.12, entryPx: 54_000 },
      actions: [
        { step: 'updateLeverage', payload: {} },
        { step: 'order', payload: { orders: [{}] } },
      ],
    };
    mocks.planClosePosition
      .mockResolvedValueOnce({
        id: 'close-partial',
        intent: 'close',
        blocked: false,
        warnings: [],
        expiresAt: Date.now() + 60_000,
        derived: { sizeCoin: 0.00014, sizeUsd: 7.56, entryPx: 54_000 },
        actions: [{ step: 'order', payload: { orders: [{}] } }],
      })
      .mockResolvedValueOnce(fullClosePlan);
    mocks.prepareTradeExecution.mockResolvedValue({
      id: 'exec-1',
      status: 'prepared',
      request: { plan: fullClosePlan },
      response: null,
    });
    mocks.claimTradeExecution.mockResolvedValue(true);
    mocks.executePlan.mockResolvedValue({
      planId: 'close-full',
      simulated: false,
      executedAt: Date.now(),
      actions: [{ step: 'order', status: 'ok', oid: 123, filledSize: 0.00028 }],
    });
    mocks.completeTradeExecution.mockResolvedValue({ id: 'exec-1', status: 'filled' });

    await runCopyEngine();

    expect(mocks.planClosePosition).toHaveBeenCalledTimes(2);
    expect(mocks.planClosePosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ coin: 'BTC', sizeCoin: 0.00028 }),
    );
    expect(mocks.executePlan).toHaveBeenCalledTimes(1);
    expect(mocks.recordCopyTrade).toHaveBeenCalledTimes(1);
  });

  it('reconciles stale opposite-side ledger and skips cleanly (never fails) when exchange is flat', async () => {
    // Lead trims SHORT BTC while follower is FLAT on exchange, but DB still has stale LONG 0.00028 BTC
    mocks.redisGet.mockResolvedValue(
      makeSnapshot({
        BTC: { coin: 'BTC', side: 'short', size: 1.0, notionalUsd: 54_000, leverage: 3 },
      }),
    );
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr.toLowerCase() === LEAD_ADDR) {
        return [
          {
            coin: 'BTC',
            side: 'short',
            size: '-0.8',
            positionValue: '43200',
            leverage: { value: 3 },
          },
        ];
      }
      return []; // Follower is 100% flat on Hyperliquid
    });
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'open-1',
        coin: 'BTC',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '0.00028',
        triggeredAt: AUTH_AT,
      },
    ]);

    await runCopyEngine();

    expect(mocks.recordReconciledFlatClose).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: 'follow-btc',
        coin: 'BTC',
        side: 'long',
        sizeCoin: 0.00028,
      }),
    );
    expect(mocks.recordFailedCopyTrade).not.toHaveBeenCalled();
    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: 'follow-btc',
        reason: expect.stringContaining('holds no live BTC size'),
      }),
    );
  });

  it('auto-reconciles stale ledger on fresh open when exchange is proven flat (prevents permanent deadlock)', async () => {
    // Lead opens fresh BTC short ($20k out of $100k = 20% → follower $300 * 0.5 * 0.2 = $30 >= $10)
    mocks.redisGet.mockResolvedValue(makeSnapshot({}));
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr.toLowerCase() === LEAD_ADDR) {
        return [
          {
            coin: 'BTC',
            side: 'short',
            size: '-0.4',
            positionValue: '20000',
            leverage: { value: 3 },
          },
        ];
      }
      return []; // Exchange is 100% flat (previous SL fired or user closed manually)
    });
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'old-open',
        coin: 'BTC',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '0.00028',
        triggeredAt: AUTH_AT,
      },
    ]);
    const openPlan = {
      id: 'open-plan',
      intent: 'open',
      blocked: false,
      warnings: [],
      expiresAt: Date.now() + 60_000,
      derived: { sizeCoin: 0.0006, sizeUsd: 30, entryPx: 50_000, leverage: 3 },
      actions: [
        { step: 'updateLeverage', payload: {} },
        { step: 'order', payload: { orders: [{}] } },
        { step: 'stopLoss', payload: { orders: [{}] } },
      ],
    };
    mocks.planTrade.mockResolvedValue(openPlan);
    mocks.prepareTradeExecution.mockResolvedValue({
      id: 'exec-open',
      status: 'prepared',
      request: { plan: openPlan },
      response: null,
    });
    mocks.claimTradeExecution.mockResolvedValue(true);
    mocks.executePlan.mockResolvedValue({
      planId: 'open-plan',
      simulated: false,
      executedAt: Date.now(),
      actions: [
        { step: 'updateLeverage', status: 'ok' },
        { step: 'order', status: 'ok', oid: 999, filledSize: 0.0006 },
        { step: 'stopLoss', status: 'ok', oid: 1000 },
      ],
    });
    mocks.completeTradeExecution.mockResolvedValue({ id: 'exec-open', status: 'filled' });

    await runCopyEngine();

    expect(mocks.recordReconciledFlatClose).toHaveBeenCalledTimes(1);
    expect(mocks.planTrade).toHaveBeenCalledTimes(1);
    expect(mocks.executePlan).toHaveBeenCalledTimes(1);
    expect(mocks.recordCopyTrade).toHaveBeenCalledTimes(1);
    expect(mocks.recordFailedCopyTrade).not.toHaveBeenCalled();
  });

  it('still protects manual positions when live exchange size differs from ledger (non-flat drift)', async () => {
    mocks.redisGet.mockResolvedValue(
      makeSnapshot({
        BTC: { coin: 'BTC', side: 'long', size: 1.0, notionalUsd: 54_000, leverage: 3 },
      }),
    );
    mocks.getPositions.mockImplementation(async (addr: string) => {
      if (addr.toLowerCase() === LEAD_ADDR) {
        return [];
      }
      // User added manually: live is 0.00092 vs ledger 0.00028
      return [
        {
          coin: 'BTC',
          side: 'long',
          size: '0.00092',
          positionValue: '49.68',
          leverage: { value: 3 },
        },
      ];
    });
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'open-1',
        coin: 'BTC',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '0.00028',
        triggeredAt: AUTH_AT,
      },
    ]);

    await runCopyEngine();

    expect(mocks.recordReconciledFlatClose).not.toHaveBeenCalled();
    expect(mocks.planClosePosition).not.toHaveBeenCalled();
    expect(mocks.executePlan).not.toHaveBeenCalled();
    expect(mocks.recordFailedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        errorMessage: expect.stringContaining('position ownership drift'),
      }),
    );
  });

  it('skips getAccountSummary on idle ticks when lead positions have not changed', async () => {
    mocks.redisGet.mockResolvedValue(
      makeSnapshot({
        BTC: { coin: 'BTC', side: 'long', size: 1.0, notionalUsd: 54_000, leverage: 3 },
      }),
    );
    mocks.getPositions.mockResolvedValue([
      { coin: 'BTC', side: 'long', size: '1.0', positionValue: '54000', leverage: { value: 3 } },
    ]);
    mocks.findCopyTrades.mockResolvedValue([]);

    await runCopyEngine();

    expect(mocks.getAccountSummary).not.toHaveBeenCalled();
  });

  it('absorbs transient 429 and 500 upstream blips without throwing or spamming alerts on streak < 3', async () => {
    mocks.findCopyTrades.mockResolvedValue([]);
    mocks.getPositions.mockRejectedValueOnce(new Error('429 Too Many Requests - null'));
    await expect(runCopyEngine()).resolves.toBeUndefined();
    expect(mocks.alertAdmins).not.toHaveBeenCalled();

    mocks.getPositions.mockRejectedValueOnce(new Error('500 Internal Server Error - null'));
    await expect(runCopyEngine()).resolves.toBeUndefined();
    expect(mocks.alertAdmins).not.toHaveBeenCalled();
  });
});
