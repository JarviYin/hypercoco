import type { ExecutionResult } from '../hyperliquid/executor.js';
import type { TradePlan } from '../hyperliquid/planner.js';
import { prisma } from '../lib/db.js';
import { logEventOnce } from '../lib/events.js';
import { logger } from '../lib/logger.js';
import { isTelegramNotifyConfigured, sendTelegramMessage } from '../lib/telegram-notify.js';
import type { PositionChange } from './diff.js';

/**
 * Copy-trade notifier + side helpers used by copy-engine.ts LIVE branch.
 *
 * Keeps copy-engine focused on the diff/sizing/execution flow; everything
 * that touches Telegram notifications or CopyTrade row construction lives here so a TG outage
 * or a Prisma schema tweak never breaks
 * the engine.
 */

type CopyTradeStatus = 'pending' | 'ok' | 'failed' | 'skipped';

function baseCopyTrade(args: {
  followId: string;
  eventKey: string;
  change: PositionChange;
  triggerType: 'open' | 'close' | 'modify';
}) {
  return {
    followId: args.followId,
    eventKey: args.eventKey,
    triggerOid: args.eventKey,
    triggerType: args.triggerType,
    coin: args.change.coin,
    side: args.change.side,
    triggeredAt: new Date(),
  };
}

function reasonCodeFor(reason: string): string {
  if (reason.startsWith('follow paused')) return 'FOLLOW_PAUSED';
  if (reason.includes('outside authorized theme')) return 'OUTSIDE_AUTHORIZED_THEME';
  if (reason.includes('ownership drift')) return 'POSITION_OWNERSHIP_DRIFT';
  if (reason.includes('partial reduce skipped')) return 'REDUCE_BELOW_MIN_NOTIONAL';
  if (reason.includes('sizing skipped')) return 'SIZING_SKIPPED';
  return 'COPY_SKIPPED';
}

function filledSize(actions: ExecutionResult['actions']): number | undefined {
  const size = actions.find((item) => item.step === 'order')?.filledSize;
  return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : undefined;
}

/** Persist the intent before any exchange call. */
export async function prepareCopyTrade(args: {
  followId: string;
  eventKey: string;
  executionId: string;
  expectedPrice: number;
  change: PositionChange;
  triggerType: 'open' | 'close' | 'modify';
}): Promise<void> {
  const base = baseCopyTrade(args);
  await prisma.copyTrade.upsert({
    where: { eventKey: args.eventKey },
    create: {
      ...base,
      executionId: args.executionId,
      requestId: args.executionId,
      expectedPrice: args.expectedPrice,
      leverageActionStatus: 'pending',
      orderActionStatus: 'pending',
      stopLossActionStatus: 'pending',
      submittedAt: new Date(),
    },
    update: {
      executionId: args.executionId,
      requestId: args.executionId,
      expectedPrice: args.expectedPrice,
    },
  });
}

/** Pull (status, oid) for a given action step out of executePlan's result. */
export function pickStatus(actions: ExecutionResult['actions'], step: string): CopyTradeStatus {
  const a = actions.find((x) => x.step === step);
  if (!a) return 'skipped';
  if (a.status === 'ok' || a.status === 'failed') return a.status;
  // 'simulated' shouldn't reach LIVE branch, but guard anyway
  return 'skipped';
}

export function pickOid(actions: ExecutionResult['actions'], step: string): string | undefined {
  const a = actions.find((x) => x.step === step);
  const oid = a?.oid ?? a?.mockOid;
  return oid != null ? String(oid) : undefined;
}

/**
 * Map a diff ChangeType to the CopyTrade.triggerType enum string.
 * MVP: 'open' covers both new positions and lead-side increases (both produce
 * a fresh follower entry). 'modify' = partial decrease. 'close' = full close.
 * 'flip' is rejected upstream and never reaches here.
 */
export function mapTriggerType(changeType: PositionChange['type']): 'open' | 'close' | 'modify' {
  switch (changeType) {
    case 'open':
    case 'increase':
      return 'open';
    case 'decrease':
      return 'modify';
    case 'close':
      return 'close';
    default:
      // 'flip' should never get here — caller filters first
      return 'open';
  }
}

/**
 * Reconcile a stale managed position when the live exchange account is proven
 * completely flat in `coin` (e.g. protective stop-loss fired or user closed
 * manually on Hyperliquid). Zeroing out the ledger prevents permanent open
 * deadlocks and repeated reduce failures without ever touching live exposure.
 */
