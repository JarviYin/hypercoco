import type { Prisma } from '@prisma/client';
import { HlAccountClient } from '../hyperliquid/account-client.js';
import { alertAdmins } from '../lib/admin-alert.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { withRetry429 } from '../lib/retry.js';
import { recordRuntimeHealth } from '../lib/runtime-health.js';

type ExecutionNetwork = 'mainnet' | 'testnet';

interface OrderLookupLike {
  status: 'unknownOid' | 'order';
  order?: {
    status: string;
    statusTimestamp: number;
    order: {
      oid: number;
      cloid?: string | null;
    };
  };
}

interface FillLike {
  oid: number;
  cloid?: string;
  px: string;
  sz: string;
  time: number;
  tid: number;
}

export interface ReconciliationInfoClient {
  orderStatus(input: {
    user: `0x${string}`;
    oid: number | `0x${string}`;
  }): Promise<OrderLookupLike>;
  userFillsByTime(input: {
    user: `0x${string}`;
    startTime: number;
    endTime?: number;
  }): Promise<FillLike[]>;
}

export interface ReconciliationCandidate {
  id: string;
  status: string;
  cloid: string | null;
  request: Prisma.JsonValue;
  response: Prisma.JsonValue | null;
  submittedAt: Date | null;
  createdAt: Date;
  address: string;
}

export interface ReconciliationInspection {
  status: 'accepted' | 'filled' | 'failed' | 'needs_reconciliation' | 'manual_review_required';
  acceptedAt: Date | null;
  filledAt: Date | null;
  failedAt: Date | null;
  response: Prisma.InputJsonValue;
  alert: string | null;
}

const EXCHANGE_TERMINAL_FAILURES = new Set([
  'canceled',
  'rejected',
  'marginCanceled',
  'vaultWithdrawalCanceled',
  'openInterestCapCanceled',
  'selfTradeCanceled',
  'reduceOnlyCanceled',
  'siblingFilledCanceled',
  'delistedCanceled',
  'liquidatedCanceled',
  'scheduledCancel',
  'reduceOnlyRejected',
  'tickRejected',
  'minTradeNtlRejected',
  'perpMarginRejected',
  'badAloPxRejected',
  'iocCancelRejected',
  'badTriggerPxRejected',
  'marketOrderNoLiquidityRejected',
  'positionIncreaseAtOpenInterestCapRejected',
  'positionFlipAtOpenInterestCapRejected',
  'tooAggressiveAtOpenInterestCapRejected',
  'openInterestIncreaseRejected',
  'insufficientSpotBalanceRejected',
  'oracleRejected',
  'perpMaxPositionRejected',
]);

