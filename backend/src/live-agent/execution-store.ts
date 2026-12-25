import type { Prisma, TradeExecution } from '@prisma/client';
import type { ExecutionResult } from '../hyperliquid/executor.js';
import type { TradePlan } from '../hyperliquid/planner.js';
import { prisma } from '../lib/db.js';

function json(value: unknown): Prisma.InputJsonValue {
  // Prisma JSON rejects NaN/Infinity. Unfunded planner previews may represent
  // margin usage as Infinity; persist that as JSON null rather than losing the
  // whole audit record.
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

export async function prepareTradeExecution(input: {
  userId: string;
  decisionId?: string | null;
  plan: TradePlan;
  requestHash: string;
  cloid: string | null;
  status?: 'prepared' | 'blocked';
  kind?: 'agent_plan_v1' | 'copy_trade_v1' | 'copy_trade_v2';
  metadata?: Prisma.InputJsonValue;
}): Promise<TradeExecution> {
  return prisma.tradeExecution.create({
    data: {
      userId: input.userId,
      decisionId: input.decisionId ?? null,
      planId: input.plan.id,
      requestHash: input.requestHash,
      cloid: input.cloid,
      status: input.status ?? 'prepared',
      simulated: false,
      // Persist the exchange network alongside the immutable plan. Recovery
      // must never query a mainnet cloid against testnet (or vice versa) after
      // a deployment configuration change.
      request: json({
        kind: input.kind ?? 'agent_plan_v1',
        network: input.plan.network,
        plan: input.plan,
        ...(input.metadata == null ? {} : { metadata: input.metadata }),
      }),
    },
  });
}

export async function ownedPreparedExecution(
  planId: string,
  userId: string,
): Promise<TradeExecution | null> {
  return prisma.tradeExecution.findFirst({ where: { planId, userId } });
}

/**
 * Durable compare-and-set before the Redis plan is consumed. Exactly one
 * confirmation request may cross from prepared → submitting.
 */
export async function claimTradeExecution(executionId: string, userId: string): Promise<boolean> {
  const claimedAt = new Date();
  const result = await prisma.tradeExecution.updateMany({
    where: { id: executionId, userId, status: 'prepared' },
    data: { status: 'submitting', submittedAt: claimedAt },
  });
  return result.count === 1;
}

export async function completeTradeExecution(
  executionId: string,
  result: ExecutionResult,
): Promise<TradeExecution> {
  const order = result.actions.find((action) => action.step === 'order');
  const filled = !result.simulated && order?.status === 'ok';
  return prisma.tradeExecution.update({
    where: { id: executionId },
    data: {
      status: filled ? 'filled' : result.simulated ? 'simulated' : 'needs_reconciliation',
      simulated: result.simulated,
      response: json(result),
      acceptedAt: filled ? new Date(result.executedAt) : null,
      filledAt: filled ? new Date(result.executedAt) : null,
    },
  });
}

export async function failTradeExecution(
  executionId: string,
  input: {
    code: string;
    message: string;
    needsReconciliation?: boolean;
    exposure?: { filledSize: number; oid?: number; closedSize: number; closeOid?: number };
  },
): Promise<void> {
  await prisma.tradeExecution.update({
    where: { id: executionId },
    data: {
      status: input.needsReconciliation ? 'needs_reconciliation' : 'failed',
      response: json({
        error: input.code,
        message: input.message,
        ...(input.exposure == null ? {} : { exposure: input.exposure }),
      }),
      failedAt: new Date(),
    },
  });
}

export function executionReceipt(execution: TradeExecution, result: ExecutionResult) {
  const order = result.actions.find((action) => action.step === 'order');
  return {
    id: execution.id,
    planId: execution.planId,
    decisionId: execution.decisionId,
    requestHash: execution.requestHash,
    cloid: execution.cloid,
    status: execution.status,
    simulated: execution.simulated,
    orderId: order?.oid ?? null,
    // The current executor proves that an IOC filled before returning `ok`, but
    // does not expose avgPx/totalSz. Leave these null until the fill-sync
    // reconciliation links the exact cloid/oid; never present estimates as fills.
    filledSize: null,
    avgFillPrice: null,
    submittedAt: execution.submittedAt?.toISOString() ?? null,
    filledAt: execution.filledAt?.toISOString() ?? null,
    actions: result.actions,
  };
}
