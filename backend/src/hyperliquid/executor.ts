import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { withRetry429 } from '../lib/retry.js';
import { loadAndUpgradeAgentKey } from '../live-agent/agent-key.js';
import {
  describeReadinessBlockers,
  getLiveReadiness,
  readinessBlockers,
} from '../live-agent/readiness.js';
import { attachPlanCloids, planCloid } from '../live-agent/request-hash.js';
import { markBuilderApproved } from '../onboarding/builder.js';
import { ExecutorError } from './confirm-gate.js';
import { exchangeFor } from './exchange.js';
import { feePolicy } from './fees.js';
import {
  fetchCoinReduceOnlyTriggerOids,
  isPositionFlatOnChain,
  maxBuilderFeeForHyperCoco,
  onChainAgentStatus,
} from './info.js';
import { type TradePlan, roundPxToValid } from './planner.js';

export interface ExecutionResult {
  planId: string;
  /** false when EXECUTOR_MODE=live and the on-chain submission completed. */
  simulated: boolean;
  executedAt: number;
  actions: Array<{
    step: string;
    status: 'ok' | 'simulated' | 'failed';
    mockOid?: number;
    oid?: number;
    filledSize?: number;
    error?: string;
  }>;
}

/**
 * Executes a confirmed trade plan. Two paths:
 *
 * 1. EXECUTOR_MODE != 'live' (default 'simulated'): no on-chain action,
 *    returns mock oids. Safe for development / staging.
 *
 * 2. EXECUTOR_MODE == 'live': signs and submits the 3-action package
 *    (updateLeverage → order(open w/ builder code) → order(reduceOnly SL))
 *    using the user's Agent Wallet private key (decrypted from KMS-style
 *    storage in User.agentKmsKeyId). Guard rails:
 *      - user must have agentApprovedAt and builderApproved both set
 *      - if open order succeeds but SL fails, an emergency reduceOnly
 *        market close is attempted to avoid a naked position
 *      - SL failure with successful emergency close throws
 *        NAKED_POSITION_EMERGENCY_CLOSED so the caller can surface a
 *        big warning to the user via Telegram
 *
 * The ConfirmGate has already deleted the plan from Redis before we
 * arrive here, so this function is the single point of "yes go".
 */
interface OpeningHooks {
  stillAuthorized: () => Promise<boolean>;
  persistFill: (size: number, oid?: number) => Promise<void>;
}

export async function executePlan(plan: TradePlan, hooks?: OpeningHooks): Promise<ExecutionResult> {
  if (env.EXECUTOR_MODE !== 'live') {
    return executeMock(plan);
  }
  // Make every live entry point (HTTP, Telegram, AI tools) use an exchange-level
  // deterministic identity. This does not retry an order; it makes an accidental
  // replay queryable/rejectable by cloid instead of creating a fresh identity.
  return executeLive(attachPlanCloids(plan), hooks);
}

function executeMock(plan: TradePlan): ExecutionResult {
  logger.warn(
    {
      planId: plan.id,
      address: plan.input.address,
      coin: plan.input.coin,
      side: plan.derived.side,
      sizeCoin: plan.derived.sizeCoin,
      sizeUsd: plan.derived.sizeUsd,
      leverage: plan.derived.leverage,
    },
    'hl-trading.executePlan: SIMULATED (EXECUTOR_MODE != live)',
  );
  return {
    planId: plan.id,
    simulated: true,
    executedAt: Date.now(),
    actions: plan.actions.map((a, i) => ({
      step: a.step,
      status: 'simulated' as const,
      mockOid: 9_000_000 + Math.floor(Math.random() * 1_000_000) + i,
    })),
  };
}

