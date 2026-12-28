import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireExpectedAccount } from '../auth/expected-account.js';
import { requireAuth } from '../auth/middleware.js';
import { HlAccountClient } from '../hyperliquid/account-client.js';
import { getOpenOrders, getPositions } from '../hyperliquid/account.js';
import { exchangeFor } from '../hyperliquid/exchange.js';
import { feePolicy, feeSnapshot } from '../hyperliquid/fees.js';
import { maxBuilderFeeForHyperCoco } from '../hyperliquid/info.js';
import { HlTradingClient } from '../hyperliquid/trading-client.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { geoblockTrading } from '../lib/geoblock.js';
import { withRetry429 } from '../lib/retry.js';
import { loadAndUpgradeAgentKey } from '../live-agent/agent-key.js';
import {
  ManualExecutionConflict,
  claimManualExecution,
  completeManualExecution,
  failManualExecution,
  manualOrderRequestSchema,
  prepareManualExecution,
  replayManualExecution,
} from '../live-agent/manual-execution.js';
import {
  describeReadinessBlockers,
  getLiveReadiness,
  readinessBlockers,
} from '../live-agent/readiness.js';
import { markBuilderApproved } from '../onboarding/builder.js';

/**
 * Direct trade actions, executed with the user's SERVER-SIDE (KMS) Agent Wallet.
 *
 * This is the "unified agent" path: the web app no longer signs orders in the
 * browser with a client-side agent (key in localStorage). Instead it POSTs the
 * action here and the backend signs with the same KMS agent used by AI Pro / TG /
 * copy-trading. Result: one agent per user (no Hyperliquid agent-cap waste) and
 * the private key never enters the browser.
 *
 * Safe because every action runs on the AUTHENTICATED user's own account via
 * their own agent — a user can only ever affect their own positions.
 */

class TradeActionError extends Error {
  constructor(
    public readonly code:
      | 'AGENT_NOT_APPROVED'
      | 'BUILDER_NOT_APPROVED'
      | 'LIVE_EXECUTOR_DISABLED'
      | 'LIVE_READINESS_REQUIRED'
      | 'ORDER_FAILED'
      | 'ORDER_PARTIAL_FAILURE'
      | 'MANUAL_REVIEW_REQUIRED'
      | 'ACTION_FAILED',
    message: string,
  ) {
    super(message);
  }
}

export function inspectOrderStatuses(
  statuses: Array<{ error?: string; [key: string]: unknown }> | undefined,
): { kind: 'ok' | 'failed' | 'partial'; error?: string } {
  const failureIndex =
    statuses?.findIndex((status) => typeof status.error === 'string' && status.error.length > 0) ??
    -1;
  if (failureIndex < 0) return { kind: 'ok' };
  return {
    kind: failureIndex === 0 ? 'failed' : 'partial',
    error: statuses?.[failureIndex]?.error,
  };
}

export function inspectCancelStatuses(
  statuses: Array<string | { error?: string; [key: string]: unknown }> | undefined,
): { kind: 'ok' | 'failed'; error?: string } {
  if (!Array.isArray(statuses)) return { kind: 'ok' };
  for (const status of statuses) {
    if (
      status != null &&
      typeof status === 'object' &&
      typeof status.error === 'string' &&
      status.error.length > 0
    ) {
      return { kind: 'failed', error: status.error };
    }
  }
  return { kind: 'ok' };
}

/**
 * Best-effort cleanup of orphaned reduceOnly trigger orders (standalone TP/SL)
 * after a manual reduce-only close leaves the asset completely flat on-chain.
 * Never throws and never touches orders on coins that still hold open exposure.
 */
