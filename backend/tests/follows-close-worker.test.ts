import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:crypto', async () => {
  const actual = await vi.importActual<typeof import('node:crypto')>('node:crypto');
  return { ...actual, randomUUID: () => 'lease-token' };
});

const mocks = vi.hoisted(() => ({
  findFollows: vi.fn(),
  updateManyFollow: vi.fn(),
  updateFollow: vi.fn(),
  findFollow: vi.fn(),
  findCopyTrades: vi.fn(),
  findCopyTrade: vi.fn(),
  redisSet: vi.fn(),
  redisEval: vi.fn(),
  getPositions: vi.fn(),
  getAccountSummary: vi.fn(),
  recordRuntimeHealth: vi.fn(),
  planClosePosition: vi.fn(),
  executePlan: vi.fn(),
  prepareTradeExecution: vi.fn(),
  claimTradeExecution: vi.fn(),
  completeTradeExecution: vi.fn(),
  failTradeExecution: vi.fn(),
  prepareCopyTrade: vi.fn(),
  recordCopyTrade: vi.fn(),
  recordFailedCopyTrade: vi.fn(),
  recordSkippedCopyTrade: vi.fn(),
  notifyCopyReduceSuccess: vi.fn(),
  notifyCopyTradeFailed: vi.fn(),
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
      update: mocks.updateFollow,
      findUnique: mocks.findFollow,
    },
    copyTrade: {
      findMany: mocks.findCopyTrades,
      findUnique: mocks.findCopyTrade,
    },
  },
}));
vi.mock('../src/lib/env.js', () => ({
  env: mocks.env,
}));
vi.mock('../src/lib/redis.js', () => ({
  redis: { set: mocks.redisSet, eval: mocks.redisEval, get: vi.fn() },
}));
vi.mock('../src/lib/logger.js', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));
vi.mock('../src/lib/runtime-health.js', () => ({
  recordRuntimeHealth: mocks.recordRuntimeHealth,
}));
vi.mock('../src/lib/admin-alert.js', () => ({ alertAdmins: vi.fn() }));
vi.mock('../src/hyperliquid/account.js', () => ({
  getPositions: mocks.getPositions,
  getAccountSummary: mocks.getAccountSummary,
}));
vi.mock('../src/hyperliquid/planner.js', () => ({
  planClosePosition: mocks.planClosePosition,
  planTrade: vi.fn(),
  NoPositionError: class NoPositionError extends Error {},
}));
vi.mock('../src/hyperliquid/executor.js', () => ({
  executePlan: mocks.executePlan,
  ExecutorError: class ExecutorError extends Error {},
}));
vi.mock('../src/live-agent/execution-store.js', () => ({
  prepareTradeExecution: mocks.prepareTradeExecution,
  claimTradeExecution: mocks.claimTradeExecution,
  completeTradeExecution: mocks.completeTradeExecution,
  failTradeExecution: mocks.failTradeExecution,
  ownedPreparedExecution: vi.fn(),
}));
vi.mock('../src/follows/notifier.js', () => ({
  mapTriggerType: vi.fn(),
  notifyCopyReduceSuccess: mocks.notifyCopyReduceSuccess,
  notifyCopyTradeFailed: mocks.notifyCopyTradeFailed,
  notifyCopyTradeSuccess: vi.fn(),
  notifyCopyGuardrail: vi.fn(async () => {}),
  prepareCopyTrade: mocks.prepareCopyTrade,
  recordCopyTrade: mocks.recordCopyTrade,
  recordFailedCopyTrade: mocks.recordFailedCopyTrade,
  recordReconciledFlatClose: vi.fn(),
  recordSkippedCopyTrade: mocks.recordSkippedCopyTrade,
}));

import { runCopyEngine } from '../src/follows/copy-engine.js';

function closeFollow() {
  return {
    id: 'follow-1',
    enabled: false,
    state: 'close_requested',
    closeRequestId: 'request-1',
    closeManagedCompletedAt: null,
    closeManagedStatus: 'requested',
    closeManagedLeaseExpiresAt: null,
    liveAuthorizedAt: new Date('2026-08-13T00:00:00Z'),
    liveAuthorizationVersion: 2,
    smartMoney: { address: '0x0000000000000000000000000000000000000002' },
    user: {
      id: 'user-1',
      address: '0x0000000000000000000000000000000000000001',
    },
  };
}

const at = new Date('2026-08-13T00:00:00Z');
const validCloseRow = {
  id: 'open-1',
  coin: 'BTC',
  side: 'long',
  triggerType: 'open',
  filledSizeCoin: 0.1,
  triggeredAt: at,
};

function executableLease() {
  return {
    state: 'close_requested',
    closeRequestId: 'request-1',
    closeManagedStatus: 'processing',
    closeManagedLeaseToken: 'lease-token',
    closeManagedLeaseExpiresAt: new Date(Date.now() + 60_000),
  };
}

function currentLiveAuthorization() {
  return {
    enabled: false,
    state: 'close_requested',
    liveAuthorizedAt: at,
    liveAuthorizationVersion: 2,
  };
}

function closePlan() {
  return {
    id: 'close-plan',
    network: 'mainnet',
    intent: 'close',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    status: 'pending',
    blocked: false,
    input: {},
    coinMeta: {},
    derived: { entryPx: 100 },
    warnings: [],
    actions: [{ step: 'order', description: 'close', payload: { orders: [{}] } }],
  };
}