function objectValue(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asInputJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function executionEnvelope(request: Prisma.JsonValue): {
  network: ExecutionNetwork | null;
  plan: Record<string, unknown>;
  kind: 'agent_plan' | 'manual_order' | 'copy_trade';
  manualOrderCount: number;
  manualOrderCloids: Array<string | null>;
} {
  const root = objectValue(request) ?? {};
  const network = root.network === 'mainnet' || root.network === 'testnet' ? root.network : null;
  const manualOrders = Array.isArray(root.orders) ? root.orders : [];
  // Legacy preview rows stored the plan directly. Keep them inspectable but do
  // not infer their network; querying the wrong chain would create false proof.
  return {
    network,
    plan: objectValue(root.plan) ?? root,
    kind:
      root.kind === 'manual_order_v1'
        ? 'manual_order'
        : root.kind === 'copy_trade_v1' || root.kind === 'copy_trade_v2'
          ? 'copy_trade'
          : 'agent_plan',
    manualOrderCount: manualOrders.length,
    manualOrderCloids: manualOrders.map((order) => {
      const cloid = objectValue(order)?.c;
      return typeof cloid === 'string' && /^0x[a-fA-F0-9]{32}$/.test(cloid)
        ? cloid.toLowerCase()
        : null;
    }),
  };
}

function actionIdentity(plan: Record<string, unknown>, step: string): string | null {
  const actions = Array.isArray(plan.actions) ? plan.actions : [];
  const action = actions.find((item) => objectValue(item)?.step === step);
  const payload = objectValue(objectValue(action)?.payload);
  const orders = Array.isArray(payload?.orders) ? payload.orders : [];
  const first = objectValue(orders[0]);
  return typeof first?.c === 'string' && /^0x[a-fA-F0-9]{32}$/.test(first.c)
    ? first.c.toLowerCase()
    : null;
}

function knownOpeningOid(response: Prisma.JsonValue | null): number | null {
  const actions = objectValue(response)?.actions;
  if (!Array.isArray(actions)) return null;
  const order = actions.find((item) => objectValue(item)?.step === 'order');
  const oid = objectValue(order)?.oid;
  return typeof oid === 'number' && Number.isSafeInteger(oid) ? oid : null;
}

function mergeResponse(
  previous: Prisma.JsonValue | null,
  reconciliation: Record<string, unknown>,
): Prisma.InputJsonValue {
  const priorObject = objectValue(previous);
  return asInputJson({
    ...(priorObject ?? (previous == null ? {} : { previous })),
    reconciliation,
  });
}

function exactFills(fills: FillLike[], cloid: string | null, oid: number | null): FillLike[] {
  return fills.filter(
    (fill) =>
      (cloid != null && fill.cloid?.toLowerCase() === cloid) || (oid != null && fill.oid === oid),
  );
}

function fillSummary(fills: FillLike[]) {
  if (fills.length === 0) return null;
  const totalSize = fills.reduce((sum, fill) => sum + (Number(fill.sz) || 0), 0);
  const notional = fills.reduce(
    (sum, fill) => sum + (Number(fill.sz) || 0) * (Number(fill.px) || 0),
    0,
  );
  return {
    count: fills.length,
    totalSize,
    avgFillPrice: totalSize > 0 ? notional / totalSize : null,
    firstFillAt: new Date(Math.min(...fills.map((fill) => fill.time))).toISOString(),
    lastFillAt: new Date(Math.max(...fills.map((fill) => fill.time))).toISOString(),
    tids: fills.map((fill) => String(fill.tid)),
  };
}

function reconciledFilledSize(response: Prisma.InputJsonValue): number | undefined {
  const reconciliation = objectValue(objectValue(response)?.reconciliation);
  const opening = objectValue(reconciliation?.opening);
  const fills = objectValue(opening?.fills);
  const size = fills?.totalSize;
  return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : undefined;
}

function unresolvedStopLossExposure(response: Prisma.JsonValue | null): {
  filledSize: number;
  closedSize: number;
} | null {
  const root = objectValue(response);
  if (root?.error !== 'STOPLOSS_FAILED') return null;
  const exposure = objectValue(root.exposure);
  const filledSize = exposure?.filledSize;
  const closedSize = exposure?.closedSize;
  if (
    typeof filledSize !== 'number' ||
    !Number.isFinite(filledSize) ||
    filledSize <= 0 ||
    typeof closedSize !== 'number' ||
    !Number.isFinite(closedSize) ||
    closedSize < 0
  ) {
    return null;
  }
  return closedSize + 1e-12 < filledSize ? { filledSize, closedSize } : null;
}

async function lookupOrder(
  client: ReconciliationInfoClient,
  user: `0x${string}`,
  cloid: string | null,
  oid: number | null,
): Promise<OrderLookupLike> {
  if (cloid) {
    const byCloid = await withRetry429(
      () => client.orderStatus({ user, oid: cloid as `0x${string}` }),
      { label: 'trade-execution-reconcile.orderStatus.cloid' },
    );
    if (byCloid.status === 'order' || oid == null) return byCloid;
  }
  if (oid != null) {
    return withRetry429(() => client.orderStatus({ user, oid }), {
      label: 'trade-execution-reconcile.orderStatus.oid',
    });
  }
  return { status: 'unknownOid' };
}

/**
 * Read-only exchange inspection. It deliberately never calls executePlan or an
 * ExchangeClient: unresolved submissions are reconciled, not retried.
 */
export async function inspectTradeExecution(
  execution: ReconciliationCandidate,
  client: ReconciliationInfoClient,
  nowMs = Date.now(),
): Promise<ReconciliationInspection> {
  const expectedNetwork: ExecutionNetwork = env.HL_MAINNET ? 'mainnet' : 'testnet';
  const envelope = executionEnvelope(execution.request);
  const base = {
    checkedAt: new Date(nowMs).toISOString(),
    source: 'hyperliquid-info',
    expectedNetwork,
    recordedNetwork: envelope.network,
    retriedOrder: false,
  };

  if (!envelope.network || envelope.network !== expectedNetwork) {
    return {
      status: 'needs_reconciliation',
      acceptedAt: null,
      filledAt: null,
      failedAt: null,
      response: mergeResponse(execution.response, {
        ...base,
        result: envelope.network ? 'NETWORK_MISMATCH' : 'NETWORK_NOT_RECORDED',
      }),
      alert: `TradeExecution ${execution.id} cannot be reconciled safely: execution network is ${envelope.network ?? 'unknown'}, runtime is ${expectedNetwork}.`,
    };
  }

  const user = execution.address.toLowerCase() as `0x${string}`;
  const openingCloid = execution.cloid?.toLowerCase() ?? actionIdentity(envelope.plan, 'order');
  const openingOid = knownOpeningOid(execution.response);
  if (!openingCloid && openingOid == null) {
    return {
      status: 'needs_reconciliation',
      acceptedAt: null,
      filledAt: null,
      failedAt: null,
      response: mergeResponse(execution.response, { ...base, result: 'ORDER_IDENTITY_MISSING' }),
      alert: `TradeExecution ${execution.id} has no deterministic cloid/oid; manual review is required.`,
    };
  }

  const opening = await lookupOrder(client, user, openingCloid, openingOid);
  if (opening.status === 'unknownOid') {
    return {
      status: 'needs_reconciliation',
      acceptedAt: null,
      filledAt: null,
      failedAt: null,
      response: mergeResponse(execution.response, {
        ...base,
        result: 'ORDER_NOT_YET_FOUND',
        opening: { cloid: openingCloid, oid: openingOid },
      }),
      alert:
        nowMs - (execution.submittedAt ?? execution.createdAt).getTime() >= 2 * 60_000
          ? `TradeExecution ${execution.id} is still unresolved after two minutes; no retry was sent.`
          : null,
    };
  }

  const orderStatus = opening.order?.status ?? 'unknown';
  const statusTimestamp = opening.order?.statusTimestamp ?? nowMs;
  const resolvedOid = opening.order?.order.oid ?? openingOid;
  let matchingFills: FillLike[] = [];
  try {
    const fills = await withRetry429(
      () =>
        client.userFillsByTime({
          user,
          startTime: Math.max(0, (execution.submittedAt ?? execution.createdAt).getTime() - 60_000),
          endTime: nowMs,
        }),
      { label: 'trade-execution-reconcile.userFillsByTime' },
    );
    matchingFills = exactFills(fills, openingCloid, resolvedOid);
  } catch (err) {
    logger.warn(
      { executionId: execution.id, err: (err as Error).message },
      'trade-execution-reconcile: fill detail unavailable; order status remains authoritative',
    );
  }

  const openingFilled = orderStatus === 'filled' || matchingFills.length > 0;
  const openingSummary = {
    cloid: openingCloid,
    oid: resolvedOid,
    status: orderStatus,
    statusTimestamp,
    fills: fillSummary(matchingFills),
  };

  // A failed protective stop with a partially filled emergency IOC has an
  // explicitly measured residual. Never turn it into a successful copy merely
  // because the original opening order is visible again. The account may have
  // separate manual exposure in the same coin, so this worker cannot safely
  // infer that the residual later became flat from aggregate positions.
  const unresolvedExposure =
    envelope.kind === 'copy_trade' ? unresolvedStopLossExposure(execution.response) : null;
  if (unresolvedExposure) {
    return {
      status: 'needs_reconciliation',
      acceptedAt: new Date(statusTimestamp),
      filledAt: null,
      failedAt: null,
      response: mergeResponse(execution.response, {
        ...base,
        result: 'COPY_STOPLOSS_EMERGENCY_CLOSE_PARTIAL',
        opening: openingSummary,
        exposure: unresolvedExposure,
      }),
      alert: `URGENT: TradeExecution ${execution.id} has ${unresolvedExposure.filledSize - unresolvedExposure.closedSize} copied units remaining after a failed stop-loss and partial emergency close. No retry was sent.`,
    };
  }

  if (!openingFilled) {
    if (orderStatus === 'open' || orderStatus === 'triggered') {
      return {
        status: 'accepted',
        acceptedAt: new Date(statusTimestamp),
        filledAt: null,
        failedAt: null,
        response: mergeResponse(execution.response, {
          ...base,
          result: 'ORDER_ACCEPTED_PENDING',
          opening: openingSummary,
        }),
        alert: null,
      };
    }
    if (EXCHANGE_TERMINAL_FAILURES.has(orderStatus)) {
      return {
        status: 'failed',
        acceptedAt: null,
        filledAt: null,
        failedAt: new Date(statusTimestamp),
        response: mergeResponse(execution.response, {
          ...base,
          result: 'ORDER_TERMINAL_WITHOUT_FILL',
          opening: openingSummary,
        }),
        alert: null,
      };
    }
    return {
      status: 'needs_reconciliation',
      acceptedAt: null,
      filledAt: null,
      failedAt: null,
      response: mergeResponse(execution.response, {
        ...base,
        result: 'ORDER_STATUS_UNRECOGNIZED',
        opening: openingSummary,
      }),
      alert: `TradeExecution ${execution.id} returned unrecognized order status ${orderStatus}.`,
    };
  }

  // Manual orders do not require a platform-mandated stop.
  const planIntent = envelope.plan.intent;
  if (
    envelope.kind === 'manual_order' ||
    (envelope.kind === 'copy_trade' && planIntent === 'close')
  ) {
    if (envelope.manualOrderCount > 1) {
      // A preceding lookup can mark the opening as accepted while the
      // children's status is still unknown. Verify each child on every pass.
      const remainingCloids = envelope.manualOrderCloids.slice(1);
      if (remainingCloids.some((cloid) => cloid == null)) {
        return {
          status: 'manual_review_required',
          acceptedAt: new Date(statusTimestamp),
          filledAt: null,
          failedAt: null,
          response: mergeResponse(execution.response, {
            ...base,
            result: 'MANUAL_BATCH_CHILD_IDENTITY_MISSING',
            opening: openingSummary,
            manualOrderCount: envelope.manualOrderCount,
          }),
          alert: `TradeExecution ${execution.id} is an uncertain manual batch and a child order has no deterministic identity. No retry was sent.`,
        };
      }
      const children = await Promise.all(
        remainingCloids.map(async (cloid) => {
          const lookup = await lookupOrder(client, user, cloid, null);
          return {
            cloid,
            oid: lookup.status === 'order' ? (lookup.order?.order.oid ?? null) : null,
            status: lookup.status === 'order' ? (lookup.order?.status ?? 'unknown') : 'unknownOid',
            statusTimestamp:
              lookup.status === 'order' ? (lookup.order?.statusTimestamp ?? null) : null,
          };
        }),
      );
      const unverified = children.filter(
        (child) =>
          !['open', 'triggered', 'filled'].includes(child.status) &&
          !EXCHANGE_TERMINAL_FAILURES.has(child.status),
      );
      const terminalFailures = children.filter((child) =>
        EXCHANGE_TERMINAL_FAILURES.has(child.status),
      );
      if (unverified.length > 0 || terminalFailures.length > 0) {
        const problemChildren = [...unverified, ...terminalFailures];
        return {
          status: 'manual_review_required',
          acceptedAt: new Date(statusTimestamp),
          filledAt: null,
          failedAt: null,
          response: mergeResponse(execution.response, {
            ...base,
            result:
              terminalFailures.length > 0
                ? 'MANUAL_BATCH_CHILD_TERMINAL_FAILURE_REVIEW_REQUIRED'
                : 'MANUAL_BATCH_CHILD_UNVERIFIED_REVIEW_REQUIRED',
            opening: openingSummary,
            children,
            manualOrderCount: envelope.manualOrderCount,
          }),
          alert: `TradeExecution ${execution.id} is an uncertain manual batch: the first order filled, but ${problemChildren.length} child order(s) remain unverified or failed. No retry was sent.`,
        };
      }
      return {
        status: 'filled',
        acceptedAt: new Date(statusTimestamp),
        filledAt: new Date(
          matchingFills.length
            ? Math.max(...matchingFills.map((fill) => fill.time))
            : statusTimestamp,
        ),
        failedAt: null,
        response: mergeResponse(execution.response, {
          ...base,
          result: 'MANUAL_BATCH_ALL_CHILD_ORDERS_VERIFIED',
          opening: openingSummary,
          children,
          manualOrderCount: envelope.manualOrderCount,
        }),
        alert: null,
      };
    }
    const fillTime = matchingFills.length
      ? Math.max(...matchingFills.map((fill) => fill.time))
      : statusTimestamp;
    return {
      status: 'filled',
      acceptedAt: new Date(statusTimestamp),
      filledAt: new Date(fillTime),
      failedAt: null,
      response: mergeResponse(execution.response, {
        ...base,
        result: envelope.kind === 'copy_trade' ? 'COPY_REDUCE_FILLED' : 'MANUAL_ORDER_FILLED',
        opening: openingSummary,
        manualOrderCount: envelope.manualOrderCount,
      }),
      alert: null,
    };
  }

  // A filled opening is only a complete safe execution when its deterministic
  // protective stop is visible. Never call a bare filled opening "complete".
  const stopCloid = actionIdentity(envelope.plan, 'stopLoss');
  if (!stopCloid) {
    return {
      status: 'needs_reconciliation',
      acceptedAt: new Date(statusTimestamp),
      filledAt: null,
      failedAt: null,
      response: mergeResponse(execution.response, {
        ...base,
        result: 'OPENING_FILLED_PROTECTIVE_STOP_IDENTITY_MISSING',
        opening: openingSummary,
      }),
      alert: `URGENT: TradeExecution ${execution.id} opening filled but no deterministic stop-loss identity exists. Check the position manually.`,
    };
  }

  const stop = await lookupOrder(client, user, stopCloid, null);
  const stopStatus = stop.status === 'order' ? (stop.order?.status ?? 'unknown') : 'unknownOid';
  const stopSummary = {
    cloid: stopCloid,
    oid: stop.status === 'order' ? (stop.order?.order.oid ?? null) : null,
    status: stopStatus,
    statusTimestamp: stop.status === 'order' ? (stop.order?.statusTimestamp ?? null) : null,
  };
  const protectiveStopVerified =
    stopStatus === 'open' || stopStatus === 'triggered' || stopStatus === 'filled';
  if (!protectiveStopVerified) {
    return {
      status: 'needs_reconciliation',
      acceptedAt: new Date(statusTimestamp),
      filledAt: null,
      failedAt: null,
      response: mergeResponse(execution.response, {
        ...base,
        result: 'OPENING_FILLED_PROTECTIVE_STOP_UNVERIFIED',
        opening: openingSummary,
        stopLoss: stopSummary,
      }),
      alert: `URGENT: TradeExecution ${execution.id} opening filled but stop-loss status is ${stopStatus}. Check the live position immediately; the worker did not resend any order.`,
    };
  }

  const fillTime = matchingFills.length
    ? Math.max(...matchingFills.map((fill) => fill.time))
    : statusTimestamp;
  return {
    status: 'filled',
    acceptedAt: new Date(statusTimestamp),
    filledAt: new Date(fillTime),
    failedAt: null,
    response: mergeResponse(execution.response, {
      ...base,
      result: 'OPENING_AND_PROTECTIVE_STOP_VERIFIED',
      opening: openingSummary,
      stopLoss: stopSummary,
    }),
    alert: null,
  };
}

function reconciledFailureMessage(response: unknown): string {
  const asObj = (v: unknown): Record<string, unknown> | null =>
    v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const root = asObj(response);
  const rawMessage =
    typeof root?.message === 'string' && root.message.trim() ? root.message.trim() : null;
  const recon = asObj(root?.reconciliation);
  const opening = asObj(recon?.opening);
  const openingStatus =
    typeof opening?.status === 'string' && opening.status.trim() ? opening.status.trim() : null;
  if (rawMessage && openingStatus && !rawMessage.includes(openingStatus)) {
    return `${rawMessage} (${openingStatus})`;
  }
  if (rawMessage) return rawMessage;
  if (openingStatus) return `交易所确认订单未成交（${openingStatus}）。`;
  return '交易所确认订单未成交。';
}

async function reconcileTradeExecutionPass(): Promise<{
  inspected: number;
  resolved: number;
  unresolved: number;
  inspectionErrors: number;
}> {
  const candidates = await prisma.tradeExecution.findMany({
    where: {
      status: {
        in: ['submitting', 'accepted', 'needs_reconciliation', 'manual_review_required'],
      },
    },
    // Oldest *check* first. Updating an unresolved row moves it to the back so
    // the first 100 stuck rows cannot starve newer executions forever.
    orderBy: { updatedAt: 'asc' },
    take: 100,
    include: { user: { select: { address: true } } },
  });
  if (candidates.length === 0) {
    return { inspected: 0, resolved: 0, unresolved: 0, inspectionErrors: 0 };
  }

  const info = new HlAccountClient().info as unknown as ReconciliationInfoClient;
  let resolved = 0;
  let unresolved = 0;
  let inspectionErrors = 0;
  for (const candidate of candidates) {
    try {
      const inspection = await inspectTradeExecution(
        { ...candidate, address: candidate.user.address },
        info,
      );
      const updated = await prisma.tradeExecution.updateMany({
        where: {
          id: candidate.id,
          status: {
            in: ['submitting', 'accepted', 'needs_reconciliation', 'manual_review_required'],
          },
        },
        data: {
          status: inspection.status,
          response: inspection.response,
          acceptedAt: inspection.acceptedAt,
          filledAt: inspection.filledAt,
          failedAt: inspection.failedAt,
        },
      });
      if (updated.count === 0) continue;
      if (inspection.status === 'filled' || inspection.status === 'failed') {
        const envelope = executionEnvelope(candidate.request);
        if (envelope.kind === 'copy_trade') {
          const openingCopy = envelope.plan.intent !== 'close';
          await prisma.copyTrade.updateMany({
            where: { executionId: candidate.id },
            data:
              inspection.status === 'filled'
                ? {
                    leverageActionStatus: 'ok',
                    orderActionStatus: 'ok',
                    stopLossActionStatus: openingCopy ? 'ok' : 'skipped',
                    filledSizeCoin: reconciledFilledSize(inspection.response),
                    errorMessage: null,
                    executedAt: inspection.filledAt ?? new Date(),
                  }
                : {
                    orderActionStatus: 'failed',
                    errorMessage: reconciledFailureMessage(inspection.response),
                  },
          });
        }
      }
      if (inspection.status === 'filled' || inspection.status === 'failed') resolved++;
      else unresolved++;
      if (inspection.alert) {
        await alertAdmins(`🔴 *Live execution reconciliation*\n${inspection.alert}`, {
          dedupeKey: `trade-execution-reconcile:${candidate.id}:${inspection.status}`,
          dedupeTtlSec: 3600,
        });
      }
    } catch (err) {
      unresolved++;
      inspectionErrors++;
      logger.error(
        { executionId: candidate.id, err: (err as Error).message },
        'trade-execution-reconcile: candidate inspection failed closed',
      );
    }
  }

  logger.info(
    { inspected: candidates.length, resolved, unresolved, inspectionErrors },
    'trade-execution-reconcile: done',
  );
  return { inspected: candidates.length, resolved, unresolved, inspectionErrors };
}

/**
 * One read-only reconciliation heartbeat. Live confirmation requires a recent
 * healthy heartbeat, not merely ENABLE_SCHEDULER=true, so a configured but
 * stalled worker cannot silently satisfy the release gate.
 */
export async function runTradeExecutionReconciliation(): Promise<{
  inspected: number;
  resolved: number;
  unresolved: number;
}> {
  try {
    const { inspectionErrors, ...result } = await reconcileTradeExecutionPass();
    if (inspectionErrors > 0) {
      recordRuntimeHealth(
        'trade-execution-reconcile',
        'degraded',
        `${inspectionErrors} execution inspection(s) failed`,
      );
    } else {
      recordRuntimeHealth('trade-execution-reconcile', 'healthy');
    }
    return result;
  } catch (err) {
    recordRuntimeHealth(
      'trade-execution-reconcile',
      'degraded',
      (err as Error).message || 'reconciliation pass failed',
    );
    throw err;
  }
}
