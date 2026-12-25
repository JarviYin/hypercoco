import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUsers: vi.fn(),
  findLastRebate: vi.fn(),
  createManyRebates: vi.fn(),
  fetchAllFills: vi.fn(),
  getPartnerRebateRate: vi.fn(async () => 0.5),
}));

vi.mock('../src/leads/lead-profiles.js', () => ({
  getPartnerRebateRate: mocks.getPartnerRebateRate,
}));

vi.mock('../src/hyperliquid/account-client.js', () => ({
  HlAccountClient: class {},
}));

vi.mock('../src/lib/db.js', () => ({
  prisma: {
    user: { findMany: mocks.findUsers },
    rebate: {
      findFirst: mocks.findLastRebate,
      createMany: mocks.createManyRebates,
    },
  },
}));

vi.mock('../src/lib/env.js', () => ({
  env: { INVITEE_FEE_DISCOUNT: 0.2 },
}));

vi.mock('../src/lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../src/workers/fill-sync.js', () => ({
  fetchAllFills: mocks.fetchAllFills,
}));

import { runRebateSync } from '../src/workers/rebate-sync.js';

describe('runRebateSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUsers.mockResolvedValue([
      {
        address: '0x0000000000000000000000000000000000000001',
        referredBy: '0x0000000000000000000000000000000000000002',
        referredAt: new Date(1000),
      },
    ]);
    mocks.findLastRebate.mockResolvedValue({ filledAt: new Date(2000) });
    mocks.fetchAllFills.mockResolvedValue([
      { tid: 7, coin: 'BTC', builderFee: '0.8', time: 2000 },
      { tid: 8, coin: 'ETH', builderFee: '0', time: 2001 },
    ]);
    mocks.createManyRebates.mockResolvedValue({ count: 0 });
  });

  it('uses one skip-duplicates batch for an inclusive cursor replay', async () => {
    await expect(runRebateSync()).resolves.toEqual({ referees: 1, created: 0 });

    expect(mocks.fetchAllFills).toHaveBeenCalledWith(
      expect.anything(),
      '0x0000000000000000000000000000000000000001',
      2000,
    );
    expect(mocks.createManyRebates).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          fillTid: '7',
          builderFeeUsd: 0.8,
          rebateUsd: 0.5,
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('uses admin-configured partner rebate rate when accruing rebates', async () => {
    mocks.getPartnerRebateRate.mockResolvedValueOnce(0.7);
    await expect(runRebateSync()).resolves.toEqual({ referees: 1, created: 0 });
    expect(mocks.createManyRebates).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          fillTid: '7',
          builderFeeUsd: 0.8,
          rebateUsd: 0.7,
        }),
      ],
      skipDuplicates: true,
    });
  });
});
