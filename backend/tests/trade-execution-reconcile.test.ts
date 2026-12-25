import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { env } from '../src/lib/env.js';
import {
  type ReconciliationCandidate,
  type ReconciliationInfoClient,
  inspectTradeExecution,
} from '../src/workers/trade-execution-reconcile.js';

const ADDRESS = `0x${'a'.repeat(40)}`;
const OPEN_CLOID = `0x${'1'.repeat(32)}`;
const STOP_CLOID = `0x${'2'.repeat(32)}`;
const NOW = 1_700_000_120_000;

function candidate(overrides: Partial<ReconciliationCandidate> = {}): ReconciliationCandidate {
  const network = env.HL_MAINNET ? 'mainnet' : 'testnet';
  return {
    id: 'execution-1',
    status: 'submitting',
    cloid: OPEN_CLOID,
    request: {
      network,
      plan: {
        actions: [
          { step: 'order', payload: { orders: [{ c: OPEN_CLOID }] } },
          { step: 'stopLoss', payload: { orders: [{ c: STOP_CLOID }] } },
        ],
      },
    } as Prisma.JsonValue,
    response: null,
    submittedAt: new Date(NOW - 30_000),
    createdAt: new Date(NOW - 60_000),
    address: ADDRESS,
    ...overrides,
  };
}

function client(input: {
  opening?: 'unknown' | 'open' | 'filled' | 'canceled';
  stop?: 'unknown' | 'open' | 'filled';
  fills?: Array<{ oid: number; cloid?: string; px: string; sz: string; time: number; tid: number }>;
}): ReconciliationInfoClient & {
  orderStatus: ReturnType<typeof vi.fn>;
  userFillsByTime: ReturnType<typeof vi.fn>;
} {
  const orderStatus = vi.fn(async ({ oid }: { oid: number | string }) => {
    const isStop = oid === STOP_CLOID;
    const status = isStop ? (input.stop ?? 'unknown') : (input.opening ?? 'unknown');
    if (status === 'unknown') return { status: 'unknownOid' as const };
    return {
      status: 'order' as const,
      order: {
        status,
        statusTimestamp: NOW - 20_000,
        order: { oid: isStop ? 22 : 11, cloid: String(oid) },
      },
    };
  });
  const userFillsByTime = vi.fn(async () => input.fills ?? []);
  return { orderStatus, userFillsByTime } as unknown as ReconciliationInfoClient & {
    orderStatus: ReturnType<typeof vi.fn>;
    userFillsByTime: ReturnType<typeof vi.fn>;
  };
}

