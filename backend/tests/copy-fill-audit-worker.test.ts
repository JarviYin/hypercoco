import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findMany, updateMany } = vi.hoisted(() => ({
  findMany: vi.fn(async () => []),
  updateMany: vi.fn(async () => ({ count: 1 })),
}));

vi.mock('../src/lib/db.js', () => ({
  prisma: { copyTrade: { findMany, updateMany } },
}));

import { clearRuntimeHealth, getRuntimeHealth } from '../src/lib/runtime-health.js';
import { type CopyAuditInfoClient, runCopyFillAudit } from '../src/workers/copy-fill-audit.js';

describe('copy fill audit worker', () => {
  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([]);
    updateMany.mockReset();
    updateMany.mockResolvedValue({ count: 1 });
    clearRuntimeHealth();
  });

  it('records a healthy heartbeat when there is nothing to reconcile', async () => {
    await expect(runCopyFillAudit()).resolves.toEqual({
      inspected: 0,
      reconciled: 0,
      unresolved: 0,
    });
    expect(getRuntimeHealth('copy-fill-audit')?.status).toBe('healthy');
  });

  it('matches the exact exchange oid and stores authoritative accounting', async () => {
    findMany.mockResolvedValue([
      {
        id: 'copy-1',
        copyOid: '123',
        expectedPrice: '100',
        side: 'long',
        triggerType: 'close',
        triggeredAt: new Date('2026-08-13T00:00:00.000Z'),
        follow: { user: { address: `0x${'a'.repeat(40)}` } },
      },
    ]);
    const client: CopyAuditInfoClient = {
      userFillsByTime: vi.fn(async () => [
        {
          oid: 999,
          px: '1',
          sz: '99',
          fee: '0',
          feeToken: 'USDC',
          closedPnl: '0',
          time: 1,
        },
        {
          oid: 123,
          px: '99',
          sz: '2',
          fee: '0.1',
          feeToken: 'USDC',
          closedPnl: '10',
          time: 2,
        },
      ]),
    };

    await expect(runCopyFillAudit(client)).resolves.toEqual({
      inspected: 1,
      reconciled: 1,
      unresolved: 0,
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'copy-1', fillPrice: null },
      data: expect.objectContaining({
        filledSizeCoin: 2,
        fillPrice: 99,
        feeUsd: 0.1,
        slippageUsd: 2,
        realizedPnlUsd: 10,
        netPnlUsd: 9.9,
      }),
    });
  });
});
