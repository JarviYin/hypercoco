import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn(async () => []) }));

vi.mock('../src/lib/db.js', () => ({
  prisma: {
    tradeExecution: { findMany },
  },
}));

import { clearRuntimeHealth, getRuntimeHealth } from '../src/lib/runtime-health.js';
import { runTradeExecutionReconciliation } from '../src/workers/trade-execution-reconcile.js';

describe('trade execution reconciliation worker', () => {
  beforeEach(() => {
    findMany.mockClear();
    clearRuntimeHealth();
  });

  it('records a healthy heartbeat even when there is no pending execution', async () => {
    await expect(runTradeExecutionReconciliation()).resolves.toEqual({
      inspected: 0,
      resolved: 0,
      unresolved: 0,
    });
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(getRuntimeHealth('trade-execution-reconcile')?.status).toBe('healthy');
  });
});
