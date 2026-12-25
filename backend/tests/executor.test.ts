import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  order: vi.fn(),
  updateLeverage: vi.fn(),
}));

vi.mock('../src/lib/env.js', () => ({
  env: { EXECUTOR_MODE: 'live', HYPERCOCO_BUILDER_FEE_BPS: 4 },
}));
vi.mock('../src/lib/db.js', () => ({ prisma: { user: { findUnique: mocks.findUnique } } }));
vi.mock('../src/lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../src/lib/retry.js', () => ({ withRetry429: <T>(action: () => Promise<T>) => action() }));
vi.mock('../src/live-agent/agent-key.js', () => ({
  loadAndUpgradeAgentKey: vi.fn(async () => 'key'),
}));
vi.mock('../src/live-agent/readiness.js', () => ({
  getLiveReadiness: vi.fn(async () => ({})),
  readinessBlockers: vi.fn(() => []),
  describeReadinessBlockers: vi.fn(() => ''),
}));
vi.mock('../src/live-agent/request-hash.js', () => ({
  attachPlanCloids: <T>(plan: T) => plan,
  planCloid: () => `0x${'e'.repeat(32)}`,
}));
vi.mock('../src/onboarding/builder.js', () => ({ markBuilderApproved: vi.fn() }));
vi.mock('../src/hyperliquid/exchange.js', () => ({
  exchangeFor: () => ({
    order: mocks.order,
    updateLeverage: mocks.updateLeverage,
    cancel: vi.fn(),
  }),
}));
vi.mock('../src/hyperliquid/fees.js', () => ({
  feePolicy: () => ({
    builder: `0x${'b'.repeat(40)}`,
    baseTenths: 40,
    chargedTenths: 40,
    referrer: null,
  }),
}));
vi.mock('../src/hyperliquid/info.js', () => ({
  fetchCoinReduceOnlyTriggerOids: vi.fn(),
  isPositionFlatOnChain: vi.fn(),
  maxBuilderFeeForHyperCoco: vi.fn(),
  onChainAgentStatus: vi.fn(),
}));
vi.mock('../src/hyperliquid/planner.js', () => ({ roundPxToValid: (price: number) => price }));

import { executePlan } from '../src/hyperliquid/executor.js';

const ADDRESS = `0x${'a'.repeat(40)}`;
const BUILDER = `0x${'b'.repeat(40)}`;

function filled(totalSz: number, oid: number) {
  return { response: { data: { statuses: [{ filled: { totalSz: String(totalSz), oid } }] } } };
}

function plan(input: { intent?: 'open' | 'close'; stop?: boolean; fee?: number } = {}) {
  const intent = input.intent ?? 'open';
  return {
    id: 'plan-1',
    intent,
    input: { address: ADDRESS, coin: 'ETH' },
    coinMeta: { assetIndex: 7, coin: 'ETH', szDecimals: 4, onlyIsolated: false },
    derived: {
      side: 'long',
      entryPx: 100,
      sizeCoin: 1,
      leverage: 5,
      stopLossPx: input.stop === false ? null : 90,
    },
    actions: [
      { step: 'updateLeverage', payload: { asset: 7, isCross: true, leverage: 5 } },
      {
        step: 'order',
        payload: {
          orders: [
            {
              a: 7,
              b: true,
              p: '100',
              s: '1',
              r: intent === 'close',
              t: { limit: { tif: 'Ioc' } },
            },
          ],
          grouping: 'na',
          builder: { b: BUILDER, f: input.fee ?? 40 },
        },
      },
      ...(input.stop === false
        ? []
        : [
            {
              step: 'stopLoss',
              payload: {
                orders: [{ a: 7, b: false, p: '90', s: '1', r: true, t: { trigger: {} } }],
              },
            },
          ]),
    ],
  } as never;
}

beforeEach(() => {
  mocks.findUnique.mockResolvedValue({
    id: 'user-1',
    agentApprovedAt: new Date(),
    agentAddress: null,
    builderApproved: true,
    builderMaxFeeBps: 4,
    referredBy: null,
    agentKmsKeyId: 'encrypted',
  });
  mocks.order.mockReset();
  mocks.updateLeverage.mockReset();
  mocks.updateLeverage.mockResolvedValue({});
});