async function cleanupOrphanReduceOnlyTriggers(args: {
  address: string;
  exchange: ReturnType<typeof exchangeFor>;
  closedAssetIds: ReadonlySet<number>;
  log: FastifyRequest['log'];
  requestId: string;
}): Promise<void> {
  if (args.closedAssetIds.size === 0) return;
  try {
    // Pass a fresh HlAccountClient so getPositions bypasses the 10s read cache
    // and verifies live post-close on-chain flatness before cancelling anything.
    const freshClient = new HlAccountClient();
    const [openOrders, livePositions] = await Promise.all([
      getOpenOrders(args.address, freshClient),
      getPositions(args.address, freshClient, { strictStock: true }),
    ]);
    const reduceTriggers = openOrders.filter((o) => o.reduceOnly && o.isTrigger);
    if (reduceTriggers.length === 0) return;

    const openCoins = new Set(
      livePositions.filter((p) => Math.abs(Number(p.size)) > 0).map((p) => p.coin),
    );
    const candidateCoins = [
      ...new Set(reduceTriggers.map((o) => o.coin).filter((coin) => !openCoins.has(coin))),
    ];
    if (candidateCoins.length === 0) return;

    const tradingClient = new HlTradingClient();
    const coinToAsset = new Map<string, number>();
    for (const coin of candidateCoins) {
      try {
        const meta = await tradingClient.getCoinMeta(coin);
        if (args.closedAssetIds.has(meta.assetIndex)) {
          coinToAsset.set(coin, meta.assetIndex);
        }
      } catch {
        // skip unresolvable coin
      }
    }
    const cancels = reduceTriggers
      .filter((o) => coinToAsset.has(o.coin))
      .map((o) => ({ a: coinToAsset.get(o.coin) as number, o: o.oid }));
    if (cancels.length === 0) return;

    await withRetry429(() => args.exchange.cancel({ cancels }), {
      label: `manual-close-orphan-cleanup:${args.requestId}`,
    });
    args.log.info(
      { requestId: args.requestId, address: args.address, cancelled: cancels.length },
      'manual close: cancelled orphan reduceOnly trigger orders',
    );
  } catch (err) {
    args.log.warn(
      { requestId: args.requestId, address: args.address, err: (err as Error).message },
      'manual close: orphan trigger cleanup failed (non-fatal)',
    );
  }
}

async function userExchange(address: string) {
  const user = await prisma.user.findUnique({
    where: { address: address.toLowerCase() },
    select: {
      id: true,
      agentApprovedAt: true,
      agentKmsKeyId: true,
      referredBy: true,
      builderApproved: true,
      builderMaxFeeBps: true,
    },
  });
  if (!user?.agentApprovedAt || !user.agentKmsKeyId) {
    const base = env.PUBLIC_WEB_URL?.replace(/\/+$/, '');
    const onboardUrl = base ? `${base}/onboard` : '/onboard';
    throw new TradeActionError(
      'AGENT_NOT_APPROVED',
      `Trading isn’t enabled yet. Finish “Enable trading” on ${onboardUrl}, then try again.`,
    );
  }
  const key = await loadAndUpgradeAgentKey({
    userId: user.id,
    encryptedKey: user.agentKmsKeyId,
  });
  return {
    userId: user.id,
    exchange: exchangeFor(key),
    referredBy: user.referredBy,
    builderApproved: user.builderApproved,
    builderMaxFeeBps: user.builderMaxFeeBps ?? null,
  };
}

export function requireLiveExecutorEnabled(mode: 'simulated' | 'live' = env.EXECUTOR_MODE): void {
  if (mode !== 'live') {
    throw new TradeActionError(
      'LIVE_EXECUTOR_DISABLED',
      '真实交易执行器当前未启用，本次操作没有发送。',
    );
  }
}

async function requireLiveMutationReadiness(address: string) {
  requireLiveExecutorEnabled();
  const readiness = await getLiveReadiness(address);
  const blockers = readinessBlockers(readiness);
  if (blockers.length > 0) {
    throw new TradeActionError(
      'LIVE_READINESS_REQUIRED',
      `真实交易尚未就绪：${describeReadinessBlockers(blockers)}。`,
    );
  }
  return readiness;
}

function humanizeHlError(msg: string, isBuilderDexOrder = false): string {
  if (msg.includes('Must deposit before performing actions')) {
    return 'Hyperliquid 账户尚未入金。请先完成入金并等待到账，再启用真实交易。';
  }
  if (msg.includes('does not exist')) {
    const base = env.PUBLIC_WEB_URL?.replace(/\/+$/, '');
    const onboardUrl = base ? `${base}/onboard` : '/onboard';
    return `Hyperliquid 已不识别执行钱包：Agent Wallet 授权已过期或失效。请重新去 ${onboardUrl} 完成 Agent 授权签名后重试（资金与仓位不受影响）。`;
  }
  if (msg.includes('Insufficient margin')) {
    if (isBuilderDexOrder) {
      return '美股保证金不足:可用余额不够本单所需,请减小仓位或先充值。若你的账户是标准(非统一)模式且资金在合约主账户,重试下单并确认钱包弹出的划转签名。';
    }
    return '保证金不足。若资金在现货账户,请在 Hyperliquid 开启统一账户(Unified)或把 USDC 转入合约账户;也可减小仓位 / 降低杠杆。';
  }
  if (msg.includes('could not immediately match')) {
    return '未成交:当前盘口没有可立即成交的对手盘,请稍后重试。';
  }
  return msg;
}