async function executeLive(plan: TradePlan, hooks?: OpeningHooks): Promise<ExecutionResult> {
  const requireCurrentConsent = async () => {
    if (hooks && !(await hooks.stillAuthorized())) {
      throw new ExecutorError(
        'LIVE_READINESS_REQUIRED',
        'Follow paused or authorization changed. No opening order was sent.',
      );
    }
  };
  // Central fail-closed guard for every real opening-order entry point. The MVP
  // route already checks this before its durable claim, but legacy Telegram/AI
  // callers also converge here and cannot bypass the per-user gate or operator
  // readiness when EXECUTOR_MODE is globally live. Reduce-only closes remain
  // available so a safety switch never traps a user in an existing position.
  if (plan.intent !== 'close') {
    const readiness = await getLiveReadiness(plan.input.address);
    const blockers = readinessBlockers(readiness);
    if (blockers.length > 0) {
      throw new ExecutorError(
        'LIVE_READINESS_REQUIRED',
        `真实交易尚未就绪：${describeReadinessBlockers(blockers)}。本次没有发送订单。`,
      );
    }
  }

  // 1) Preflight: load user + agent key
  const user = await prisma.user.findUnique({
    where: { address: plan.input.address.toLowerCase() },
    select: {
      id: true,
      agentApprovedAt: true,
      agentAddress: true,
      builderApproved: true,
      builderMaxFeeBps: true,
      referredBy: true,
      agentKmsKeyId: true,
    },
  });
  const baseWeb = env.PUBLIC_WEB_URL?.replace(/\/+$/, '');
  const onboardUrl = baseWeb ? `${baseWeb}/onboard` : '/onboard';
  if (!user || !user.agentApprovedAt) {
    throw new ExecutorError(
      'AGENT_NOT_APPROVED',
      `Agent Wallet 未授权。请去 ${onboardUrl} 完成 approveAgent。`,
    );
  }
  // Builder-fee approval is MANDATORY for OPENS: routing new exposure via
  // HyperCoco requires a one-time approveBuilderFee signature (/onboard) before
  // any opening order. CLOSES are always allowed — we never trap a user in a
  // position they can't exit via us. This doesn't affect their ability to trade
  // directly on app.hyperliquid.xyz, only our flow.
  const dbBuilderSufficient =
    user.builderApproved &&
    (user.builderMaxFeeBps == null || user.builderMaxFeeBps >= env.HYPERCOCO_BUILDER_FEE_BPS);
  if (feePolicy(user.referredBy) && !dbBuilderSufficient && plan.intent !== 'close') {
    // The DB flag is only written by the onboarding confirm path, so it can be
    // STALE (false, or an older lower-bps approval like 1bps when current fee
    // is 4bps). Verify against on-chain maxBuilderFee >= requiredTenthsBps.
    const requiredTenthsBps = Math.max(1, env.HYPERCOCO_BUILDER_FEE_BPS * 10);
    const onChainTenthsBps = await maxBuilderFeeForHyperCoco(plan.input.address);
    if (onChainTenthsBps >= requiredTenthsBps) {
      await markBuilderApproved(plan.input.address, Math.floor(onChainTenthsBps / 10));
      logger.info(
        { address: plan.input.address, onChainTenthsBps },
        'executor.live: builder approval reconciled from chain (DB flag was stale)',
      );
    } else {
      throw new ExecutorError(
        'BUILDER_NOT_APPROVED',
        `需先完成 builder fee 授权才能通过 HyperCoco 开仓（一次性签名，${(env.HYPERCOCO_BUILDER_FEE_BPS / 100).toFixed(2).replace(/\.?0+$/, '')}% 手续费）。去 ${onboardUrl} 走完授权即可。`,
      );
    }
  }
  if (!user.agentKmsKeyId) {
    throw new ExecutorError('AGENT_KEY_MISSING', 'Agent 私钥缺失。');
  }

  // A persisted opening plan must still match today's builder address and fee
  // policy when it reaches the exchange. This prevents an old preview from
  // charging a stale operator or referral rate. A reduce-only exit intentionally
  // drops its old builder field so a policy change never blocks or misattributes
  // an exit.
  const orderAction = plan.actions.find((action) => action.step === 'order');
  if (!orderAction) throw new ExecutorError('ORDER_FAILED', '订单计划缺少主订单。');
  const plannedOrderPayload = orderAction.payload as Parameters<typeof exchange.order>[0];
  if (plan.intent !== 'close') {
    const currentFeePolicy = feePolicy(user.referredBy);
    if (!currentFeePolicy && plannedOrderPayload.builder) {
      throw new ExecutorError(
        'BUILDER_FEE_POLICY_MISMATCH',
        'Builder fee settings changed. Refresh the plan.',
      );
    }
    if (currentFeePolicy) {
      const plannedBuilder = (plannedOrderPayload as { builder?: { b?: unknown; f?: unknown } })
        .builder;
      const builderMatches =
        typeof plannedBuilder?.b === 'string' &&
        plannedBuilder.b.toLowerCase() === currentFeePolicy.builder &&
        plannedBuilder.f === currentFeePolicy.chargedTenths;
      if (!builderMatches) {
        throw new ExecutorError(
          'BUILDER_FEE_POLICY_MISMATCH',
          '订单预览中的 Builder 手续费规则已变化。为避免按过期规则开仓，本次没有发送订单，请重新预览并确认。',
        );
      }
    }
  }

  const agentPrivateKey = await loadAndUpgradeAgentKey({
    userId: user.id,
    encryptedKey: user.agentKmsKeyId,
  });
  const exchange = exchangeFor(agentPrivateKey);
  const actions: ExecutionResult['actions'] = [];

  // Reconcile the DB agentApprovedAt flag against HL's on-chain agent registry
  // BEFORE any signed action. HL prunes API wallets when they expire (default
  // 90 days) or when the registering account no longer holds funds; afterwards
  // every agent-signed action (including updateLeverage below) fails with the
  // cryptic "User or API Wallet 0x… does not exist". Fail with an actionable
  // message instead — and do it for closes too, since they use the same agent.
  if (user.agentAddress) {
    const onChain = await onChainAgentStatus(plan.input.address, user.agentAddress);
    if (onChain.known && !onChain.registered) {
      const reason = onChain.expired ? '已过期（90 天默认有效期）' : '未在链上生效（可能已被清除）';
      throw new ExecutorError(
        'AGENT_NOT_REGISTERED',
        `Hyperliquid 已不识别你的 Agent Wallet 授权（${reason}）。请重新去 ${onboardUrl} 走一次 Agent 授权签名即可恢复（资金与仓位不受影响）；如需立即平仓，可暂时直接去 app.hyperliquid.xyz 操作。本次没有发送任何订单。`,
      );
    }
  }

  // NOTE: we deliberately do NOT preflight perp margin here. In unified-account
  // mode (HL's default for new accounts since 2026-04) the perp clearinghouse
  // reports accountValue/withdrawable = 0 even though the user's combined balance
  // fully backs the order — so any "perp free < required" preflight would falsely
  // block the majority of users. We let HL be the source of truth: it crosses
  // spot→perp automatically for unified/portfolio-margin accounts, and rejects
  // only genuine shortfalls (or legacy "standard" accounts whose spot doesn't
  // back perp). The order catch below translates HL's raw "Insufficient margin"
  // into a friendly, actionable message. NOTE 2: Agent keys cannot move funds
  // (usdClassTransfer is a master-signed action), so we can't auto-bridge anyway.

  // 2) updateLeverage — ABORT an opening plan if this fails. A reduce-only close
  // must never be blocked by an unrelated setting update. In particular, close
  // plans preserve a position's existing isolated/cross mode and do not try to
  // rewrite it as the exchange default.
  if (plan.intent !== 'close') {
    const settings = plan.actions.find((action) => action.step === 'updateLeverage')?.payload;
    if (
      typeof settings?.isCross !== 'boolean' ||
      settings.asset !== plan.coinMeta.assetIndex ||
      settings.leverage !== plan.derived.leverage ||
      (settings.isCross && plan.coinMeta.onlyIsolated)
    ) {
      throw new ExecutorError(
        'LEVERAGE_FAILED',
        'Reviewed leverage settings are missing or invalid.',
      );
    }
    const isCross = settings.isCross;
    await requireCurrentConsent();
    try {
      await withRetry429(() =>
        exchange.updateLeverage({
          asset: plan.coinMeta.assetIndex,
          isCross,
          leverage: plan.derived.leverage,
        }),
      );
      actions.push({ step: 'updateLeverage', status: 'ok' });
    } catch (err) {
      const m = (err as Error).message;
      logger.error({ planId: plan.id, err: m }, 'executor.live: updateLeverage failed (aborting)');
      actions.push({ step: 'updateLeverage', status: 'failed', error: m });
      if (m.includes('does not exist')) {
        // HL reports the recovered signer when it has no account/agent registry
        // entry — the agent authorization expired or was pruned (see preflight).
        throw new ExecutorError('AGENT_NOT_REGISTERED', agentNotRegisteredMessage(m));
      }
      throw new ExecutorError(
        'LEVERAGE_FAILED',
        `设置杠杆失败，已取消下单（未产生任何仓位）。请稍后重试。原因：${m}`,
      );
    }
  }

  // 3) Open order with builder code
  let openOid: number | undefined;
  let filledSz = 0;
  try {
    const { builder: _staleBuilder, ...closePayload } =
      plannedOrderPayload as typeof plannedOrderPayload & {
        builder?: unknown;
      };
    const openPayload = plan.intent === 'close' ? closePayload : plannedOrderPayload;
    const res = await withRetry429(async () => {
      if (plan.intent !== 'close') await requireCurrentConsent();
      return exchange.order(openPayload);
    });
    // An IOC open can return ok with zero fill (no resting price crossed).
    // Treating that as a position and then trying to attach a reduceOnly
    // stop produces a scary "STOPLOSS_FAILED" even though nothing opened.
    // Detect the no-fill and stop cleanly instead.
    filledSz = extractFilledSize(res);
    if (filledSz <= 0) {
      actions.push({ step: 'order', status: 'failed', error: 'IOC 未成交（无对手价）' });
      throw new ExecutorError(
        'ORDER_NOT_FILLED',
        '开仓未成交：IOC 限价单在当前 mark price 没匹配到对手盘，未产生任何仓位。可稍后重试，或把开仓方式改成市价吃单。',
      );
    }
    actions.push({ step: 'order', status: 'ok', oid: extractOid(res), filledSize: filledSz });
    openOid = extractOid(res);
    if (hooks && plan.intent !== 'close') {
      // Start the checkpoint immediately. Protection must not wait on database I/O.
      void hooks.persistFill(filledSz, openOid).catch(() => {
        logger.error(
          { planId: plan.id, openOid },
          'Opening fill checkpoint unavailable. Reconcile by cloid.',
        );
      });
    }
    logger.info(
      { planId: plan.id, oid: openOid, filledSz, sizeCoin: plan.derived.sizeCoin },
      'executor.live: open order filled',
    );
  } catch (err) {
    // Re-throw our own friendly errors (e.g. ORDER_NOT_FILLED from the
    // zero-fill check above) without down-grading them to ORDER_FAILED.
    if (err instanceof ExecutorError) throw err;
    const m = (err as Error).message;
    logger.error({ planId: plan.id, err: m }, 'executor.live: order failed');
    actions.push({ step: 'order', status: 'failed', error: m });
    // HL rejects a non-marketable IOC with this exact message. With the
    // marketable open price (entry +/- 1%) this should no longer happen, but
    // keep a friendly fallback in case the book is momentarily empty.
    if (m.includes('could not immediately match')) {
      throw new ExecutorError(
        'ORDER_NOT_FILLED',
        '开仓未成交：当前盘口没有可立即成交的对手盘，请稍后重试。',
      );
    }
    if (m.includes('does not exist')) {
      throw new ExecutorError('AGENT_NOT_REGISTERED', agentNotRegisteredMessage(m));
    }
    // Translate HL's cryptic "Insufficient margin ... asset=N" into a human,
    // actionable message. Most often this is a legacy "standard"-mode account
    // whose spot USDC doesn't back perp; the cleanest fix is to enable Unified
    // Account mode (HL's default), which makes spot auto-collateralize perp.
    if (m.includes('Insufficient margin')) {
      throw new ExecutorError(
        'INSUFFICIENT_MARGIN',
        '保证金不足，下单未成交。若你的资金在现货(Spot)账户：在 Hyperliquid 右上角开启「统一账户(Unified)」模式即可让现货自动给合约做保证金（一劳永逸），或把 USDC 转入合约账户。也可以减小仓位 / 降低杠杆后重试。',
      );
    }
    throw new ExecutorError('ORDER_FAILED', m);
  }

  // 4) Stop-loss (if present in plan)
  // Preserve the reviewed plan for auditing. Both protection orders cover only
  // the increment actually filled, never an unrelated position in this asset.
  const protectionPayload = (step: 'stopLoss' | 'takeProfit') => {
    const source = plan.actions.find((item) => item.step === step)?.payload as
      | Parameters<typeof exchange.order>[0]
      | undefined;
    const trigger = source?.orders[0];
    if (
      !source ||
      source.orders.length !== 1 ||
      !trigger?.r ||
      trigger.a !== plan.coinMeta.assetIndex ||
      trigger.b !== (plan.derived.side === 'short')
    )
      throw new Error('Invalid protective order');
    return { ...source, orders: [{ ...trigger, s: String(filledSz) }] };
  };
  if (plan.derived.stopLossPx != null) {
    try {
      const slPayload = protectionPayload('stopLoss');
      const slRes = await withRetry429(() => exchange.order(slPayload));
      assertTriggerAccepted(slRes);
      actions.push({ step: 'stopLoss', status: 'ok', oid: extractOid(slRes) });
      logger.info({ planId: plan.id }, 'executor.live: stop-loss placed');
    } catch (slErr) {
      logger.error(
        { planId: plan.id, err: (slErr as Error).message, openOid },
        'executor.live: stopLoss failed — attempting emergency reduceOnly close',
      );
      // Emergency close: reduceOnly IOC in the opposite direction. HL has no
      // true market order — you submit a marketable limit far through the
      // book so it fills immediately against the best price. p:'0' is NOT
      // valid (rejected as "invalid price"); we cross 10% through the entry
      // and snap to a valid tick.
      try {
        const isCloseBuy = plan.derived.side === 'short'; // short → buy to close
        const rawClosePx = isCloseBuy ? plan.derived.entryPx * 1.1 : plan.derived.entryPx * 0.9;
        const closePx = roundPxToValid(rawClosePx, plan.coinMeta.szDecimals);
        const emergencyPayload = {
          orders: [
            {
              a: plan.coinMeta.assetIndex,
              b: isCloseBuy,
              p: String(closePx),
              // An IOC can partially fill. Only close the amount proven by the
              // exchange response, never the planned size, which could reduce
              // an unrelated position in the same asset.
              s: String(filledSz),
              r: true,
              t: { limit: { tif: 'Ioc' as const } },
              c: planCloid(plan.id, 'emergency-close'),
            },
          ],
          grouping: 'na' as const,
        };
        const closeRes = await withRetry429(() => exchange.order(emergencyPayload));
        const closedSize = extractFilledSize(closeRes);
        const closeOid = extractOid(closeRes);
        const exposure = { filledSize: filledSz, oid: openOid, closedSize, closeOid };
        // A successful exchange envelope does not prove an IOC fully filled.
        // Keep the incident reconcilable until the exact opening exposure is
        // covered by the emergency close.
        if (closedSize !== filledSz || closeOid == null) {
          actions.push({
            step: 'emergencyClose',
            status: 'failed',
            oid: closeOid,
            filledSize: closedSize,
            error: `Emergency close filled ${closedSize} of ${filledSz}.`,
          });
          throw new ExecutorError(
            'STOPLOSS_FAILED',
            `止损单失败，紧急平仓仅成交 ${closedSize}/${filledSz}。立即去 HL UI 检查仓位。`,
            exposure,
          );
        }
        actions.push({
          step: 'emergencyClose',
          status: 'ok',
          oid: closeOid,
          filledSize: closedSize,
        });
        actions.push({
          step: 'stopLoss',
          status: 'failed',
          error: `SL failed (${(slErr as Error).message}). Position emergency-closed.`,
        });
        throw new ExecutorError(
          'NAKED_POSITION_EMERGENCY_CLOSED',
          `止损单失败，已紧急市价平仓。原错误：${(slErr as Error).message}`,
          exposure,
        );
      } catch (closeErr) {
        if (closeErr instanceof ExecutorError) throw closeErr;
        logger.error(
          { planId: plan.id, err: (closeErr as Error).message },
          'executor.live: EMERGENCY close also failed — naked position open',
        );
        actions.push({
          step: 'stopLoss',
          status: 'failed',
          error: `SL failed AND emergency close failed: ${(closeErr as Error).message}`,
        });
        throw new ExecutorError(
          'STOPLOSS_FAILED',
          `止损 + 紧急平仓都失败！立即去 HL UI 检查仓位！${(closeErr as Error).message}`,
          { filledSize: filledSz, oid: openOid, closedSize: 0 },
        );
      }
    }
  }

  // 5) Take-profit (best-effort). Unlike the stop-loss, a failure here does
  //    NOT trigger an emergency close — the position still has its stop-loss
  //    protection, so we just warn. Look it up by step (not index): when
  //    there is no stop-loss the take-profit lands at index 2, so a fixed
  //    index would grab the wrong payload.
  const tpAction = plan.actions.find((a) => a.step === 'takeProfit');
  if (plan.derived.takeProfitPx != null && tpAction) {
    try {
      const tpPayload = protectionPayload('takeProfit');
      const tpRes = await withRetry429(() => exchange.order(tpPayload));
      assertTriggerAccepted(tpRes);
      actions.push({ step: 'takeProfit', status: 'ok', oid: extractOid(tpRes) });
      logger.info({ planId: plan.id }, 'executor.live: take-profit placed');
    } catch (tpErr) {
      logger.warn(
        { planId: plan.id, err: (tpErr as Error).message },
        'executor.live: take-profit failed (non-fatal, position still has stop-loss)',
      );
      actions.push({ step: 'takeProfit', status: 'failed', error: (tpErr as Error).message });
    }
  }

  // 6) Orphan SL/TP cleanup after a full close (best-effort, never throws).
  //    Standalone `grouping: 'na'` reduceOnly trigger orders don't auto-cancel
  //    when a position is closed manually or via copy-engine. Only sweep once
  //    on-chain state confirms the coin is completely flat so partial reduces
  //    always keep their stop-loss protection intact.
  if (plan.intent === 'close') {
    try {
      const flat = await isPositionFlatOnChain(plan.input.address, plan.coinMeta.coin);
      if (flat) {
        const staleOids = await fetchCoinReduceOnlyTriggerOids(
          plan.input.address,
          plan.coinMeta.coin,
        );
        if (staleOids.length > 0) {
          await withRetry429(() =>
            exchange.cancel({
              cancels: staleOids.map((o) => ({ a: plan.coinMeta.assetIndex, o })),
            }),
          );
          logger.info(
            { planId: plan.id, coin: plan.coinMeta.coin, cancelledOids: staleOids },
            'executor.live: cancelled orphan reduceOnly triggers after full close',
          );
        }
      }
    } catch (cleanErr) {
      logger.warn(
        { planId: plan.id, coin: plan.coinMeta.coin, err: (cleanErr as Error).message },
        'executor.live: orphan trigger cleanup failed (non-fatal)',
      );
    }
  }

  return {
    planId: plan.id,
    simulated: false,
    executedAt: Date.now(),
    actions,
  };
}

