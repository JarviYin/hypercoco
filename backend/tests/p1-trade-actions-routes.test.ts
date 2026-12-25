import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ADDR = '0x1111111111111111111111111111111111111111';

const mocks = vi.hoisted(() => ({
  env: {
    EXECUTOR_MODE: 'live' as 'live' | 'simulated',
    HL_MAINNET: true,
    HYPERCOCO_BUILDER_ADDRESS: '0x2222222222222222222222222222222222222222',
    HYPERCOCO_BUILDER_FEE_BPS: 4,
    INVITEE_FEE_DISCOUNT: 0.2,
    GEOBLOCK_ENABLED: false,
  },
  findUser: vi.fn(),
  order: vi.fn(),
  cancel: vi.fn(),
  maxBuilderFeeForHyperCoco: vi.fn(),
  markBuilderApproved: vi.fn(),
  getLiveReadiness: vi.fn(),
  readinessBlockers: vi.fn(),
  prepareManualExecution: vi.fn(),
  claimManualExecution: vi.fn(),
  completeManualExecution: vi.fn(),
  failManualExecution: vi.fn(),
  getOpenOrders: vi.fn(),
  getPositions: vi.fn(),
  getCoinMeta: vi.fn(),
}));

vi.mock('../src/leads/lead-profiles.js', () => ({ getPartnerRebateRate: async () => 0.5 }));
vi.mock('../src/lib/env.js', () => ({ env: mocks.env }));
vi.mock('../src/lib/geoblock.js', () => ({ geoblockTrading: vi.fn(async () => {}) }));
vi.mock('../src/auth/middleware.js', () => ({
  requireAuth: vi.fn(async (req: { user?: unknown }) => {
    req.user = { sub: USER_ADDR };
  }),
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: { user: { findUnique: mocks.findUser } },
}));
vi.mock('../src/live-agent/agent-key.js', () => ({
  loadAndUpgradeAgentKey: vi.fn(async () => `0x${'a'.repeat(64)}`),
}));
vi.mock('../src/hyperliquid/exchange.js', () => ({
  exchangeFor: () => ({
    order: mocks.order,
    cancel: mocks.cancel,
  }),
}));
vi.mock('../src/hyperliquid/info.js', () => ({
  maxBuilderFeeForHyperCoco: mocks.maxBuilderFeeForHyperCoco,
}));
vi.mock('../src/onboarding/builder.js', () => ({
  markBuilderApproved: mocks.markBuilderApproved,
}));
vi.mock('../src/live-agent/readiness.js', () => ({
  getLiveReadiness: mocks.getLiveReadiness,
  readinessBlockers: mocks.readinessBlockers,
  describeReadinessBlockers: () => '',
}));
vi.mock('../src/live-agent/manual-execution.js', async () => {
  const actual = await vi.importActual<typeof import('../src/live-agent/manual-execution.js')>(
    '../src/live-agent/manual-execution.js',
  );
  return {
    ...actual,
    prepareManualExecution: mocks.prepareManualExecution,
    claimManualExecution: mocks.claimManualExecution,
    completeManualExecution: mocks.completeManualExecution,
    failManualExecution: mocks.failManualExecution,
  };
});
vi.mock('../src/hyperliquid/account.js', () => ({
  getOpenOrders: mocks.getOpenOrders,
  getPositions: mocks.getPositions,
}));
vi.mock('../src/hyperliquid/trading-client.js', () => ({
  HlTradingClient: class {
    getCoinMeta = mocks.getCoinMeta;
  },
}));
vi.mock('../src/lib/retry.js', () => ({
  withRetry429: <T>(fn: () => Promise<T>) => fn(),
}));

import { tradeActionRoutes } from '../src/api/trade-actions.js';

async function buildApp() {
  const app = Fastify();
  await app.register(tradeActionRoutes);
  await app.ready();
  return app;
}