describe('executor emergency close', () => {
  it('uses actual open fills and retains partial emergency-close evidence', async () => {
    mocks.order
      .mockResolvedValueOnce(filled(0.6, 11))
      .mockRejectedValueOnce(new Error('stop rejected'))
      .mockResolvedValueOnce(filled(0.2, 12));
    await expect(executePlan(plan())).rejects.toMatchObject({
      code: 'STOPLOSS_FAILED',
      exposure: { filledSize: 0.6, oid: 11, closedSize: 0.2, closeOid: 12 },
    });
    expect(mocks.order.mock.calls[1]?.[0].orders[0].s).toBe('0.6');
    expect(mocks.order.mock.calls[2]?.[0].orders[0].s).toBe('0.6');
  });

  it('preserves the reviewed isolated mode and sizes both triggers to the partial fill', async () => {
    const reviewed = plan();
    reviewed.actions[0]!.payload.isCross = false;
    reviewed.derived.takeProfitPx = 110;
    reviewed.actions.push({ ...reviewed.actions[2]!, step: 'takeProfit' });
    const ack = { response: { data: { statuses: [{ resting: { oid: 2 } }] } } };
    mocks.order
      .mockResolvedValueOnce(filled(0.4, 1))
      .mockResolvedValueOnce(ack)
      .mockResolvedValueOnce(ack);
    await executePlan(reviewed);
    expect(mocks.updateLeverage).toHaveBeenCalledWith({ asset: 7, isCross: false, leverage: 5 });
    expect(mocks.order.mock.calls.map(([payload]) => payload.orders[0].s)).toEqual([
      '1',
      '0.4',
      '0.4',
    ]);
  });

  it('never reports a complete emergency exit when the closing status is unknown', async () => {
    mocks.order
      .mockResolvedValueOnce(filled(0.3, 31))
      .mockResolvedValueOnce({ response: { data: { statuses: [{ error: 'rejected' }] } } })
      .mockResolvedValueOnce({ response: { data: { statuses: [] } } });
    await expect(executePlan(plan())).rejects.toMatchObject({
      code: 'STOPLOSS_FAILED',
      exposure: { filledSize: 0.3, oid: 31, closedSize: 0 },
    });
  });

  it('checks for a pause after leverage changes and before the opening order', async () => {
    const stillAuthorized = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(
      executePlan(plan(), { stillAuthorized, persistFill: vi.fn() }),
    ).rejects.toMatchObject({
      code: 'LIVE_READINESS_REQUIRED',
    });
    expect(mocks.updateLeverage).toHaveBeenCalledOnce();
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it('starts the fill checkpoint before placing protection', async () => {
    const persistFill = vi.fn(async () => {});
    mocks.order
      .mockResolvedValueOnce(filled(0.3, 31))
      .mockResolvedValueOnce({ response: { data: { statuses: [{ resting: { oid: 32 } }] } } });
    await executePlan(plan(), { stillAuthorized: async () => true, persistFill });
    expect(persistFill).toHaveBeenCalledWith(0.3, 31);
    expect(persistFill.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.order.mock.invocationCallOrder[1]!,
    );
  });

  it('retains opening evidence when emergency close is rejected', async () => {
    mocks.order
      .mockResolvedValueOnce(filled(0.3, 31))
      .mockRejectedValueOnce(new Error('stop rejected'))
      .mockRejectedValueOnce(new Error('close rejected'));
    await expect(executePlan(plan())).rejects.toMatchObject({
      code: 'STOPLOSS_FAILED',
      exposure: { filledSize: 0.3, oid: 31, closedSize: 0 },
    });
  });

  it('does not update leverage or send stale builder fee for a reduce-only close', async () => {
    mocks.order.mockResolvedValueOnce(filled(1, 41));
    await executePlan(plan({ intent: 'close', stop: false, fee: 10 }));
    expect(mocks.updateLeverage).not.toHaveBeenCalled();
    expect(mocks.order.mock.calls[0]?.[0]).not.toHaveProperty('builder');
  });

  it('rejects an opening plan whose builder fee policy expired', async () => {
    await expect(executePlan(plan({ fee: 32 }))).rejects.toMatchObject({
      code: 'BUILDER_FEE_POLICY_MISMATCH',
    });
    expect(mocks.updateLeverage).not.toHaveBeenCalled();
    expect(mocks.order).not.toHaveBeenCalled();
  });
});
