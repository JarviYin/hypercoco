import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  eval: vi.fn(),
  findMany: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
  parseEventLogs: vi.fn(),
  getChainId: vi.fn(),
  getBlockNumber: vi.fn(),
}));

vi.mock('../src/lib/env.js', () => ({
  env: {
    HL_MAINNET: true,
    REBATE_PAYER_ADDRESS: `0x${'p'.repeat(40)}`,
    REBATE_RPC_URL: 'http://test.invalid',
  },
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: { rebate: { findMany: mocks.findMany }, $transaction: mocks.transaction },
}));
vi.mock('../src/lib/redis.js', () => ({
  redis: { get: mocks.get, set: mocks.set, eval: mocks.eval },
}));
vi.mock('viem', () => ({
  createPublicClient: () => ({
    getChainId: mocks.getChainId,
    getBlockNumber: mocks.getBlockNumber,
  }),
  http: vi.fn(),
  parseEventLogs: mocks.parseEventLogs,
  erc20Abi: {},
}));
vi.mock('viem/chains', () => ({ arbitrum: {} }));

import {
  PayoutError,
  freezePayout,
  settleBatch,
  verifyPayoutReceipt,
} from '../src/workers/rebate-payout.js';

const REFERRER = `0x${'r'.repeat(40)}`;
const PAYER = `0x${'p'.repeat(40)}`;
const USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
const batch = {
  batchId: '11111111-1111-4111-8111-111111111111',
  referrer: REFERRER,
  payer: PAYER,
  token: USDC,
  chainId: 42161,
  afterBlock: '10',
  amountUsd: '1.000000',
  ids: ['a', 'b'],
};
const due = [
  { id: 'a', rebateUsd: new Prisma.Decimal('0.4') },
  { id: 'b', rebateUsd: new Prisma.Decimal('0.6') },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getChainId.mockResolvedValue(42161);
  mocks.getBlockNumber.mockResolvedValue(10n);
  mocks.set.mockResolvedValue('OK');
  mocks.eval.mockResolvedValue(1);
  mocks.parseEventLogs.mockReturnValue([
    { address: USDC, args: { from: PAYER, to: REFERRER, value: 1000000n } },
  ]);
  mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) =>
    callback({
      rebate: {
        findFirst: mocks.findFirst,
        findMany: mocks.findMany,
        updateMany: mocks.updateMany,
      },
    }),
  );
});

describe('rebate payout batches', () => {
  it('discards a paid cached manifest and freezes only currently due rows', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify(batch)).mockResolvedValueOnce(null);
    mocks.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce(due);
    const frozen = await freezePayout(REFERRER);
    expect(mocks.eval).toHaveBeenCalled();
    expect(frozen.ids).toEqual(['a', 'b']);
  });

  it('does not reuse a cached manifest when one of its rows was paid concurrently', async () => {
    mocks.get.mockResolvedValue(JSON.stringify(batch));
    mocks.findMany.mockResolvedValue([{ id: 'a', rebateUsd: new Prisma.Decimal('0.4') }]);
    mocks.eval.mockResolvedValue(0);
    await expect(freezePayout(REFERRER)).rejects.toThrow('StaleBatchCleanupFailed');
  });

  it('accepts a duplicate registration only for the exact already-paid manifest', async () => {
    mocks.findFirst.mockResolvedValue({ id: 'a' });
    mocks.findMany.mockResolvedValue(
      due.map((row) => ({ ...row, paidAt: new Date(), paidTxHash: '0xabc' })),
    );
    await expect(settleBatch(batch, '0xAbC')).resolves.toMatchObject({ ok: true, rowsPaid: 2 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a receipt reused by a different batch or a changed due set', async () => {
    mocks.findFirst.mockResolvedValue({ id: 'other' });
    mocks.findMany.mockResolvedValue([{ ...due[0], paidAt: new Date(), paidTxHash: '0xabc' }]);
    await expect(settleBatch(batch, '0xabc')).rejects.toThrow('ReceiptAlreadyUsed');

    mocks.findFirst.mockResolvedValue(null);
    mocks.findMany.mockResolvedValue([{ id: 'a', rebateUsd: new Prisma.Decimal('0.4') }]);
    await expect(settleBatch(batch, '0xdef')).rejects.toThrow('BatchChanged');
  });

  it('requires final canonical USDC transfer to the exact recipient and amount', () => {
    const receipt = { status: 'success', blockNumber: 12n, logs: [] } as never;
    expect(() => verifyPayoutReceipt(batch, receipt, 11n)).toThrow('ReceiptNotFinal');

    mocks.parseEventLogs.mockReturnValue([
      { address: USDC, args: { from: PAYER, to: `0x${'x'.repeat(40)}`, value: 1000000n } },
    ]);
    expect(() => verifyPayoutReceipt(batch, receipt, 12n)).toThrow('PaymentMismatch');
    mocks.parseEventLogs.mockReturnValue([
      {
        address: '0x0000000000000000000000000000000000000000',
        args: { from: PAYER, to: REFERRER, value: 1000000n },
      },
    ]);
    expect(() => verifyPayoutReceipt(batch, receipt, 12n)).toThrow('PaymentMismatch');
    mocks.parseEventLogs.mockReturnValue([
      { address: USDC, args: { from: PAYER, to: REFERRER, value: 999999n } },
    ]);
    expect(() => verifyPayoutReceipt(batch, receipt, 12n)).toThrow('PaymentMismatch');
  });
});