describe('P1-5 trade-actions routes: cancel error check, builder fee threshold & orphan trigger cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLiveReadiness.mockResolvedValue({ canConfirm: true });
    mocks.readinessBlockers.mockReturnValue([]);
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'enc-key',
      builderApproved: true,
    });
    mocks.claimManualExecution.mockResolvedValue(true);
    mocks.completeManualExecution.mockResolvedValue(undefined);
    mocks.failManualExecution.mockResolvedValue(undefined);
    mocks.getOpenOrders.mockResolvedValue([]);
    mocks.getPositions.mockResolvedValue([]);
  });

  it('blocks stale and missing expected accounts before loading an agent', async () => {
    const app = await buildApp();
    for (const account of ['', '0x2222222222222222222222222222222222222222']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/trading/order',
        headers: { 'x-hypercoco-account': account },
        payload: {},
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('ACCOUNT_MISMATCH');
    }
    expect(mocks.findUser).not.toHaveBeenCalled();
    expect(mocks.order).not.toHaveBeenCalled();
    await app.close();
  });

  it('matches manual preview, policy snapshot and exchange fee for referred accounts', async () => {
    const app = await buildApp();
    const orders = [{ a: 1, b: true, r: false, p: '100', s: '1', t: { limit: { tif: 'Ioc' } } }];
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'mock',
      builderApproved: true,
      builderMaxFeeBps: 4,
      referredBy: 'ref',
    });
    mocks.prepareManualExecution.mockResolvedValue({
      execution: { id: 'order-1' },
      orders,
      replayed: false,
    });
    mocks.order.mockResolvedValue({
      status: 'ok',
      response: { data: { statuses: [{ filled: { oid: 18 } }] } },
    });
    const send = (rate: string) =>
      app.inject({
        method: 'POST',
        url: '/api/trading/order',
        headers: { 'x-hypercoco-account': USER_ADDR, 'x-hypercoco-fee-tenths': rate },
        payload: { orders, grouping: 'na', idempotencyKey: 'referral-preview-order' },
      });
    expect((await send('40')).statusCode).toBe(409);
    expect(mocks.order).not.toHaveBeenCalled();
    expect((await send('32')).statusCode).toBe(200);
    expect(mocks.order.mock.calls[0][0].builder.f).toBe(32);
    expect(mocks.prepareManualExecution.mock.calls[0][0].feePolicy).toMatchObject({
      baseTenths: 40,
      chargedTenths: 32,
      rebateRate: 0.5,
    });
    await app.close();
  });

  it('surfaces HL statuses[].error on POST /api/trading/cancel instead of returning false 200 ok', async () => {
    mocks.cancel.mockResolvedValue({
      status: 'ok',
      response: {
        type: 'cancel',
        data: {
          statuses: [{ error: 'Order was never placed, already canceled, or filled.' }],
        },
      },
    });
    const app = await buildApp();
    const res = await app.inject({
      headers: { 'x-hypercoco-account': USER_ADDR },
      method: 'POST',
      url: '/api/trading/cancel',
      payload: { cancels: [{ a: 0, o: 99999 }] },
    });
    await app.close();

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({
      error: 'ACTION_FAILED',
      message: expect.stringContaining('already canceled'),
    });
  });

  it('rejects stale 1bps builder fee approval when HYPERCOCO_BUILDER_FEE_BPS is 4 (40 tenths-bps)', async () => {
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'enc-key',
      builderApproved: false,
    });
    // Old 1bps approval = 10 tenths-bps (< 40 required)
    mocks.maxBuilderFeeForHyperCoco.mockResolvedValue(10);

    const app = await buildApp();
    const res = await app.inject({
      headers: { 'x-hypercoco-account': USER_ADDR },
      method: 'POST',
      url: '/api/trading/order',
      payload: {
        orders: [
          {
            a: 0,
            b: true,
            p: '95000',
            s: '0.01',
            r: false,
            t: { limit: { tif: 'Ioc' } },
          },
        ],
        grouping: 'na',
        idempotencyKey: 'open-order-builder-check-1',
      },
    });
    await app.close();

    expect(res.statusCode).toBe(412);
    expect(res.json()).toMatchObject({ error: 'BUILDER_NOT_APPROVED' });
    expect(mocks.markBuilderApproved).not.toHaveBeenCalled();
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it('best-effort cancels orphaned reduceOnly trigger orders after a manual full close leaves coin flat', async () => {
    const closeOrders = [
      {
        a: 110001,
        b: false,
        p: '125',
        s: '10',
        r: true,
        t: { limit: { tif: 'Ioc' as const } },
      },
    ];
    mocks.prepareManualExecution.mockResolvedValue({
      execution: { id: 'exec-close-1', status: 'prepared' },
      replayed: false,
      orders: closeOrders,
    });
    mocks.order.mockResolvedValue({
      status: 'ok',
      response: { data: { statuses: [{ filled: { totalSz: '10', avgPx: '128', oid: 500 } }] } },
    });
    // Post-close live positions: xyz:NVDA is completely flat, BTC still open!
    mocks.getPositions.mockResolvedValue([
      { coin: 'BTC', side: 'long', size: '0.1', positionValue: '9500' },
    ]);
    // Open orders include an orphan SL on xyz:NVDA AND a live SL on BTC (must NOT cancel BTC!)
    mocks.getOpenOrders.mockResolvedValue([
      { coin: 'xyz:NVDA', oid: 888, reduceOnly: true, isTrigger: true },
      { coin: 'BTC', oid: 999, reduceOnly: true, isTrigger: true },
    ]);
    mocks.getCoinMeta.mockImplementation(async (coin: string) => ({
      coin,
      assetIndex: coin === 'xyz:NVDA' ? 110001 : 0,
    }));
    mocks.cancel.mockResolvedValue({ status: 'ok', response: { data: { statuses: ['success'] } } });

    const app = await buildApp();
    const res = await app.inject({
      headers: { 'x-hypercoco-account': USER_ADDR },
      method: 'POST',
      url: '/api/trading/order',
      payload: {
        orders: closeOrders,
        grouping: 'na',
        idempotencyKey: 'close-nvda-full-1',
      },
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    expect(mocks.cancel).toHaveBeenCalledWith({
      cancels: [{ a: 110001, o: 888 }],
    });
  });

  it('re-checks on-chain builder fee and rejects stale 1bps DB row even when builderApproved is true', async () => {
    mocks.findUser.mockResolvedValue({
      id: 'user-1',
      agentApprovedAt: new Date(),
      agentKmsKeyId: 'enc-key',
      builderApproved: true,
      builderMaxFeeBps: 1, // legacy 1bps approval (< 4bps required)
    });
    mocks.maxBuilderFeeForHyperCoco.mockResolvedValue(10); // 1bps on-chain

    const app = await buildApp();
    const res = await app.inject({
      headers: { 'x-hypercoco-account': USER_ADDR },
      method: 'POST',
      url: '/api/trading/order',
      payload: {
        orders: [
          {
            a: 0,
            b: true,
            p: '95000',
            s: '0.01',
            r: false,
            t: { limit: { tif: 'Ioc' } },
          },
        ],
        grouping: 'na',
        idempotencyKey: 'open-order-stale-1bps-1',
      },
    });
    await app.close();

    expect(res.statusCode).toBe(412);
    expect(res.json()).toMatchObject({ error: 'BUILDER_NOT_APPROVED' });
    expect(mocks.maxBuilderFeeForHyperCoco).toHaveBeenCalledTimes(1);
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it('NEVER cancels resting TP/SL triggers after a partial reduce-only close leaves open exposure', async () => {
    const partialClose = [
      {
        a: 110001,
        b: false,
        p: '125',
        s: '5',
        r: true,
        t: { limit: { tif: 'Ioc' as const } },
      },
    ];
    mocks.prepareManualExecution.mockResolvedValue({
      execution: { id: 'exec-partial-1', status: 'prepared' },
      replayed: false,
      orders: partialClose,
    });
    mocks.order.mockResolvedValue({
      status: 'ok',
      response: { data: { statuses: [{ filled: { totalSz: '5', avgPx: '128', oid: 501 } }] } },
    });
    // Position is STILL open (5 remaining) -> resting SL MUST NOT be cancelled!
    mocks.getPositions.mockResolvedValue([
      { coin: 'xyz:NVDA', side: 'long', size: '5', positionValue: '640' },
    ]);
    mocks.getOpenOrders.mockResolvedValue([
      { coin: 'xyz:NVDA', oid: 888, reduceOnly: true, isTrigger: true },
    ]);

    const app = await buildApp();
    const res = await app.inject({
      headers: { 'x-hypercoco-account': USER_ADDR },
      method: 'POST',
      url: '/api/trading/order',
      payload: {
        orders: partialClose,
        grouping: 'na',
        idempotencyKey: 'close-nvda-partial-1',
      },
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    expect(mocks.cancel).not.toHaveBeenCalled();
  });
});
