import { createHash } from 'node:crypto';
import type { Prisma, TradeExecution } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';

const positiveDecimal = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/)
  .refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, {
    message: 'must be a positive decimal string',
  });

const orderTypeSchema = z.union([
  z
    .object({
      limit: z.object({ tif: z.enum(['Gtc', 'Ioc', 'Alo', 'FrontendMarket']) }).strict(),
    })
    .strict(),
  z
    .object({
      trigger: z
        .object({
          isMarket: z.boolean(),
          triggerPx: positiveDecimal,
          tpsl: z.enum(['tp', 'sl']),
        })
        .strict(),
    })
    .strict(),
]);

export const manualOrderSchema = z
  .object({
    a: z.number().int().safe().nonnegative(),
    b: z.boolean(),
    p: positiveDecimal,
    s: positiveDecimal,
    r: z.boolean(),
    t: orderTypeSchema,
  })
  .strict();

export const manualOrderRequestSchema = z
  .object({
    orders: z.array(manualOrderSchema).min(1).max(20),
    grouping: z.enum(['na', 'normalTpsl', 'positionTpsl']).default('na'),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/),
  })
  .strict();

export type ManualOrder = z.infer<typeof manualOrderSchema> & { c?: `0x${string}` };
export type ManualOrderRequest = z.infer<typeof manualOrderRequestSchema>;
export interface ManualFeePolicySnapshot {
  builder: string;
  baseTenths: number;
  chargedTenths: number;
  referrer: string | null;
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Opaque durable identity; never exposes the user id or browser key in logs. */
export function manualPlanId(userId: string, idempotencyKey: string): string {
  return `manual:${sha256(`${userId}:${idempotencyKey}`).slice(0, 40)}`;
}

export function manualRequestHash(userId: string, request: ManualOrderRequest): string {
  return sha256(JSON.stringify({ userId, request }));
}

/** Hyperliquid client order ids are 16-byte hex values. */
export function manualCloid(planId: string, orderIndex: number): `0x${string}` {
  return `0x${sha256(`hypercoco:${planId}:order:${orderIndex}`).slice(0, 32)}`;
}

export function attachManualCloids(
  planId: string,
  orders: ManualOrderRequest['orders'],
): ManualOrder[] {
  return orders.map((order, index) => ({ ...order, c: manualCloid(planId, index) }));
}

export class ManualExecutionConflict extends Error {
  constructor(
    public readonly code:
      | 'IDEMPOTENCY_KEY_REUSED'
      | 'ORDER_ALREADY_SUBMITTING'
      | 'ORDER_REVIEW_REQUIRED'
      | 'ORDER_PREVIOUSLY_FAILED',
    message: string,
  ) {
    super(message);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002'
  );
}

function storedOrders(execution: TradeExecution): ManualOrder[] {
  const request = execution.request as { orders?: unknown };
  if (!Array.isArray(request.orders)) {
    throw new ManualExecutionConflict(
      'ORDER_REVIEW_REQUIRED',
      '订单审计记录不完整，本次不会再次提交。请检查持仓和挂单。',
    );
  }
  return request.orders as ManualOrder[];
}

export interface PreparedManualExecution {
  execution: TradeExecution;
  orders: ManualOrder[];
  replayed: boolean;
}

/**
 * Create the durable record before crossing the exchange boundary. Concurrent
 * requests with the same browser key converge on one row and one set of cloids.
 */
export async function prepareManualExecution(input: {
  userId: string;
  request: ManualOrderRequest;
  network: 'mainnet' | 'testnet';
  /** Persisted audit context only. It intentionally does not change the request hash or cloids. */
  feePolicy?: ManualFeePolicySnapshot | null;
}): Promise<PreparedManualExecution> {
  const planId = manualPlanId(input.userId, input.request.idempotencyKey);
  const requestHash = manualRequestHash(input.userId, input.request);
  const orders = attachManualCloids(planId, input.request.orders);
  try {
    const execution = await prisma.tradeExecution.create({
      data: {
        userId: input.userId,
        decisionId: null,
        planId,
        requestHash,
        cloid: orders[0]?.c ?? null,
        status: 'prepared',
        simulated: false,
        request: json({
          kind: 'manual_order_v1',
          network: input.network,
          grouping: input.request.grouping,
          idempotencyKey: input.request.idempotencyKey,
          orders,
          ...(input.feePolicy == null ? {} : { feePolicy: input.feePolicy }),
        }),
      },
    });
    return { execution, orders, replayed: false };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await prisma.tradeExecution.findFirst({
      where: { OR: [{ planId }, { requestHash }] },
    });
    if (!existing || existing.requestHash !== requestHash || existing.planId !== planId) {
      throw new ManualExecutionConflict(
        'IDEMPOTENCY_KEY_REUSED',
        '该确认编号已经用于另一笔订单。请返回订单预览并重新确认。',
      );
    }
    return { execution: existing, orders: storedOrders(existing), replayed: true };
  }
}

/** Exactly one request may cross prepared -> submitting. */
export async function claimManualExecution(executionId: string, userId: string): Promise<boolean> {
  const result = await prisma.tradeExecution.updateMany({
    where: { id: executionId, userId, status: 'prepared' },
    data: { status: 'submitting', submittedAt: new Date() },
  });
  return result.count === 1;
}

export async function completeManualExecution(
  executionId: string,
  response: unknown,
): Promise<void> {
  await prisma.tradeExecution.update({
    where: { id: executionId },
    data: {
      status: 'accepted',
      response: json(response),
      acceptedAt: new Date(),
    },
  });
}

export async function failManualExecution(
  executionId: string,
  input: { code: string; message: string; response?: unknown; reviewRequired?: boolean },
): Promise<void> {
  await prisma.tradeExecution.update({
    where: { id: executionId },
    data: {
      status: input.reviewRequired ? 'manual_review_required' : 'failed',
      response: json({
        error: input.code,
        message: input.message,
        ...(input.response === undefined ? {} : { exchangeResponse: input.response }),
      }),
      failedAt: new Date(),
    },
  });
}

export function replayManualExecution(execution: TradeExecution): unknown {
  // Reconciliation can advance an already accepted request to `filled`. Both
  // are completed exchange submissions and must replay their durable receipt,
  // never look like a request that is still in flight.
  if (
    (execution.status === 'accepted' || execution.status === 'filled') &&
    execution.response != null
  ) {
    return execution.response;
  }
  if (execution.status === 'failed') {
    throw new ManualExecutionConflict(
      'ORDER_PREVIOUSLY_FAILED',
      '这次确认对应的订单此前已被拒绝。请返回订单预览，确认参数后重新提交。',
    );
  }
  if (execution.status === 'manual_review_required') {
    throw new ManualExecutionConflict(
      'ORDER_REVIEW_REQUIRED',
      '上一笔请求的最终状态尚不确定。请先刷新持仓和挂单，确认后再操作。',
    );
  }
  throw new ManualExecutionConflict(
    'ORDER_ALREADY_SUBMITTING',
    '订单正在提交，请勿重复点击。请刷新持仓和挂单查看结果。',
  );
}