function handleErr(err: unknown, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof ManualExecutionConflict) {
    req.log.warn(
      { requestId: req.id, user: req.user?.sub, errorCode: err.code },
      'manual order idempotency conflict',
    );
    return reply.code(409).send({ error: err.code, message: err.message });
  }
  if (err instanceof TradeActionError) {
    const status =
      err.code === 'LIVE_EXECUTOR_DISABLED'
        ? 503
        : err.code === 'AGENT_NOT_APPROVED' ||
            err.code === 'BUILDER_NOT_APPROVED' ||
            err.code === 'LIVE_READINESS_REQUIRED'
          ? 412
          : err.code === 'MANUAL_REVIEW_REQUIRED'
            ? 409
            : 502;
    const log =
      err.code === 'ORDER_PARTIAL_FAILURE' || err.code === 'MANUAL_REVIEW_REQUIRED'
        ? req.log.error.bind(req.log)
        : req.log.warn.bind(req.log);
    log(
      { requestId: req.id, user: req.user?.sub, statusCode: status, errorCode: err.code },
      'trade action rejected',
    );
    return reply.code(status).send({ error: err.code, message: err.message });
  }
  const msg = humanizeHlError((err as Error).message ?? 'Action failed');
  req.log.error(
    {
      requestId: req.id,
      user: req.user?.sub,
      errorName: err instanceof Error ? err.name : 'UnknownError',
      message: msg,
    },
    'trade action failed',
  );
  return reply.code(502).send({ error: 'ActionFailed', message: msg });
}