export async function recordReconciledFlatClose(args: {
  followId: string;
  eventKey: string;
  coin: string;
  side: 'long' | 'short';
  sizeCoin: number;
  reason: string;
}): Promise<void> {
  const now = new Date();
  await prisma.copyTrade.upsert({
    where: { eventKey: args.eventKey },
    create: {
      followId: args.followId,
      eventKey: args.eventKey,
      triggerOid: args.eventKey,
      triggerType: 'close',
      coin: args.coin,
      side: args.side,
      triggeredAt: now,
      executedAt: now,
      leverageActionStatus: 'skipped',
      orderActionStatus: 'ok',
      stopLossActionStatus: 'skipped',
      filledSizeCoin: args.sizeCoin,
      errorMessage: args.reason,
      reasonCode: 'EXTERNAL_FLAT_RECONCILED',
      requestId: args.eventKey,
    },
    update: {
      filledSizeCoin: args.sizeCoin,
      errorMessage: args.reason,
      reasonCode: 'EXTERNAL_FLAT_RECONCILED',
      executedAt: now,
    },
  });
}

/** Write a CopyTrade row for a trade that DIDN'T even attempt execution
 *  (sizing rejected / unsupported lifecycle change / plan blocked). */
export async function recordSkippedCopyTrade(args: {
  followId: string;
  eventKey: string;
  change: PositionChange;
  triggerType: 'open' | 'close' | 'modify';
  reason: string;
  reasonCode?: string;
}): Promise<void> {
  const { eventKey, reason } = args;
  await prisma.copyTrade.upsert({
    where: { eventKey },
    create: {
      ...baseCopyTrade(args),
      leverageActionStatus: 'skipped',
      orderActionStatus: 'skipped',
      stopLossActionStatus: 'skipped',
      errorMessage: reason,
      reasonCode: args.reasonCode ?? reasonCodeFor(reason),
      requestId: eventKey,
    },
    update: {
      leverageActionStatus: 'skipped',
      orderActionStatus: 'skipped',
      stopLossActionStatus: 'skipped',
      errorMessage: reason,
      reasonCode: args.reasonCode ?? reasonCodeFor(reason),
      requestId: eventKey,
    },
  });
}

/** Write a CopyTrade row for an attempted-but-failed live execution. */
export async function recordFailedCopyTrade(args: {
  followId: string;
  eventKey: string;
  executionId?: string;
  change: PositionChange;
  triggerType: 'open' | 'close' | 'modify';
  partialActions?: ExecutionResult['actions'];
  /** Exact still-open base size when an opening partially survived a failed protective workflow. */
  remainingSizeCoin?: number;
  /** Explicit null suppresses linking an opening OID whose audit represents the gross, not remaining, fill. */
  copyOid?: string | null;
  errorMessage: string;
  reasonCode?: string;
}): Promise<void> {
  const { eventKey, executionId, partialActions, errorMessage } = args;
  const statusData = {
    leverageActionStatus: partialActions ? pickStatus(partialActions, 'updateLeverage') : 'failed',
    orderActionStatus: partialActions ? pickStatus(partialActions, 'order') : 'failed',
    stopLossActionStatus: partialActions ? pickStatus(partialActions, 'stopLoss') : 'failed',
    copyOid:
      args.copyOid !== undefined
        ? args.copyOid
        : partialActions
          ? pickOid(partialActions, 'order')
          : undefined,
    filledSizeCoin:
      args.remainingSizeCoin !== undefined
        ? args.remainingSizeCoin
        : partialActions
          ? filledSize(partialActions)
          : undefined,
    errorMessage,
    reasonCode: args.reasonCode ?? 'COPY_EXECUTION_FAILED',
    requestId: executionId ?? eventKey,
  };
  await prisma.copyTrade.upsert({
    where: { eventKey },
    create: {
      ...baseCopyTrade(args),
      executionId,
      ...statusData,
    },
    update: { executionId, ...statusData },
  });
}

/** Write a CopyTrade row for a fully executed live trade (all 3 actions ran). */
export async function recordCopyTrade(args: {
  followId: string;
  eventKey: string;
  executionId: string;
  change: PositionChange;
  triggerType: 'open' | 'close' | 'modify';
  result: ExecutionResult;
  reasonCode?: string;
  errorMessage?: string;
}): Promise<void> {
  const { followId, eventKey, executionId, result } = args;
  const orderStatus = pickStatus(result.actions, 'order');
  const statusData = {
    leverageActionStatus: pickStatus(result.actions, 'updateLeverage'),
    orderActionStatus: orderStatus,
    stopLossActionStatus: pickStatus(result.actions, 'stopLoss'),
    copyOid: pickOid(result.actions, 'order'),
    filledSizeCoin: filledSize(result.actions),
    executedAt: new Date(result.executedAt),
    errorMessage: args.errorMessage ?? null,
    reasonCode: args.reasonCode ?? null,
    requestId: executionId,
  };
  await prisma.copyTrade.upsert({
    where: { eventKey },
    create: {
      ...baseCopyTrade(args),
      executionId,
      ...statusData,
    },
    update: { executionId, ...statusData },
  });
  // Funnel milestone: user's first SUCCESSFUL copy (idempotent, once per user).
  if (orderStatus === 'ok') {
    const follow = await prisma.follow.findUnique({
      where: { id: followId },
      select: { userId: true },
    });
    if (follow) void logEventOnce({ type: 'first_copy', userId: follow.userId });
  }
}

