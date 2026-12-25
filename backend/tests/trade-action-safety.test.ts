import { describe, expect, it } from 'vitest';
import {
  inspectCancelStatuses,
  inspectOrderStatuses,
  leverageSchema,
  orderSchema,
  requireLiveExecutorEnabled,
} from '../src/api/trade-actions.js';
import {
  attachManualCloids,
  manualPlanId,
  manualRequestHash,
} from '../src/live-agent/manual-execution.js';

const manualRequest = {
  orders: [
    {
      a: 37,
      b: true,
      p: '123.45',
      s: '1.25',
      r: false,
      t: { limit: { tif: 'Ioc' as const } },
    },
  ],
  grouping: 'na' as const,
  idempotencyKey: 'browser-confirm-12345678',
};

describe('manual trade action safety', () => {
  it('blocks every exchange mutation in simulated mode', () => {
    expect(() => requireLiveExecutorEnabled('simulated')).toThrow(
      '真实交易执行器当前未启用，本次操作没有发送。',
    );
  });

  it('allows live mode to continue to route-specific readiness checks', () => {
    expect(() => requireLiveExecutorEnabled('live')).not.toThrow();
  });

  it('accepts a manual opening order for any exchange asset without a required stop', () => {
    expect(orderSchema.safeParse(manualRequest).success).toBe(true);
  });

  it('rejects malformed numeric fields and unknown order properties before signing', () => {
    expect(
      orderSchema.safeParse({
        ...manualRequest,
        orders: [{ ...manualRequest.orders[0], p: '-1' }],
      }).success,
    ).toBe(false);
    expect(
      orderSchema.safeParse({
        ...manualRequest,
        orders: [{ ...manualRequest.orders[0], unexpected: 'field' }],
      }).success,
    ).toBe(false);
  });

  it('binds one browser confirmation to a stable request hash and deterministic cloids', () => {
    const planId = manualPlanId('user-1', manualRequest.idempotencyKey);
    expect(manualRequestHash('user-1', manualRequest)).toBe(
      manualRequestHash('user-1', manualRequest),
    );
    expect(manualRequestHash('user-1', manualRequest)).not.toBe(
      manualRequestHash('user-1', { ...manualRequest, idempotencyKey: 'another-confirm-123' }),
    );
    const first = attachManualCloids(planId, manualRequest.orders);
    const replay = attachManualCloids(planId, manualRequest.orders);
    expect(first).toEqual(replay);
    expect(first[0]?.c).toMatch(/^0x[a-f0-9]{32}$/);
  });

  it('does not impose a platform leverage ceiling before exchange validation', () => {
    expect(leverageSchema.safeParse({ asset: 37, isCross: true, leverage: 1_000 }).success).toBe(
      true,
    );
  });

  it('detects a failed child protection order after an accepted parent opening', () => {
    expect(inspectOrderStatuses([{ filled: {} }, { error: 'Invalid stop price' }])).toEqual({
      kind: 'partial',
      error: 'Invalid stop price',
    });
  });

  it('distinguishes a rejected parent from a fully accepted batch', () => {
    expect(
      inspectOrderStatuses([{ error: 'Insufficient margin' }, { waitingForFill: {} }]),
    ).toEqual({
      kind: 'failed',
      error: 'Insufficient margin',
    });
    expect(inspectOrderStatuses([{ filled: {} }, { waitingForFill: {} }])).toEqual({ kind: 'ok' });
  });

  it('detects per-order errors inside HL cancel status arrays', () => {
    expect(inspectCancelStatuses(['success'])).toEqual({ kind: 'ok' });
    expect(
      inspectCancelStatuses([
        'success',
        { error: 'Order was never placed, already canceled, or filled.' },
      ]),
    ).toEqual({
      kind: 'failed',
      error: 'Order was never placed, already canceled, or filled.',
    });
  });
});