function assertTriggerAccepted(res: unknown) {
  const status = (res as { response?: { data?: { statuses?: unknown[] } } })?.response?.data
    ?.statuses?.[0];
  if (extractOid(res) == null && status !== 'waitingForTrigger')
    throw new Error('No protective order acknowledgement');
}

function extractFilledSize(res: unknown): number {
  const statuses = (res as { response?: { data?: { statuses?: unknown[] } } })?.response?.data
    ?.statuses;
  const first = statuses?.[0] as { filled?: { totalSz?: string }; error?: string } | undefined;
  if (first?.error) return 0;
  const sz = first?.filled?.totalSz;
  if (!sz || !Number.isFinite(Number(sz)) || Number(sz) < 0) {
    throw new Error('Missing or invalid IOC fill quantity');
  }
  return Number(sz);
}

/**
 * Friendly message for HL's "User or API Wallet 0x… does not exist" rejection:
 * the recovered signer (our Agent Wallet) has no account / agent-registry entry
 * on the network — the approveAgent authorization expired (90-day default) or
 * was pruned by HL. Guides the user to re-approve without leaking protocol jargon.
 */
function agentNotRegisteredMessage(raw: string): string {
  const failing = raw.match(/0x[a-fA-F0-9]{40}/)?.[0] ?? '';
  const who = failing ? ` ${failing}` : '';
  const baseWeb = env.PUBLIC_WEB_URL?.replace(/\/+$/, '');
  const onboardUrl = baseWeb ? `${baseWeb}/onboard` : '/onboard';
  return `Hyperliquid 已不识别执行钱包${who}：Agent Wallet 授权已过期或失效（HL 默认 90 天有效期，或账户曾无资金导致授权被清除）。请重新去 ${onboardUrl} 完成一次 Agent 授权签名即可恢复（资金与仓位不受影响）；如需立即平仓，可暂时直接去 app.hyperliquid.xyz 操作。本次没有发送任何订单。`;
}

function extractOid(res: unknown): number | undefined {
  const statuses = (res as { response?: { data?: { statuses?: unknown[] } } })?.response?.data
    ?.statuses;
  if (!Array.isArray(statuses) || statuses.length === 0) return undefined;
  const first = statuses[0] as {
    resting?: { oid?: number };
    filled?: { oid?: number };
  };
  return first?.resting?.oid ?? first?.filled?.oid;
}