async function chatIdForUser(userId: string): Promise<string | null> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { telegramChatId: true },
  });
  return u?.telegramChatId ?? null;
}

function fmtUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

const changeTypeZh: Record<PositionChange['type'], string> = {
  open: '开仓',
  increase: '加仓',
  decrease: '减仓',
  close: '平仓',
  flip: '反向',
};

const sideZh: Record<'long' | 'short', string> = {
  long: '多',
  short: '空',
};

export async function notifyCopyTradeSuccess(args: {
  userId: string;
  leadAddress: string;
  change: PositionChange;
  plan: TradePlan;
  result: ExecutionResult;
}): Promise<void> {
  const { userId, leadAddress, change, plan, result } = args;
  if (!isTelegramNotifyConfigured()) return;
  const chatId = await chatIdForUser(userId);
  if (!chatId) return;

  const action = changeTypeZh[change.type];
  const sd = sideZh[change.side];
  const tpLine =
    plan.derived.takeProfitPx != null ? `\n止盈: ${fmtUsd(plan.derived.takeProfitPx)}` : '';
  const slLine =
    plan.derived.stopLossPx != null ? `\n止损: ${fmtUsd(plan.derived.stopLossPx)}` : '';
  const oid = pickOid(result.actions, 'order') ?? '—';

  const msg =
    `✅ 跟单${action}成交\n\n` +
    `Lead: \`${shortAddr(leadAddress)}\`\n` +
    `${change.coin} ${sd} · ${fmtUsd(plan.derived.sizeUsd)} @ ${plan.derived.leverage}x\n` +
    `入场: ${fmtUsd(plan.derived.entryPx)}${slLine}${tpLine}\n` +
    `Order: \`${oid}\``;

  try {
    await sendTelegramMessage(chatId, msg);
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, chatId },
      'copy-engine notifier: success send failed',
    );
  }
}

/**
 * Success push for a risk-REDUCING copy (close / decrease). A close plan has no
 * meaningful entry/leverage/SL to report (it just unwinds the follower's
 * position), so this is a distinct, leaner message than the open card above —
 * reporting "$0 @ undefinedx" would be confusing.
 */
export async function notifyCopyReduceSuccess(args: {
  userId: string;
  leadAddress: string;
  change: PositionChange;
  result: ExecutionResult;
}): Promise<void> {
  const { userId, leadAddress, change, result } = args;
  if (!isTelegramNotifyConfigured()) return;
  const chatId = await chatIdForUser(userId);
  if (!chatId) return;

  const action = changeTypeZh[change.type]; // 平仓 / 减仓
  const sd = sideZh[change.side];
  const oid = pickOid(result.actions, 'order') ?? '—';

  const msg =
    `✅ 跟随 Lead ${action}\n\n` +
    `Lead: \`${shortAddr(leadAddress)}\`\n` +
    `已${action}你的 ${change.coin} ${sd}仓\n` +
    `Order: \`${oid}\``;

  try {
    await sendTelegramMessage(chatId, msg);
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, chatId },
      'copy-engine notifier: reduce-success send failed',
    );
  }
}

export async function notifyCopyTradeFailed(args: {
  userId: string;
  leadAddress: string;
  change: PositionChange;
  errorMessage: string;
}): Promise<void> {
  const { userId, leadAddress, change, errorMessage } = args;
  if (!isTelegramNotifyConfigured()) return;
  const chatId = await chatIdForUser(userId);
  if (!chatId) return;

  const action = changeTypeZh[change.type];
  const sd = sideZh[change.side];
  const msg =
    `❌ 跟单${action}失败\n\n` +
    `Lead: \`${shortAddr(leadAddress)}\`\n` +
    `${change.coin} ${sd}\n` +
    `原因: ${errorMessage}`;

  try {
    await sendTelegramMessage(chatId, msg);
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, chatId },
      'copy-engine notifier: failure send failed',
    );
  }
}

export async function notifyCopyGuardrail(args: {
  userId: string;
  leadAddress: string;
  coin?: string;
  reasonCode: string;
  message: string;
}): Promise<void> {
  const { userId, leadAddress, coin, reasonCode, message } = args;
  if (!isTelegramNotifyConfigured()) return;
  const chatId = await chatIdForUser(userId);
  if (!chatId) return;

  const coinLine = coin ? `\n标的: ${coin}` : '';
  const msg =
    `🛡️ 跟单风控保护触发 (${reasonCode})\n\n` +
    `Lead: \`${shortAddr(leadAddress)}\`${coinLine}\n` +
    `${message}`;

  try {
    await sendTelegramMessage(chatId, msg);
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, chatId, reasonCode },
      'copy-engine notifier: guardrail alert send failed',
    );
  }
}
