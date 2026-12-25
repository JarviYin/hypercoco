import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUsers: vi.fn(),
  findLastRebate: vi.fn(),
  createManyRebates: vi.fn(),
  fetchAllFills: vi.fn(),
  executions: vi.fn(),
}));

vi.mock('../src/hyperliquid/account-client.js', () => ({
  HlAccountClient: class {},
}));

vi.mock('../src/lib/db.js', () => ({
  prisma: {
    user: { findMany: mocks.findUsers },
    tradeExecution: { findMany: mocks.executions },
    rebate: {
      findFirst: mocks.findLastRebate,
      createMany: mocks.createManyRebates,
    },
  },
}));

vi.mock('../src/lib/env.js', () => ({
  env: {
    HL_MAINNET: true,
    HYPERCOCO_BUILDER_ADDRESS: '0x3333333333333333333333333333333333333333',
    INVITEE_FEE_DISCOUNT: 0.3,
  },
}));

vi.mock('../src/lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../src/workers/fill-sync.js', () => ({
  fetchAllFills: mocks.fetchAllFills,
}));

import { runRebateSync } from '../src/workers/rebate-sync.js';

const policy = {
  builder: '0x3333333333333333333333333333333333333333',
  baseTenths: 40,
  chargedTenths: 32,
  rebateRate: 0.5,
  referrer: '0x0000000000000000000000000000000000000002',
};
function order(rebateRate = 0.5) {
  return {
    request: { kind: 'manual_order_v1', network: 'mainnet', feePolicy: { ...policy, rebateRate } },
    response: { response: { data: { statuses: [{ filled: { oid: 707 } }] } } },
  };
}

describe('runRebateSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executions.mockResolvedValue([order()]);
    mocks.findUsers.mockResolvedValue([
      {
        id: 'user-1',
        address: '0x0000000000000000000000000000000000000001',
        referredBy: '0x0000000000000000000000000000000000000002',
        referredAt: new Date(1000),
      },
    ]);
    mocks.findLastRebate.mockResolvedValue({ filledAt: new Date(2000) });
    mocks.fetchAllFills.mockResolvedValue([
      { tid: 7, oid: 707, coin: 'BTC', builderFee: '0.8', time: 2000 },
      { tid: 8, coin: 'ETH', builderFee: '0', time: 2001 },
    ]);
    mocks.createManyRebates.mockResolvedValue({ count: 0 });
  });

  it('uses one skip-duplicates batch for an inclusive cursor replay', async () => {
    await expect(runRebateSync()).resolves.toEqual({ referees: 1, created: 0 });

    expect(mocks.fetchAllFills).toHaveBeenCalledWith(
      expect.anything(),
      '0x0000000000000000000000000000000000000001',
      1000,
    );
    expect(mocks.createManyRebates).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          fillTid: '7',
          builderFeeUsd: '0.8',
          rebateUsd: expect.anything(),
        }),
      ],
      skipDuplicates: true,
    });
    expect(String(mocks.createManyRebates.mock.calls[0][0].data[0].rebateUsd)).toBe('0.5');
  });

  it('uses admin-configured partner rebate rate when accruing rebates', async () => {
    mocks.executions.mockResolvedValueOnce([order(0.7)]);
    await expect(runRebateSync()).resolves.toEqual({ referees: 1, created: 0 });
    expect(mocks.createManyRebates).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          fillTid: '7',
          builderFeeUsd: '0.8',
          rebateUsd: expect.anything(),
        }),
      ],
      skipDuplicates: true,
    });
    expect(String(mocks.createManyRebates.mock.calls[0][0].data[0].rebateUsd)).toBe('0.7');
  });

  it('rejects unowned, historical, wrong network and other-builder fills', async () => {
    const other = order();
    other.request.feePolicy.builder = 'another';
    const testnet = order();
    testnet.request.network = 'testnet';
    mocks.executions.mockResolvedValue([
      other,
      testnet,
      { request: {}, response: order().response },
    ]);
    await runRebateSync();
    expect(mocks.createManyRebates).not.toHaveBeenCalled();
  });

  it('matches fee-bearing copy orders only, excluding other orders in the account', async () => {
    mocks.executions.mockResolvedValue([
      {
        request: {
          network: 'mainnet',
          kind: 'copy_trade_v2',
          metadata: { feePolicy: policy },
          plan: {
            intent: 'open',
            actions: [{ step: 'order', payload: { builder: { b: policy.builder, f: 32 } } }],
          },
        },
        response: { actions: [{ step: 'order', oid: 707 }] },
      },
    ]);
    mocks.fetchAllFills.mockResolvedValue([
      { tid: 7, oid: 707, coin: 'BTC', builderFee: '3.2', time: 2000 },
      { tid: 8, oid: 999, coin: 'BTC', builderFee: '10', time: 2001 },
    ]);
    await runRebateSync();
    const rows = mocks.createManyRebates.mock.calls[0][0].data;
    expect(rows).toHaveLength(1);
    expect(String(rows[0].rebateUsd)).toBe('2');
  });
});