describe('TradeExecution reconciliation', () => {
  it('never retries when the deterministic cloid is not yet found', async () => {
    const info = client({ opening: 'unknown' });
    const result = await inspectTradeExecution(candidate(), info, NOW);
    expect(result.status).toBe('needs_reconciliation');
    expect(info.orderStatus).toHaveBeenCalledTimes(1);
    expect(info.userFillsByTime).not.toHaveBeenCalled();
    expect(JSON.stringify(result.response)).toContain('"retriedOrder":false');
  });

  it('marks a fill complete only after the deterministic stop is visible', async () => {
    const info = client({
      opening: 'filled',
      stop: 'open',
      fills: [
        { oid: 11, cloid: OPEN_CLOID, px: '100', sz: '0.1', time: NOW - 25_000, tid: 1 },
        { oid: 11, cloid: OPEN_CLOID, px: '102', sz: '0.1', time: NOW - 24_000, tid: 2 },
      ],
    });
    const result = await inspectTradeExecution(candidate(), info, NOW);
    expect(result.status).toBe('filled');
    expect(result.filledAt?.getTime()).toBe(NOW - 24_000);
    expect(JSON.stringify(result.response)).toContain('"avgFillPrice":101');
    expect(info.orderStatus).toHaveBeenCalledWith({ user: ADDRESS, oid: OPEN_CLOID });
    expect(info.orderStatus).toHaveBeenCalledWith({ user: ADDRESS, oid: STOP_CLOID });
  });

  it('marks a standalone manual fill complete without inventing a stop requirement', async () => {
    const info = client({
      opening: 'filled',
      fills: [{ oid: 11, cloid: OPEN_CLOID, px: '101', sz: '0.2', time: NOW - 24_000, tid: 3 }],
    });
    const result = await inspectTradeExecution(
      candidate({
        status: 'accepted',
        request: {
          kind: 'manual_order_v1',
          network: env.HL_MAINNET ? 'mainnet' : 'testnet',
          orders: [{ a: 7, b: true, p: '101', s: '0.2', r: false, c: OPEN_CLOID }],
        } as Prisma.JsonValue,
      }),
      info,
      NOW,
    );
    expect(result.status).toBe('filled');
    expect(result.alert).toBeNull();
    expect(JSON.stringify(result.response)).toContain('MANUAL_ORDER_FILLED');
    expect(info.orderStatus).toHaveBeenCalledTimes(1);
  });

  it('rechecks children after an open manual order fills and across review passes', async () => {
    const initial = candidate({
      status: 'manual_review_required',
      request: {
        kind: 'manual_order_v1',
        network: env.HL_MAINNET ? 'mainnet' : 'testnet',
        orders: [
          { a: 7, b: true, p: '101', s: '0.2', r: false, c: OPEN_CLOID },
          { a: 7, b: false, p: '95', s: '0.2', r: true, c: STOP_CLOID },
        ],
      } as Prisma.JsonValue,
    });
    const pending = await inspectTradeExecution(initial, client({ opening: 'open' }), NOW);
    expect(pending.status).toBe('accepted');
    const info = client({ opening: 'filled' });
    const result = await inspectTradeExecution(
      candidate({
        ...initial,
        status: pending.status,
        response: JSON.parse(JSON.stringify(pending.response)),
      }),
      info,
      NOW + 1000,
    );
    expect(result.status).toBe('manual_review_required');
    expect(result.alert).toContain('1 child order');
    expect(JSON.stringify(result.response)).toContain('"retriedOrder":false');
    const again = await inspectTradeExecution(
      candidate({
        ...initial,
        status: result.status,
        response: JSON.parse(JSON.stringify(result.response)),
      }),
      info,
      NOW + 2000,
    );
    expect(again.status).toBe('manual_review_required');
    expect(info.orderStatus).toHaveBeenCalledTimes(4);
  });

  it('resolves an uncertain manual batch only after every child order is verified', async () => {
    const info = client({ opening: 'filled', stop: 'open' });
    const result = await inspectTradeExecution(
      candidate({
        status: 'manual_review_required',
        request: {
          kind: 'manual_order_v1',
          network: env.HL_MAINNET ? 'mainnet' : 'testnet',
          orders: [
            { a: 7, b: true, p: '101', s: '0.2', r: false, c: OPEN_CLOID },
            { a: 7, b: false, p: '95', s: '0.2', r: true, c: STOP_CLOID },
          ],
        } as Prisma.JsonValue,
      }),
      info,
      NOW,
    );
    expect(result.status).toBe('filled');
    expect(result.alert).toBeNull();
    expect(JSON.stringify(result.response)).toContain('MANUAL_BATCH_ALL_CHILD_ORDERS_VERIFIED');
    expect(info.orderStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps a filled opening in reconciliation and raises an alert when stop is absent', async () => {
    const info = client({ opening: 'filled', stop: 'unknown' });
    const result = await inspectTradeExecution(candidate(), info, NOW);
    expect(result.status).toBe('needs_reconciliation');
    expect(result.alert).toContain('opening filled');
    expect(result.alert).toContain('worker did not resend any order');
  });

  it('keeps a copy with a partially closed stop-loss incident unresolved instead of restoring gross fills', async () => {
    const info = client({ opening: 'filled', stop: 'unknown' });
    const result = await inspectTradeExecution(
      candidate({
        status: 'needs_reconciliation',
        request: {
          kind: 'copy_trade_v2',
          network: env.HL_MAINNET ? 'mainnet' : 'testnet',
          plan: {
            intent: 'open',
            actions: [
              { step: 'order', payload: { orders: [{ c: OPEN_CLOID }] } },
              { step: 'stopLoss', payload: { orders: [{ c: STOP_CLOID }] } },
            ],
          },
        } as Prisma.JsonValue,
        response: {
          error: 'STOPLOSS_FAILED',
          exposure: { filledSize: 0.6, closedSize: 0.2 },
        } as Prisma.JsonValue,
      }),
      info,
      NOW,
    );
    expect(result.status).toBe('needs_reconciliation');
    expect(result.alert).toContain('copied units remaining');
    expect(JSON.stringify(result.response)).toContain('COPY_STOPLOSS_EMERGENCY_CLOSE_PARTIAL');
    expect(info.orderStatus).toHaveBeenCalledTimes(1);
  });

  it('records a terminal order with no fill as failed', async () => {
    const info = client({ opening: 'canceled' });
    const result = await inspectTradeExecution(candidate(), info, NOW);
    expect(result.status).toBe('failed');
    expect(result.failedAt?.getTime()).toBe(NOW - 20_000);
  });

  it('does not query another network when the recorded network differs', async () => {
    const wrongNetwork = env.HL_MAINNET ? 'testnet' : 'mainnet';
    const info = client({ opening: 'filled', stop: 'open' });
    const execution = candidate({
      request: {
        network: wrongNetwork,
        plan: { actions: [] },
      } as Prisma.JsonValue,
    });
    const result = await inspectTradeExecution(execution, info, NOW);
    expect(result.status).toBe('needs_reconciliation');
    expect(result.alert).toContain('cannot be reconciled safely');
    expect(info.orderStatus).not.toHaveBeenCalled();
  });
});