export const orderSchema = manualOrderRequestSchema;
const cancelSchema = z
  .object({
    cancels: z
      .array(
        z
          .object({
            a: z.number().int().safe().nonnegative(),
            o: z.number().int().safe().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();
export const leverageSchema = z
  .object({
    asset: z.number().int().safe().nonnegative(),
    isCross: z.boolean(),
    leverage: z.number().int().safe().min(1),
  })
  .strict();
const marginSchema = z
  .object({
    asset: z.number().int().safe().nonnegative(),
    isBuy: z.boolean(),
    ntli: z.number().int().safe(),
  })
  .strict();

export async function tradeActionRoutes(app: FastifyInstance): Promise<void> {
  // Place order(s) (open / close / limit / TP-SL — all are HL orders).
  app.post(
    '/api/trading/order',
    { preHandler: [geoblockTrading, requireAuth, requireExpectedAccount] },
    async (req, reply) => {
      const parsed = orderSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      try {
        // The global executor switch covers every exchange mutation, including
        // reduce-only exits. In simulated local environments no signed action
        // may reach Hyperliquid.
        requireLiveExecutorEnabled();
        const hasOpen = parsed.data.orders.some((order) => order.r !== true);
        if (hasOpen) {
          // User-authored manual orders use Hyperliquid's live market, margin,
          // precision, leverage and order validation directly. HyperCoco does
          // not impose an additional asset, notional, leverage or stop policy.
          await requireLiveMutationReadiness(req.user.sub);
        }
        const { userId, exchange, referredBy, builderApproved, builderMaxFeeBps } =
          await userExchange(req.user.sub);
        // Parity with the TG executor: reconcile a stale DB flag (or an older
        // lower-bps approval like 1bps when current fee is 4bps) against on-chain
        // truth, then ENFORCE — opening orders require builder approval;
        // reduce-only (closes) never do, so a user is never trapped.
        const policy = feePolicy(referredBy);
        const previewRate = req.headers['x-hypercoco-fee-tenths'];
        if (
          hasOpen &&
          previewRate !== undefined &&
          previewRate !== String(policy?.chargedTenths ?? 0)
        ) {
          return reply.code(409).send({ error: 'FeePolicyChanged', code: 'FEE_POLICY_CHANGED' });
        }
        const requiredTenthsBps = policy?.baseTenths ?? 0;
        let approved =
          builderApproved &&
          (builderMaxFeeBps == null || builderMaxFeeBps >= env.HYPERCOCO_BUILDER_FEE_BPS);
        if (hasOpen && policy && !approved) {
          const onChainTenthsBps = await maxBuilderFeeForHyperCoco(req.user.sub);
          if (onChainTenthsBps >= requiredTenthsBps) {
            approved = true;
            await markBuilderApproved(req.user.sub, Math.floor(onChainTenthsBps / 10));
          }
        }
        if (hasOpen && policy && !approved) {
          const base = env.PUBLIC_WEB_URL?.replace(/\/+$/, '');
          const onboardUrl = base ? `${base}/onboard` : '/onboard';
          throw new TradeActionError(
            'BUILDER_NOT_APPROVED',
            `需先完成手续费授权才能通过 HyperCoco 开仓（一次性签名，${(env.HYPERCOCO_BUILDER_FEE_BPS / 100).toFixed(2).replace(/\.?0+$/, '')}%）。去 ${onboardUrl} 点「签署手续费授权」即可，平仓不受影响。`,
          );
        }
        const prepared = await prepareManualExecution({
          userId,
          request: parsed.data,
          feePolicy: (approved && policy ? await feeSnapshot(policy) : null) ?? undefined,
          network: env.HL_MAINNET ? 'mainnet' : 'testnet',
        });
        reply.header('X-HyperCoco-Execution-Id', prepared.execution.id);
        if (prepared.replayed && prepared.execution.status !== 'prepared') {
          const replay = replayManualExecution(prepared.execution);
          reply.header('X-HyperCoco-Idempotent-Replay', 'true');
          return reply.send(replay);
        }
        if (prepared.replayed) {
          const prior = (
            prepared.execution.request as { feePolicy?: { chargedTenths: number; builder: string } }
          ).feePolicy;
          const expected = approved ? policy : null;
          if (
            prior?.chargedTenths !== expected?.chargedTenths ||
            prior?.builder !== expected?.builder
          ) {
            throw new ManualExecutionConflict(
              'IDEMPOTENCY_KEY_REUSED',
              '手续费已变化，请重新预览订单。',
            );
          }
        }
        const claimed = await claimManualExecution(prepared.execution.id, userId);
        if (!claimed) {
          throw new ManualExecutionConflict(
            'ORDER_ALREADY_SUBMITTING',
            '订单正在提交，请勿重复点击。请刷新持仓和挂单查看结果。',
          );
        }

        const builder =
          approved && policy ? { b: policy.builder, f: policy.chargedTenths } : undefined;
        const arg = {
          orders: prepared.orders,
          grouping: parsed.data.grouping,
          ...(builder ? { builder } : {}),
        } as unknown as Parameters<typeof exchange.order>[0];
        // Builder-dex (HIP-3, e.g. US stocks) orders carry encoded asset IDs ≥ 100000
        // and settle against a separate margin account — used to pick the right
        // "insufficient margin" guidance.
        const isBuilderDexOrder = prepared.orders.some(
          (o) => typeof (o as { a?: unknown }).a === 'number' && (o as { a: number }).a >= 100000,
        );
        let res: Awaited<ReturnType<typeof exchange.order>>;
        try {
          res = await withRetry429(() => exchange.order(arg), {
            label: `manual-order:${prepared.execution.id}`,
          });
        } catch (error) {
          const message = humanizeHlError(
            error instanceof Error ? error.message : 'Order submission failed',
            isBuilderDexOrder,
          );
          await failManualExecution(prepared.execution.id, {
            code: 'MANUAL_REVIEW_REQUIRED',
            message,
            reviewRequired: true,
          }).catch((auditError) => {
            req.log.error(
              {
                requestId: req.id,
                executionId: prepared.execution.id,
                err: auditError,
              },
              'manual order audit update failed after submission error',
            );
          });
          throw new TradeActionError(
            'MANUAL_REVIEW_REQUIRED',
            `${message} 最终状态可能尚未确认，请先刷新持仓和挂单，不要直接重试。`,
          );
        }
        // An "ok" envelope can still carry a per-order error.
        const statuses = (res as { response?: { data?: { statuses?: Array<{ error?: string }> } } })
          ?.response?.data?.statuses;
        const inspection = inspectOrderStatuses(statuses);
        if (inspection.kind === 'failed') {
          const message = humanizeHlError(inspection.error ?? 'Order failed', isBuilderDexOrder);
          await failManualExecution(prepared.execution.id, {
            code: 'ORDER_FAILED',
            message,
            response: res,
          });
          throw new TradeActionError('ORDER_FAILED', message);
        }
        if (inspection.kind === 'partial') {
          const message = `开仓可能已执行，但关联保护单未全部接受：${humanizeHlError(inspection.error ?? 'Unknown order error', isBuilderDexOrder)} 请勿直接重试；先检查持仓与挂单。`;
          await failManualExecution(prepared.execution.id, {
            code: 'ORDER_PARTIAL_FAILURE',
            message,
            response: res,
            reviewRequired: true,
          });
          throw new TradeActionError('ORDER_PARTIAL_FAILURE', message);
        }
        await completeManualExecution(prepared.execution.id, res).catch((auditError) => {
          // The exchange already accepted the request. Return success so the UI
          // refreshes positions; the durable submitting row prevents a replay.
          req.log.error(
            { requestId: req.id, executionId: prepared.execution.id, err: auditError },
            'manual order accepted but audit completion failed',
          );
        });
        // If this was a manual reduce-only fill (not placing triggers), best-effort
        // cancel orphaned reduceOnly TP/SL triggers once the asset is flat on-chain.
        const isReduceOnlyLimitFill =
          parsed.data.grouping === 'na' &&
          prepared.orders.length > 0 &&
          prepared.orders.every((o) => o.r === true && 'limit' in o.t) &&
          Boolean(statuses?.some((s) => s != null && typeof s === 'object' && 'filled' in s));
        if (isReduceOnlyLimitFill) {
          const closedAssetIds = new Set(prepared.orders.map((o) => o.a));
          await cleanupOrphanReduceOnlyTriggers({
            address: req.user.sub,
            exchange,
            closedAssetIds,
            log: req.log,
            requestId: req.id,
          });
        }
        return res;
      } catch (err) {
        return handleErr(err, req, reply);
      }
    },
  );

  // Cancel resting order(s).
  app.post(
    '/api/trading/cancel',
    { preHandler: [geoblockTrading, requireAuth, requireExpectedAccount] },
    async (req, reply) => {
      const parsed = cancelSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      try {
        requireLiveExecutorEnabled();
        const { exchange } = await userExchange(req.user.sub);
        const res = await withRetry429(() => exchange.cancel({ cancels: parsed.data.cancels }));
        const statuses = (
          res as {
            response?: { data?: { statuses?: Array<string | { error?: string }> } };
          }
        )?.response?.data?.statuses;
        const inspection = inspectCancelStatuses(statuses);
        if (inspection.kind === 'failed') {
          throw new TradeActionError(
            'ACTION_FAILED',
            humanizeHlError(inspection.error ?? 'Cancel order failed'),
          );
        }
        return res;
      } catch (err) {
        return handleErr(err, req, reply);
      }
    },
  );

  // Update leverage for an asset.
  app.post(
    '/api/trading/leverage',
    { preHandler: [geoblockTrading, requireAuth, requireExpectedAccount] },
    async (req, reply) => {
      const parsed = leverageSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      try {
        await requireLiveMutationReadiness(req.user.sub);
        const { exchange } = await userExchange(req.user.sub);
        const res = await withRetry429(() => exchange.updateLeverage(parsed.data));
        return res;
      } catch (err) {
        return handleErr(err, req, reply);
      }
    },
  );

  // Add / remove isolated margin.
  app.post(
    '/api/trading/isolated-margin',
    { preHandler: [geoblockTrading, requireAuth, requireExpectedAccount] },
    async (req, reply) => {
      const parsed = marginSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      try {
        await requireLiveMutationReadiness(req.user.sub);
        const { exchange } = await userExchange(req.user.sub);
        const res = await withRetry429(() => exchange.updateIsolatedMargin(parsed.data));
        return res;
      } catch (err) {
        return handleErr(err, req, reply);
      }
    },
  );
}
