import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFollows: vi.fn(),
  updateManyFollow: vi.fn(),
  findFollow: vi.fn(),
  findCopyTrades: vi.fn(),
  findCopyTrade: vi.fn(),
  redisGet: vi.fn(),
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
  readExecutionConfigs: vi.fn(),
  markFollowFreshSynced: vi.fn(),
  env: {
    COPY_ENGINE_MODE: 'live' as 'live' | 'shadow',
    EXECUTOR_MODE: 'live' as 'live' | 'simulated',
    ENABLE_SCHEDULER: true,
    COPY_ENGINE_INTERVAL_SECONDS: 120,
    HL_WS_URL: 'wss://example.invalid/ws',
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
  redis: { get: mocks.redisGet, set: mocks.redisSet, eval: mocks.redisEval },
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
  notifyCopyGuardrail: vi.fn(async () => {}),
  prepareCopyTrade: mocks.prepareCopyTrade,
  recordCopyTrade: mocks.recordCopyTrade,
  recordFailedCopyTrade: mocks.recordFailedCopyTrade,
  recordReconciledFlatClose: mocks.recordReconciledFlatClose,
  recordSkippedCopyTrade: mocks.recordSkippedCopyTrade,
}));
vi.mock('../src/follows/follow-config.js', () => ({
  DEFAULT_FOLLOW_V21_CONFIG: {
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
  readExecutionConfigs: mocks.readExecutionConfigs,
  markFollowFreshSynced: mocks.markFollowFreshSynced,
  writeFollowV21Config: vi.fn(async (_id: string, p: Record<string, unknown>) => p),
}));

import { enforceContinuousStopLoss, runCopyEngine } from '../src/follows/copy-engine.js';
import { createLeadSnapshot } from '../src/follows/event-identity.js';
import { getWsMirrorStatus, startWsMirror, stopWsMirror } from '../src/follows/ws-mirror.js';
import { ExecutorError } from '../src/hyperliquid/confirm-gate.js';

const LEAD_ADDR = '0xecb63caa00000000000000000000000000000011';
const USER_ADDR = '0x1111111111111111111111111111111111111299';
const AUTH_AT = new Date('2026-12-01T00:00:00Z');

function makeFollow(id = 'follow-1') {
  return {
    id,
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

describe('P1 copy-engine risk guards & ws-mirror liveness watchdog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redisSet.mockResolvedValue('OK');
    mocks.redisEval.mockResolvedValue(1);
    mocks.updateManyFollow.mockResolvedValue({ count: 0 });
    mocks.findCopyTrades.mockResolvedValue([]);
    mocks.findCopyTrade.mockResolvedValue(null);
    mocks.readExecutionConfigs.mockResolvedValue(new Map());
    mocks.findFollow.mockResolvedValue({
      enabled: true,
      state: 'active',
      liveAuthorizedAt: AUTH_AT,
      liveAuthorizationVersion: 1,
      authorizationRevision: 1,
    });
  });

  afterEach(() => {
    stopWsMirror();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('forwards followConfig on flip so hip3_rwa scope blocks non-xyz flip-open legs', async () => {
    const follow = makeFollow('follow-rwa');
    mocks.findFollows.mockResolvedValue([follow]);
    mocks.readExecutionConfigs.mockResolvedValue(
      new Map([
        [
          follow.id,
          {
            sizingMode: 'fixed_notional',
            fixedOrderUsd: 50,
            maxOpenPositions: 5,
            syncFreshPositions: false,
            freshSyncedAt: null,
            assetScope: 'hip3_rwa',
          },
        ],
      ]),
    );
    // Previous lead snapshot held BTC LONG; current lead snapshot flipped to BTC SHORT
    const prevSnap = createLeadSnapshot(
      { BTC: { coin: 'BTC', side: 'long', size: 1, notionalUsd: 90_000, leverage: 5 } },
      Date.now() - 60_000,
    );
    mocks.redisGet.mockResolvedValue(JSON.stringify(prevSnap));
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_ADDR
        ? [
            {
              coin: 'BTC',
              side: 'short',
              size: '-1',
              entryPx: '90000',
              positionValue: '90000',
              unrealizedPnl: '0',
              returnOnEquity: '0',
              liquidationPx: '110000',
              marginUsed: '18000',
              maxLeverage: 40,
              leverage: { type: 'cross', value: 5 },
              funding: { allTime: '0', sinceOpen: '0' },
            },
          ]
        : [],
    );
    mocks.getAccountSummary.mockResolvedValue({
      totalEquity: 100_000,
      perpCollateralAvailable: 500,
    });

    await runCopyEngine();

    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: follow.id,
        reasonCode: 'SCOPE_RWA_ONLY',
        eventKey: expect.stringContaining(':flip-open'),
      }),
    );
    expect(mocks.planTrade).not.toHaveBeenCalled();
  });

  it('processes the close leg of a flip even when account-equity reads fail', async () => {
    const follow = makeFollow('follow-flip-exit');
    mocks.findFollows.mockResolvedValue([follow]);
    mocks.readExecutionConfigs.mockResolvedValue(
      new Map([
        [
          follow.id,
          {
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
        ],
      ]),
    );
    const prevSnap = createLeadSnapshot(
      { BTC: { coin: 'BTC', side: 'long', size: 1, notionalUsd: 90_000, leverage: 5 } },
      Date.now() - 60_000,
    );
    mocks.redisGet.mockResolvedValue(JSON.stringify(prevSnap));
    mocks.getPositions.mockImplementation(async (addr: string) =>
      addr.toLowerCase() === LEAD_ADDR
        ? [
            {
              coin: 'BTC',
              side: 'short',
              size: '-1',
              entryPx: '90000',
              positionValue: '90000',
              leverage: { type: 'cross', value: 5 },
            },
          ]
        : [],
    );
    mocks.getAccountSummary.mockRejectedValue(new Error('summary unavailable'));

    await runCopyEngine();

    expect(mocks.recordSkippedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: follow.id,
        eventKey: expect.stringContaining(':flip-close'),
        triggerType: 'close',
      }),
    );
    expect(mocks.planTrade).not.toHaveBeenCalled();
  });

  it('does NOT mark fresh-sync completed when follower getAccountSummary fails transiently', async () => {
    const follow = makeFollow('follow-fresh');
    mocks.findFollows.mockResolvedValue([follow]);
    mocks.readExecutionConfigs.mockResolvedValue(
      new Map([
        [
          follow.id,
          {
            sizingMode: 'proportional',
            fixedOrderUsd: null,
            maxOpenPositions: 5,
            syncFreshPositions: true,
            freshSyncedAt: null,
            assetScope: 'all',
          },
        ],
      ]),
    );
    mocks.redisGet.mockResolvedValue(null);
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'xyz:NVDA',
        side: 'long',
        size: '10',
        entryPx: '130',
        positionValue: '1310', // < 3% drift -> eligible fresh candidate
        unrealizedPnl: '10',
        returnOnEquity: '0.05',
        liquidationPx: '100',
        marginUsed: '260',
        maxLeverage: 10,
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '0', sinceOpen: '0' },
      },
    ]);
    mocks.getAccountSummary.mockImplementation(async (addr: string) => {
      if (addr.toLowerCase() === LEAD_ADDR) {
        return { totalEquity: 50_000, perpCollateralAvailable: 50_000 };
      }
      throw new Error('503 Service Unavailable');
    });

    await runCopyEngine();

    expect(mocks.markFollowFreshSynced).not.toHaveBeenCalled();
    expect(mocks.recordSkippedCopyTrade).not.toHaveBeenCalled();
  });

  it('enforceContinuousStopLoss records failure, sets needsReconciliation, notifies user, and applies 15m cooldown', async () => {
    const follow = makeFollow('follow-sl');
    const okRows = [
      {
        id: 'open-trade-1',
        followId: follow.id,
        coin: 'ETH',
        side: 'long',
        triggerType: 'open',
        filledSizeCoin: '1',
        triggeredAt: new Date('2026-12-05T00:00:00Z'),
      },
    ];
    mocks.findCopyTrades.mockResolvedValue(okRows);
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'ETH',
        side: 'long',
        size: '1',
        entryPx: '3000',
        positionValue: '2700', // -10% drawdown >= 5% stopLossPct
        unrealizedPnl: '-300',
        returnOnEquity: '-0.5',
        liquidationPx: '2400',
        marginUsed: '600',
        maxLeverage: 25,
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '0', sinceOpen: '0' },
      },
    ]);
    const closePlan = {
      id: 'sl-plan',
      network: 'mainnet',
      intent: 'close',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      status: 'pending',
      blocked: false,
      warnings: [],
      input: { address: USER_ADDR, coin: 'ETH', side: 'sell', leverage: 5 },
      coinMeta: { coin: 'ETH', assetIndex: 1, szDecimals: 4, maxLeverage: 25 },
      derived: { entryPx: 2700, side: 'long', sizeCoin: 1, sizeUsd: 2700, leverage: 5 },
      actions: [],
    };
    mocks.planClosePosition.mockResolvedValue(closePlan);
    mocks.prepareTradeExecution.mockResolvedValue({
      id: 'exec-sl-1',
      status: 'prepared',
      request: { plan: closePlan },
    });
    mocks.claimTradeExecution.mockResolvedValue(true);
    mocks.executePlan.mockRejectedValue(new ExecutorError('ORDER_FAILED', 'Agent wallet expired'));

    const recordedKeys = new Set<string>();
    mocks.findCopyTrade.mockImplementation(async ({ where }: { where: { eventKey: string } }) =>
      recordedKeys.has(where.eventKey) ? { id: 'existing-sl-fail' } : null,
    );
    mocks.recordFailedCopyTrade.mockImplementation(async (args: { eventKey: string }) => {
      recordedKeys.add(args.eventKey);
    });

    await enforceContinuousStopLoss([follow as never]);

    expect(mocks.failTradeExecution).toHaveBeenCalledWith('exec-sl-1', {
      code: 'SL_CLOSE_FAILED',
      message: 'Agent wallet expired',
      needsReconciliation: true,
    });
    expect(mocks.recordFailedCopyTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        followId: follow.id,
        reasonCode: 'SL_CLOSE_FAILED',
        executionId: 'exec-sl-1',
      }),
    );
    expect(mocks.notifyCopyTradeFailed).toHaveBeenCalledTimes(1);

    // Immediate next tick within the same 15-minute cooldown bucket must NOT spam retries
    mocks.executePlan.mockClear();
    await enforceContinuousStopLoss([follow as never]);
    expect(mocks.executePlan).not.toHaveBeenCalled();
  });

  it('ws-mirror liveness watchdog terminates silent half-open WebSockets and reconnects', async () => {
    vi.useFakeTimers();
    mocks.findFollows.mockResolvedValue([]);

    class FakeWebSocket {
      static OPEN = 1;
      static CLOSED = 3;
      static instances: FakeWebSocket[] = [];
      readyState = 1;
      sent: string[] = [];
      closed = false;
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      constructor(_url: string) {
        FakeWebSocket.instances.push(this);
      }
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.closed = true;
        this.readyState = 3;
      }
      emit(type: string, ev: unknown = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(ev);
      }
    }

    vi.stubGlobal('WebSocket', FakeWebSocket);
    startWsMirror();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const firstSocket = FakeWebSocket.instances[0]!;
    firstSocket.emit('open');
    expect(getWsMirrorStatus().connected).toBe(true);
    expect(getWsMirrorStatus().latencyMode).toBe('realtime_ws');

    // Advance 25s -> ping sent, no pong arrives -> advance 10s -> watchdog terminates dead socket
    await vi.advanceTimersByTimeAsync(25_000);
    expect(firstSocket.sent.some((s) => s.includes('"method":"ping"'))).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(firstSocket.closed).toBe(true);
    expect(getWsMirrorStatus().connected).toBe(false);
    expect(getWsMirrorStatus().latencyMode).toBe('polling');

    // Backoff reconnect spawns a fresh WebSocket instance
    await vi.advanceTimersByTimeAsync(1_600);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});