describe('managed close worker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redisSet.mockResolvedValue('OK');
    mocks.redisEval.mockResolvedValue(1);
    mocks.findFollows.mockResolvedValue([closeFollow()]);
    mocks.updateManyFollow.mockResolvedValue({ count: 1 });
    mocks.findCopyTrades.mockResolvedValue([]);
    mocks.env.COPY_ENGINE_MODE = 'live';
    mocks.env.EXECUTOR_MODE = 'live';
  });

  it('fails closed when a successful historical copy has no exact filled size', async () => {
    mocks.findCopyTrades.mockResolvedValue([
      {
        id: 'legacy-fill',
        coin: 'BTC',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: null,
        triggeredAt: new Date('2026-08-13T00:00:00Z'),
      },
    ]);

    await runCopyEngine();

    expect(mocks.updateManyFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          closeRequestId: 'request-1',
          OR: expect.arrayContaining([
            { closeManagedStatus: 'requested' },
            expect.objectContaining({ closeManagedStatus: 'processing' }),
          ]),
        }),
        data: expect.objectContaining({ closeManagedStatus: 'processing' }),
      }),
    );
    expect(mocks.updateManyFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          closeManagedStatus: 'blocked',
          closeManagedBlockerCode: 'MANAGED_OWNERSHIP_UNVERIFIABLE',
        }),
      }),
    );
    expect(mocks.updateFollow).not.toHaveBeenCalled();
    expect(mocks.getPositions).not.toHaveBeenCalled();
    expect(mocks.planClosePosition).not.toHaveBeenCalled();
    expect(mocks.executePlan).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'invalid trigger type', triggerType: 'flip', filledSizeCoin: 0.1 },
    { label: 'invalid fill size', triggerType: 'open', filledSizeCoin: 'not-a-number' },
  ])(
    'never plans or executes when the ledger has $label',
    async ({ triggerType, filledSizeCoin }) => {
      mocks.findCopyTrades.mockResolvedValue([{ ...validCloseRow, triggerType, filledSizeCoin }]);

      await runCopyEngine();

      expect(mocks.planClosePosition).not.toHaveBeenCalled();
      expect(mocks.executePlan).not.toHaveBeenCalled();
      expect(mocks.updateManyFollow).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            closeManagedStatus: 'blocked',
            closeManagedBlockerCode: 'MANAGED_OWNERSHIP_UNVERIFIABLE',
          }),
        }),
      );
    },
  );

  it('does not process a close when another worker already owns the lease', async () => {
    mocks.updateManyFollow.mockReset();
    mocks.updateManyFollow.mockResolvedValue({ count: 0 });

    await runCopyEngine();

    expect(mocks.findCopyTrades).not.toHaveBeenCalled();
    expect(mocks.updateFollow).not.toHaveBeenCalled();
    expect(mocks.planClosePosition).not.toHaveBeenCalled();
    expect(mocks.executePlan).not.toHaveBeenCalled();
  });

  it('does not submit an order if the managed-close lease is lost after durable preparation', async () => {
    mocks.findCopyTrades.mockResolvedValue([validCloseRow]);
    mocks.getPositions.mockResolvedValue([{ coin: 'BTC', side: 'long', size: '0.1' }]);
    mocks.planClosePosition.mockResolvedValue(closePlan());
    const persistedPlan = closePlan();
    mocks.prepareTradeExecution.mockResolvedValue({
      id: 'execution-1',
      status: 'prepared',
      request: { plan: persistedPlan },
      response: null,
    });
    mocks.claimTradeExecution.mockResolvedValue(true);
    mocks.findCopyTrade.mockResolvedValue({ orderActionStatus: 'failed' });
    mocks.findFollow
      .mockResolvedValueOnce(executableLease())
      .mockResolvedValueOnce(currentLiveAuthorization())
      .mockResolvedValueOnce(currentLiveAuthorization())
      .mockResolvedValueOnce({
        state: 'close_requested',
        closeRequestId: 'request-1',
        closeManagedStatus: 'processing',
        closeManagedLeaseToken: 'another-worker',
        closeManagedLeaseExpiresAt: new Date(Date.now() + 60_000),
      });

    await runCopyEngine();

    expect(mocks.planClosePosition).toHaveBeenCalledTimes(1);
    expect(mocks.executePlan).not.toHaveBeenCalled();
    expect(mocks.failTradeExecution).toHaveBeenCalledWith(
      'execution-1',
      expect.objectContaining({ code: 'CLOSE_REQUEST_LEASE_LOST' }),
    );
    expect(mocks.recordFailedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({ reasonCode: 'CLOSE_REQUEST_LEASE_LOST' }),
    );
    expect(mocks.updateManyFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ closeManagedStatus: 'blocked' }),
      }),
    );
  });

  it('blocks a close in a non-live operator mode without planning or executing', async () => {
    mocks.env.COPY_ENGINE_MODE = 'shadow';

    await runCopyEngine();

    expect(mocks.planClosePosition).not.toHaveBeenCalled();
    expect(mocks.executePlan).not.toHaveBeenCalled();
    expect(mocks.updateManyFollow).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          closeManagedStatus: 'blocked',
          closeManagedBlockerCode: 'COPY_ENGINE_MODE_NOT_LIVE',
        }),
      }),
    );
    expect(mocks.recordRuntimeHealth).toHaveBeenCalledWith(
      'copy-engine',
      'degraded',
      expect.stringContaining('COPY_ENGINE_MODE'),
    );
  });
});
