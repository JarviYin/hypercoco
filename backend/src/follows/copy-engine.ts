import { randomUUID } from 'node:crypto';
import { getAccountSummary, getPositions } from '../hyperliquid/account.js';
import { ExecutorError } from '../hyperliquid/confirm-gate.js';
import { type ExecutionResult, executePlan } from '../hyperliquid/executor.js';
import { feePolicy, feeSnapshot } from '../hyperliquid/fees.js';
import {
  NoPositionError,
  type TradePlan,
  planClosePosition,
  planTrade,
} from '../hyperliquid/planner.js';
import { isHip3RwaCoin } from '../leads/hip3-rwa.js';
import { alertAdmins } from '../lib/admin-alert.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import { isTransientReadError, sanitizeUpstreamError } from '../lib/retry.js';
import { recordRuntimeHealth } from '../lib/runtime-health.js';
import {
  claimTradeExecution,
  completeTradeExecution,
  failTradeExecution,
  ownedPreparedExecution,
  prepareTradeExecution,
} from '../live-agent/execution-store.js';
import { effectiveCopyEngineMode } from '../live-agent/release-gates.js';
import {
  attachPlanCloids,
  openingPlanCloid,
  tradePlanRequestHash,
} from '../live-agent/request-hash.js';
import {
  type LeadPositionSnapshot,
  type PositionChange,
  diffPositions,
  toSnapshotMap,
} from './diff.js';
import {
  copyEventKey,
  copyPlanId,
  createLeadSnapshot,
  decodeLeadSnapshot,
} from './event-identity.js';
import {
  DEFAULT_FOLLOW_V21_CONFIG,
  type FollowV21Config,
  markFollowFreshSynced,
  readExecutionConfigs,
  writeFollowV21Config,
} from './follow-config.js';
import {
  SUPPORTED_LIVE_COPY_AUTHORIZATION_VERSIONS,
  isSupportedLiveAuthorizationVersion,
} from './live-authorization.js';
import {
  type ManagedPositionResult,
  evaluateManagedCloseOutcome,
  managedPositionsFromRows,
} from './managed-close.js';
import {
  mapTriggerType,
  notifyCopyGuardrail,
  notifyCopyReduceSuccess,
  notifyCopyTradeFailed,
  notifyCopyTradeSuccess,
  prepareCopyTrade,
  recordCopyTrade,
  recordFailedCopyTrade,
  recordReconciledFlatClose,
  recordSkippedCopyTrade,
} from './notifier.js';
import {
  accountCopyPositionsInSync,
  copyPositionInSync,
  managedReduceSize,
} from './position-ownership.js';
import {
  MIN_NOTIONAL_USD,
  type SizingResult,
  computeIncreaseTargetSize,
  computeTargetSize,
} from './sizing.js';
import { isRiskIncreaseWithinScope } from './theme-scope.js';

/**
 * Copy-trade engine — position-diff poller (product decision 2026-05-22).
 *
 * Per tick:
 *   1. Load enabled Follows (+ smartMoney + user).
 *   2. Group by lead address; fetch each lead's positions + equity once.
 *   3. Diff against the last snapshot (Redis) → net position changes.
 *   4. For each (change × follower): size the mirror order (equity-proportional)
 *      and place an authorized real order through the durable execution ledger.
 *
 * Mirrors watchlist-monitor.ts's structure; swaps "Telegram alert" for
 * "compute + record/place mirror order".
 *
 * COPY_ENGINE_MODE remains default-off. The worker never creates hypothetical
 * follows: only rows with explicit versioned live consent are eligible.
 */

const SNAPSHOT_TTL_S = 3600; // lead snapshot lives 1h between ticks
const snapKey = (addr: string): string => `copyeng:lead:${addr.toLowerCase()}`;
// A lead can have followers with different transient read failures. Advancing
// one shared cursor after only some have acted makes a later change ambiguous
// for the followers that already executed. Keep each consent's cursor
// independent and retain the old lead key only as a one-time migration seed.
export const followSnapshotKey = (followId: string, addr: string): string =>
  `copyeng:follow:${followId}:lead:${addr.toLowerCase()}`;

const TICK_LOCK_KEY = 'copyeng:tick:lock';
export const leadLockKey = (addr: string): string => `copyeng:lock:${addr.toLowerCase()}`;
export const slCooldownKey = (followId: string, coin: string): string =>
  `follow:slcd:${followId}:${coin}`;
const SL_COOLDOWN_PREFIX = 'slcd:';
export const LEAD_DRIFT_MAX_DD = 0.3;
export const LEAD_DRIFT_MAX_STALE_HOURS = 24;
const DAILY_LOSS_WINDOW_MS = 24 * 60 * 60 * 1000;
const GUARDRAIL_NOTIFY_TTL_S = 3600;
const SL_DRIFT_NOTIFY_TTL_S = 1800;
const TRANSIENT_ALERT_STREAK_THRESHOLD = 3;
const consecutiveLeadFailures = new Map<string, number>();
const CLOSE_REQUEST_LEASE_MS = 15 * 60_000;
const RETRYABLE_CLOSE_BLOCKERS = [
  'COPY_ENGINE_MODE_NOT_LIVE',
  'EXECUTOR_MODE_NOT_LIVE',
  'CLOSE_REQUEST_LEASE_EXPIRED',
  'CLOSE_REQUEST_LEASE_LOST',
];
// Release only if we still own the lock — compare-and-delete, atomic via Lua so
// we never delete a lock another tick acquired after ours expired.
const RELEASE_LOCK_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

function buildLeadPositionSnapshots(
  positions: ReadonlyArray<{
    coin: string;
    side: 'long' | 'short';
    size: string;
    positionValue: string;
    entryPx?: string;
    leverage: { value: number };
  }>,
): LeadPositionSnapshot[] {
  return positions.map((p) => {
    const parsedEntry = p.entryPx != null ? Number(p.entryPx) : Number.NaN;
    return {
      coin: p.coin,
      side: p.side,
      size: Math.abs(Number(p.size)),
      notionalUsd: Math.abs(Number(p.positionValue)),
      leverage: p.leverage.value,
      ...(Number.isFinite(parsedEntry) && parsedEntry > 0 ? { entryPx: parsedEntry } : {}),
    };
  });
}

async function fetchFollowerSizingBasis(
  followerAddress: string,
): Promise<
  { ok: true; equityUsd: number; availableMarginUsd: number } | { ok: false; error: string }
> {
  try {
    const fs = await getAccountSummary(followerAddress);
    const totalEquity = Number(fs.totalEquity);
    const availMargin = Number(fs.perpCollateralAvailable);
    const equityUsd = Number.isFinite(totalEquity) && totalEquity > 0 ? totalEquity : availMargin;
    const availableMarginUsd = Number.isFinite(availMargin) ? availMargin : equityUsd;
    if (!Number.isFinite(equityUsd) || !Number.isFinite(availableMarginUsd)) {
      return { ok: false, error: 'non-finite follower account summary' };
    }
    return { ok: true, equityUsd, availableMarginUsd };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export function evaluateEntryPriceDrift(input: {
  side: 'long' | 'short';
  leadEntryPx: number;
  markPx: number;
  maxEntryDriftPct: number;
}): { exceeded: boolean; driftPct: number } {
  if (
    !Number.isFinite(input.leadEntryPx) ||
    input.leadEntryPx <= 0 ||
    !Number.isFinite(input.markPx) ||
    input.markPx <= 0 ||
    !Number.isFinite(input.maxEntryDriftPct) ||
    input.maxEntryDriftPct <= 0
  ) {
    return { exceeded: false, driftPct: 0 };
  }
  // Only adverse drift blocks entry (higher mark on long, lower mark on short).
  const rawDrift =
    input.side === 'long'
      ? (input.markPx - input.leadEntryPx) / input.leadEntryPx
      : (input.leadEntryPx - input.markPx) / input.leadEntryPx;
  const driftPct = Math.max(0, rawDrift);
  return { exceeded: driftPct > input.maxEntryDriftPct + 1e-9, driftPct };
}

export function evaluateLeadStyleDrift(input: {
  maxDrawdown30d?: number | string | { toString(): string } | null;
  lastSyncedAt?: Date | string | null;
  leadPositionLeverage?: number | null;
  followMaxLeverage: number;
  nowMs?: number;
}): { drifted: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.maxDrawdown30d != null) {
    const rawDd = Number(input.maxDrawdown30d);
    if (Number.isFinite(rawDd) && rawDd > 0) {
      const ddFraction = rawDd > 1 ? rawDd / 100 : rawDd;
      if (ddFraction > LEAD_DRIFT_MAX_DD) {
        reasons.push(`lead 30d drawdown ${(ddFraction * 100).toFixed(1)}% > 30%`);
      }
    }
  }
  if (input.lastSyncedAt != null) {
    const syncedMs = new Date(input.lastSyncedAt).getTime();
    const now = input.nowMs ?? Date.now();
    if (Number.isFinite(syncedMs) && now - syncedMs > LEAD_DRIFT_MAX_STALE_HOURS * 3_600_000) {
      const staleHours = ((now - syncedMs) / 3_600_000).toFixed(1);
      reasons.push(`lead metrics stale ${staleHours}h > ${LEAD_DRIFT_MAX_STALE_HOURS}h`);
    }
  }
  const levThreshold = Math.max(input.followMaxLeverage * 2, 15);
  if (
    input.leadPositionLeverage != null &&
    Number.isFinite(input.leadPositionLeverage) &&
    input.leadPositionLeverage > levThreshold
  ) {
    reasons.push(`lead leverage ${input.leadPositionLeverage}x > ${levThreshold}x cap`);
  }
  return { drifted: reasons.length > 0, reasons };
}

async function setPostSlCooldown(
  followId: string,
  coin: string,
  slCooldownMinutes: number,
): Promise<void> {
  if (!Number.isFinite(slCooldownMinutes) || slCooldownMinutes <= 0) return;
  const ttlSec = Math.max(1, Math.round(slCooldownMinutes * 60));
  await redis
    .set(
      slCooldownKey(followId, coin),
      `${SL_COOLDOWN_PREFIX}${new Date().toISOString()}`,
      'EX',
      ttlSec,
    )
    .catch((err) => {
      logger.warn(
        { followId, coin, err: (err as Error).message },
        'copy-engine: failed to set post-SL cooldown',
      );
    });
}

async function isSlCooldownActive(followId: string, coin: string): Promise<boolean> {
  try {
    const val = await redis.get(slCooldownKey(followId, coin));
    return typeof val === 'string' && val.startsWith(SL_COOLDOWN_PREFIX);
  } catch {
    return false;
  }
}

async function sumRolling24hRealizedNetPnlUsd(followId: string): Promise<number> {
  const since = new Date(Date.now() - DAILY_LOSS_WINDOW_MS);
  const rows = await prisma.copyTrade.findMany({
    where: {
      followId,
      orderActionStatus: 'ok',
      triggeredAt: { gte: since },
    },
    select: {
      realizedPnlUsd: true,
      feeUsd: true,
      netPnlUsd: true,
    },
  });
  let total = 0;
  for (const row of rows) {
    if (row.netPnlUsd != null && Number.isFinite(Number(row.netPnlUsd))) {
      total += Number(row.netPnlUsd);
    } else if (row.realizedPnlUsd != null || row.feeUsd != null) {
      const realized =
        row.realizedPnlUsd != null && Number.isFinite(Number(row.realizedPnlUsd))
          ? Number(row.realizedPnlUsd)
          : 0;
      const fee =
        row.feeUsd != null && Number.isFinite(Number(row.feeUsd)) ? Number(row.feeUsd) : 0;
      total += realized - fee;
    }
  }
  return total;
}

async function autoPauseFollowForGuardrail(args: {
  follow: CopyFollow;
  followConfig?: FollowV21Config;
  leadAddr: string;
  coin?: string;
  reasonCode: 'DAILY_LOSS_LIMIT_REACHED' | 'LEAD_STYLE_DRIFT_PAUSED';
  detailMessage: string;
}): Promise<void> {
  const { follow, followConfig, leadAddr, coin, reasonCode, detailMessage } = args;
  const pauseResult = await prisma.follow
    .updateMany({
      where: {
        id: follow.id,
        state: 'active',
        authorizationRevision: follow.authorizationRevision,
      },
      data: { state: 'paused', pausedAt: new Date(), authorizationRevision: { increment: 1 } },
    })
    .catch((err) => {
      logger.warn(
        { followId: follow.id, reasonCode, err: (err as Error).message },
        'copy-engine: failed to persist guardrail auto-pause state',
      );
      return { count: 0 };
    });
  if (pauseResult.count !== 1) return;
  const nextRevision = follow.authorizationRevision + 1;
  follow.state = 'paused';
  follow.authorizationRevision = nextRevision;
  if (followConfig) {
    followConfig.lastAutoPauseReason = reasonCode;
  }
  await writeFollowV21Config(follow.id, { lastAutoPauseReason: reasonCode }, nextRevision).catch(
    (err) => {
      logger.warn(
        { followId: follow.id, reasonCode, err: (err as Error).message },
        'copy-engine: failed to persist lastAutoPauseReason',
      );
    },
  );
  const notifyKey = `follow:notify:autopause:${follow.id}:${reasonCode}`;
  const acquired = await redis
    .set(notifyKey, '1', 'EX', GUARDRAIL_NOTIFY_TTL_S, 'NX')
    .catch(() => 'OK');
  if (acquired === 'OK') {
    await notifyCopyGuardrail({
      userId: follow.user.id,
      leadAddress: leadAddr,
      coin,
      reasonCode,
      message: `${detailMessage}\n已自动暂停新开仓（已有仓位的跟随减仓/平仓与止损仍正常保护）。`,
    }).catch(() => {});
  }
}

interface ManagedCloseLease {
  requestId: string;
  token: string;
}

async function managedCloseLeaseBlocker(
  followId: string,
  lease: ManagedCloseLease,
): Promise<{ code: string; message: string } | null> {
  if (effectiveCopyEngineMode(env.COPY_ENGINE_MODE) !== 'live') {
    return { code: 'COPY_ENGINE_MODE_NOT_LIVE', message: 'COPY_ENGINE_MODE is not live' };
  }
  if (env.EXECUTOR_MODE !== 'live') {
    return { code: 'EXECUTOR_MODE_NOT_LIVE', message: 'EXECUTOR_MODE is not live' };
  }
  const current = await prisma.follow.findUnique({
    where: { id: followId },
    select: {
      state: true,
      closeRequestId: true,
      closeManagedStatus: true,
      closeManagedLeaseToken: true,
      closeManagedLeaseExpiresAt: true,
    },
  });
  if (
    current?.state !== 'close_requested' ||
    current.closeRequestId !== lease.requestId ||
    current.closeManagedStatus !== 'processing' ||
    current.closeManagedLeaseToken !== lease.token
  ) {
    return {
      code: 'CLOSE_REQUEST_LEASE_LOST',
      message: 'managed close lease was replaced or revoked before order submission',
    };
  }
  if (
    !current.closeManagedLeaseExpiresAt ||
    current.closeManagedLeaseExpiresAt.getTime() <= Date.now()
  ) {
    return {
      code: 'CLOSE_REQUEST_LEASE_EXPIRED',
      message: 'managed close lease expired before order submission',
    };
  }
  return null;
}

async function blockManagedCloseLease(
  followId: string,
  lease: ManagedCloseLease,
  blocker: { code: string; message: string },
): Promise<void> {
  await prisma.follow.updateMany({
    where: {
      id: followId,
      state: 'close_requested',
      closeRequestId: lease.requestId,
      closeManagedLeaseToken: lease.token,
    },
    data: {
      closeManagedStatus: 'blocked',
      closeManagedBlockedAt: new Date(),
      closeManagedBlockerCode: blocker.code,
      closeManagedErrorMessage: blocker.message,
      closeManagedLeaseToken: null,
      closeManagedLeaseExpiresAt: null,
    },
  });
}

/**
 * Single-flight wrapper. A Redis `SET NX` lock guarantees only ONE tick runs at
 * a time across: a slow tick overlapping the next scheduled tick, a rolling
 * deploy briefly running two replicas (double-fire guard on real orders), and a
 * manual scripts/run-copy-tick.ts colliding with the in-process scheduler.
 */
export async function runCopyEngine(): Promise<void> {
  const lockToken = `${process.pid}-${Date.now()}`;
  const lockPxMs = Math.max(5_000, env.COPY_ENGINE_INTERVAL_SECONDS * 1000 - 5_000);
  const acquired = await redis.set(TICK_LOCK_KEY, lockToken, 'PX', lockPxMs, 'NX');
  if (acquired !== 'OK') {
    logger.info('copy-engine: tick skipped — another tick holds the lock');
    return;
  }
  try {
    await runCopyEngineLocked();
  } finally {
    try {
      await redis.eval(RELEASE_LOCK_LUA, 1, TICK_LOCK_KEY, lockToken);
    } catch {
      // The PX expiry is the backstop if an explicit release fails.
    }
  }
}

async function runCopyEngineLocked(): Promise<void> {
  const mode = effectiveCopyEngineMode(env.COPY_ENGINE_MODE);
  if (mode !== 'live') {
    recordRuntimeHealth(
      'copy-engine',
      'degraded',
      'COPY_ENGINE_MODE is not live; managed close requests are blocked',
    );
    await markCloseRequestsBlocked('COPY_ENGINE_MODE_NOT_LIVE', 'COPY_ENGINE_MODE is not live');
    logger.debug('copy-engine: live copy disabled; no follow orders are generated');
    return;
  }
  // COPY_ENGINE_MODE must never turn the executor's development simulator into
  // a customer-facing "copy" result. If the global executor is not live, wait
  // without advancing lead snapshots or writing hypothetical CopyTrade rows.
  if (env.EXECUTOR_MODE !== 'live') {
    recordRuntimeHealth('copy-engine', 'degraded', 'live copy requires EXECUTOR_MODE=live');
    await markCloseRequestsBlocked('EXECUTOR_MODE_NOT_LIVE', 'EXECUTOR_MODE is not live');
    logger.error('copy-engine: live copy paused because the exchange executor is not live');
    return;
  }
  // Operator-mode blocks are reversible. Manual/ownership blocks remain
  // blocked until a user explicitly resolves the underlying account state.
  await prisma.follow.updateMany({
    where: {
      state: 'close_requested',
      closeManagedStatus: 'blocked',
      closeManagedBlockerCode: { in: ['COPY_ENGINE_MODE_NOT_LIVE', 'EXECUTOR_MODE_NOT_LIVE'] },
    },
    data: {
      closeManagedStatus: 'requested',
      closeManagedBlockedAt: null,
      closeManagedBlockerCode: null,
      closeManagedErrorMessage: null,
    },
  });
  const follows = await prisma.follow.findMany({
    where: {
      liveAuthorizedAt: { not: null },
      liveAuthorizationVersion: { in: [...SUPPORTED_LIVE_COPY_AUTHORIZATION_VERSIONS] },
      OR: [
        { enabled: true, state: { in: ['active', 'paused'] } },
        { state: 'close_requested', closeRequestId: { not: null } },
      ],
    },
    include: {
      smartMoney: { select: { address: true, maxDrawdown30d: true, lastSyncedAt: true } },
      user: { select: { id: true, address: true, referredBy: true } },
    },
  });

  if (follows.length === 0) {
    recordRuntimeHealth('copy-engine', 'healthy', 'no enabled follows');
    logger.debug('copy-engine: no enabled follows');
    return;
  }

  // A user-requested "stop and close" is not synchronous: every close must
  // be durable, idempotent and ownership-checked in the same engine that owns
  // normal reductions. The API only records this request; this worker is the
  // sole component allowed to claim and submit the resulting reduce-only plan.
  const closeRequests = follows.filter((follow) => follow.state === 'close_requested');
  if (closeRequests.length > 0) {
    await Promise.all(closeRequests.map((follow) => processManagedCloseRequest(follow)));
  }

  const activeAndPaused = follows.filter(
    (follow) => follow.enabled && follow.state !== 'close_requested',
  );
  const v21Configs = await readExecutionConfigs(activeAndPaused);

  // Group follows by lead address so each lead is fetched once per tick.
  const byLead = new Map<string, typeof activeAndPaused>();
  for (const f of activeAndPaused) {
    const addr = f.smartMoney.address.toLowerCase();
    const arr = byLead.get(addr) ?? [];
    arr.push(f);
    byLead.set(addr, arr);
  }

  let signals = 0;
  let failedLeads = 0;
  let persistentFailedLeads = 0;
  let nonTransientFailedLeads = 0;
  const failureMessages: string[] = [];

  const perLeadLockPxMs = Math.min(
    30_000,
    Math.max(5_000, env.COPY_ENGINE_INTERVAL_SECONDS * 1000 - 5_000),
  );

  for (const [leadAddr, leadFollows] of byLead) {
    const perLeadKey = leadLockKey(leadAddr);
    const perLeadToken = `poll-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const perLeadAcquired = await redis.set(perLeadKey, perLeadToken, 'PX', perLeadLockPxMs, 'NX');
    if (perLeadAcquired !== 'OK') {
      logger.debug(
        { leadAddr },
        'copy-engine: lead skipped in poll tick — per-lead lock held by concurrent WS pass',
      );
      continue;
    }
    try {
      // strictStock: if the lead's stock (xyz) leg fails to fetch, THROW rather
      // than return a core-only view — otherwise the lead's stock positions would
      // vanish, diff as CLOSEs, and force-close followers' real positions. The
      // throw lands in the catch below → this lead is skipped this tick, snapshot
      // untouched, no phantom closes.
      //
      // Lazy-load getAccountSummary(leadAddr) (66 HL weight) ONLY when a fresh
      // sync or a real position diff actually occurs — idle ticks (99%+) now
      // cost weight 4 (perp + xyz clearinghouseState) instead of 70 per lead.
      const positions = await getPositions(leadAddr, undefined, { strictStock: true });
      let cachedLeadEquity: number | null = null;
      const loadLeadEquity = async (): Promise<number> => {
        if (cachedLeadEquity == null) {
          const summary = await getAccountSummary(leadAddr);
          cachedLeadEquity = Number(summary.totalEquity);
        }
        return cachedLeadEquity;
      };

      const current: LeadPositionSnapshot[] = buildLeadPositionSnapshots(positions);

      // Optional one-time fresh-position sync (< 3% mark-vs-entry drift, up to maxOpenPositions).
      for (const f of leadFollows) {
        const cfg = v21Configs.get(f.id);
        if (
          !cfg ||
          !cfg.syncFreshPositions ||
          cfg.freshSyncedAt != null ||
          f.state !== 'active' ||
          !f.liveAuthorizedAt
        ) {
          continue;
        }
        const freshCandidates = selectFreshSyncPositions(
          positions,
          cfg.maxOpenPositions,
          cfg.assetScope,
        );
        if (freshCandidates.length > 0) {
          const leadEquity = await loadLeadEquity();
          const basis = await fetchFollowerSizingBasis(f.user.address);
          if (!basis.ok) {
            logger.warn(
              { err: basis.error, follower: f.user.address },
              'copy-engine: fresh-sync follower summary failed; will retry next tick',
            );
            continue;
          }
          for (const p of freshCandidates) {
            const parsedEntry = Number(p.entryPx);
            const ch: PositionChange = {
              type: 'open',
              coin: p.coin,
              side: p.side,
              prevSize: 0,
              currSize: Math.abs(Number(p.size)),
              notionalUsd: Math.abs(Number(p.positionValue)),
              leverage: p.leverage.value,
              ...(Number.isFinite(parsedEntry) && parsedEntry > 0 ? { entryPx: parsedEntry } : {}),
            };
            const sizing = computeTargetSize({
              leadNotionalUsd: ch.notionalUsd,
              leadEquityUsd: leadEquity,
              followerEquityUsd: basis.equityUsd,
              availableMarginUsd: basis.availableMarginUsd,
              leadLeverage: ch.leverage,
              notionalRatio: Number(f.notionalRatio),
              followerMaxLeverage: f.maxLeverage,
              allowMinFloorLift: true,
              sizingMode: cfg.sizingMode,
              fixedOrderUsd: cfg.fixedOrderUsd,
            });
            const eventKey = `fresh-sync:${f.id}:${f.liveAuthorizedAt.getTime()}:${p.coin}`;
            const recorded = await handleLiveCopy({
              follow: f,
              leadAddr,
              change: ch,
              sizing,
              followerEquityUsd: basis.equityUsd,
              availableMarginUsd: basis.availableMarginUsd,
              eventKey,
              followConfig: cfg,
            });
            if (recorded) signals++;
          }
        }
        await markFollowFreshSynced(f.id, f.authorizationRevision);
        cfg.freshSyncedAt = new Date().toISOString();
      }

      signals += await processLeadChanges(
        leadAddr,
        leadFollows,
        current,
        v21Configs,
        loadLeadEquity,
      );
      consecutiveLeadFailures.delete(leadAddr);
    } catch (err) {
      const m = sanitizeUpstreamError(err);
      const streak = (consecutiveLeadFailures.get(leadAddr) ?? 0) + 1;
      consecutiveLeadFailures.set(leadAddr, streak);
      const transient = isTransientReadError(m);
      failedLeads++;
      if (!transient) {
        nonTransientFailedLeads++;
      }
      if (!transient || streak >= TRANSIENT_ALERT_STREAK_THRESHOLD) {
        persistentFailedLeads++;
      }
      failureMessages.push(`${leadAddr.slice(0, 8)}:${m}`);
      logger.warn(
        { err: m, leadAddr, streak, transient },
        'copy-engine: lead processing failed — lead skipped this tick',
      );
      // Only page admins on non-transient failures or sustained (>=3 consecutive
      // ticks) upstream blips so brief HL 429/5xx reloads don't spam Telegram.
      if (!transient || streak >= TRANSIENT_ALERT_STREAK_THRESHOLD) {
        await alertAdmins(
          `⚠️ 复制引擎：lead ${leadAddr.slice(0, 8)}… 连续 ${streak} 次处理失败、已跳过（恢复后自动继续）：${m}`,
          { dedupeKey: `copyeng-lead-fail:${leadAddr}`, dedupeTtlSec: 3600 },
        ).catch(() => {});
      }
    } finally {
      try {
        await redis.eval(RELEASE_LOCK_LUA, 1, perLeadKey, perLeadToken);
      } catch {
        // PX expiry backstop
      }
    }
  }

  if (mode === 'live') {
    await enforceContinuousStopLoss(
      activeAndPaused.filter((f) => f.state === 'active'),
      v21Configs,
    ).catch((err) => {
      logger.warn({ err: (err as Error).message }, 'copy-engine: continuous SL guard error');
    });
  }

  if (failedLeads > 0) {
    const message = `${failedLeads}/${byLead.size} leads failed: ${failureMessages.join(' | ')}`;
    recordRuntimeHealth('copy-engine', 'degraded', message);
    if (nonTransientFailedLeads > 0) {
      logger.error(
        {
          leads: byLead.size,
          failedLeads,
          persistentFailedLeads,
          nonTransientFailedLeads,
          follows: follows.length,
          signals,
          mode,
        },
        'copy-engine: tick degraded (non-transient failure)',
      );
      throw new Error(`copy-engine degraded: ${message}`);
    }
    if (persistentFailedLeads > 0) {
      logger.error(
        {
          leads: byLead.size,
          failedLeads,
          persistentFailedLeads,
          follows: follows.length,
          signals,
          mode,
          message,
        },
        'copy-engine: sustained transient upstream failures (already alerted via copyeng-lead-fail)',
      );
      return;
    }
    logger.warn(
      {
        leads: byLead.size,
        failedLeads,
        follows: follows.length,
        signals,
        mode,
        message,
      },
      'copy-engine: transient upstream blip — will retry next tick',
    );
    return;
  }

  recordRuntimeHealth('copy-engine', 'healthy');
  logger.info(
    { leads: byLead.size, follows: activeAndPaused.length, signals, mode },
    'copy-engine: tick complete',
  );
}

/**
 * Trigger a real-time copy pass for a single lead wallet (used by the WebSocket
 * userFills mirror). Uses a per-lead Redis lock (`copyeng:lock:<leadAddr>`) so
 * WS mirror fills for Lead B never drop under contention with a poll tick or
 * another lead's WS pass.
 */
export async function runCopyEngineForLead(leadAddr: string): Promise<void> {
  const mode = effectiveCopyEngineMode(env.COPY_ENGINE_MODE);
  if (mode !== 'live' || env.EXECUTOR_MODE !== 'live') return;
  const target = leadAddr.toLowerCase();
  const lockKey = leadLockKey(target);
  const lockToken = `ws-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lockPxMs = Math.min(
    30_000,
    Math.max(5_000, env.COPY_ENGINE_INTERVAL_SECONDS * 1000 - 5_000),
  );
  const acquired = await redis.set(lockKey, lockToken, 'PX', lockPxMs, 'NX');
  if (acquired !== 'OK') return;
  try {
    const leadFollows = await prisma.follow.findMany({
      where: {
        liveAuthorizedAt: { not: null },
        liveAuthorizationVersion: { in: [...SUPPORTED_LIVE_COPY_AUTHORIZATION_VERSIONS] },
        enabled: true,
        state: { in: ['active', 'paused'] },
        smartMoney: { address: target },
      },
      include: {
        smartMoney: { select: { address: true, maxDrawdown30d: true, lastSyncedAt: true } },
        user: { select: { id: true, address: true, referredBy: true } },
      },
    });
    if (leadFollows.length === 0) return;
    const v21Configs = await readExecutionConfigs(leadFollows);
    const positions = await getPositions(target, undefined, { strictStock: true });
    const current: LeadPositionSnapshot[] = buildLeadPositionSnapshots(positions);
    let cachedEquity: number | undefined;
    await processLeadChanges(target, leadFollows, current, v21Configs, async () => {
      cachedEquity ??= Number((await getAccountSummary(target)).totalEquity);
      return cachedEquity;
    });
  } catch (err) {
    logger.warn(
      { leadAddr: target, err: (err as Error).message },
      'ws-mirror: lead copy pass failed',
    );
  } finally {
    try {
      await redis.eval(RELEASE_LOCK_LUA, 1, lockKey, lockToken);
    } catch {
      // PX expiry backstop
    }
  }
}

/** Polling and WS hold the same lead lock. Each follow advances independently. */
async function processLeadChanges(
  leadAddr: string,
  follows: readonly CopyFollow[],
  current: LeadPositionSnapshot[],
  configs: Map<string, FollowV21Config>,
  loadLeadEquity: () => Promise<number>,
) {
  const currentMap = toSnapshotMap(current);
  const observed = JSON.stringify(createLeadSnapshot(currentMap));
  const legacy = await redis.get(snapKey(leadAddr));
  let signals = 0;
  let failure: unknown;
  for (const follow of follows) {
    try {
      const key = followSnapshotKey(follow.id, leadAddr);
      const own = await redis.get(key);
      const raw = own ?? legacy;
      const prev = raw ? decodeLeadSnapshot(raw) : null;
      if (
        !prev ||
        !follow.liveAuthorizedAt ||
        prev.observedAt < follow.liveAuthorizedAt.getTime()
      ) {
        await redis.set(key, observed, 'EX', SNAPSHOT_TTL_S);
        continue;
      }
      // Preserve the original baseline even if the first attempt fails during
      // migration and another follower advances the legacy cursor.
      if (!own && legacy) await redis.set(key, legacy, 'EX', SNAPSHOT_TTL_S);
      const config = configs.get(follow.id);
      const changes = diffPositions(prev.positions, current);
      const increases = (ch: PositionChange) => ch.type === 'open' || ch.type === 'increase';
      changes.sort((a, b) => Number(increases(a)) - Number(increases(b)));
      let equity = 0;
      let available = 0;
      let leadEquity: number | undefined;
      let retry = false;
      for (const change of changes) {
        // A flip sizes its new side only after its reduction is verified.
        const needsSizing = increases(change) && follow.state === 'active' && !!config;
        if (needsSizing && leadEquity === undefined) {
          const basis = await fetchFollowerSizingBasis(follow.user.address);
          if (!basis.ok) {
            logger.warn(
              { followId: follow.id, err: basis.error },
              'copy-engine: sizing unavailable, keeping prior cursor',
            );
            retry = true;
            break;
          }
          leadEquity = await loadLeadEquity();
          equity = basis.equityUsd;
          available = basis.availableMarginUsd;
        }
        const eventKey = copyEventKey({
          followId: follow.id,
          leadAddress: leadAddr,
          previousRevision: prev.revision,
          currentPositions: currentMap,
          change,
        });
        const sizing = computeTargetSize({
          leadNotionalUsd: needsSizing ? change.notionalUsd : 0,
          leadEquityUsd: leadEquity ?? 1,
          followerEquityUsd: needsSizing ? equity : 1,
          availableMarginUsd: needsSizing ? available : undefined,
          leadLeverage: change.leverage,
          notionalRatio: Number(follow.notionalRatio),
          followerMaxLeverage: follow.maxLeverage,
          allowMinFloorLift: needsSizing,
          sizingMode: config?.sizingMode,
          fixedOrderUsd: config?.fixedOrderUsd,
        });
        if (
          await handleLiveCopy({
            follow,
            leadAddr,
            change,
            sizing,
            followerEquityUsd: equity,
            availableMarginUsd: available,
            eventKey,
            followConfig: config,
          })
        )
          signals++;
      }
      if (!retry) await redis.set(key, observed, 'EX', SNAPSHOT_TTL_S);
    } catch (err) {
      failure = err;
      logger.warn(
        { followId: follow.id, err: sanitizeUpstreamError(err) },
        'copy-engine: follow pass failed',
      );
    }
  }
  if (failure) throw failure;
  await redis.set(snapKey(leadAddr), observed, 'EX', SNAPSHOT_TTL_S);
  return signals;
}

async function markCloseRequestsBlocked(blockerCode: string, errorMessage: string): Promise<void> {
  await prisma.follow.updateMany({
    where: {
      state: 'close_requested',
      closeRequestId: { not: null },
      closeManagedCompletedAt: null,
      OR: [
        { closeManagedStatus: 'requested' },
        { closeManagedStatus: 'processing' },
        {
          closeManagedStatus: 'blocked',
          closeManagedBlockerCode: { in: RETRYABLE_CLOSE_BLOCKERS },
        },
      ],
    },
    data: {
      closeManagedStatus: 'blocked',
      closeManagedBlockedAt: new Date(),
      closeManagedBlockerCode: blockerCode,
      closeManagedErrorMessage: errorMessage,
      closeManagedLeaseToken: null,
      closeManagedLeaseExpiresAt: null,
    },
  });
}

/**
 * The Prisma row shape we hand to handleLiveCopy. Kept narrow on purpose —
 * we only pull what the planner / sizing / notifier actually need.
 */
type CopyFollow = Awaited<
  ReturnType<
    typeof prisma.follow.findMany<{
      include: {
        smartMoney: { select: { address: true; maxDrawdown30d: true; lastSyncedAt: true } };
        user: { select: { id: true; address: true; referredBy: true } };
      };
    }>
  >
>[number];

/**
 * Worker-side execution of a persisted "stop and close managed positions"
 * request. It never looks at aggregate account exposure: each candidate coin
 * comes from this follow's successful fill ledger, and handleReduce verifies
 * the ledger against live size before a reduce-only plan can be submitted.
 */
async function processManagedCloseRequest(follow: CopyFollow): Promise<void> {
  const requestId = follow.closeRequestId;
  if (!requestId || follow.closeManagedCompletedAt) return;
  const attemptedAt = new Date();
  const leaseToken = randomUUID();
  const claimed = await prisma.follow.updateMany({
    where: {
      id: follow.id,
      state: 'close_requested',
      closeRequestId: requestId,
      closeManagedCompletedAt: null,
      OR: [
        { closeManagedStatus: 'requested' },
        {
          closeManagedStatus: 'blocked',
          closeManagedBlockerCode: { in: RETRYABLE_CLOSE_BLOCKERS },
        },
        {
          closeManagedStatus: 'processing',
          closeManagedLeaseExpiresAt: { lt: attemptedAt },
        },
      ],
    },
    data: {
      closeManagedStatus: 'processing',
      closeManagedAttemptCount: { increment: 1 },
      closeManagedLastAttemptAt: attemptedAt,
      closeManagedLeaseToken: leaseToken,
      closeManagedLeaseExpiresAt: new Date(attemptedAt.getTime() + CLOSE_REQUEST_LEASE_MS),
      closeManagedBlockedAt: null,
      closeManagedBlockerCode: null,
      closeManagedErrorMessage: null,
    },
  });
  if (claimed.count !== 1) return;
  const rows = await prisma.copyTrade.findMany({
    where: { followId: follow.id, orderActionStatus: 'ok' },
    orderBy: [{ triggeredAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      coin: true,
      side: true,
      triggerType: true,
      filledSizeCoin: true,
      triggeredAt: true,
    },
  });
  const ownership = managedPositionsFromRows(rows);
  if (ownership.unknownReasons.length > 0) {
    await prisma.follow.updateMany({
      where: {
        id: follow.id,
        state: 'close_requested',
        closeRequestId: requestId,
        closeManagedLeaseToken: leaseToken,
      },
      data: {
        closeManagedStatus: 'blocked',
        closeManagedBlockedAt: new Date(),
        closeManagedBlockerCode: 'MANAGED_OWNERSHIP_UNVERIFIABLE',
        closeManagedErrorMessage: `Managed ownership cannot be proven (${ownership.unknownReasons.join(', ')}); automatic close is blocked to protect manual positions.`,
        closeManagedLeaseToken: null,
        closeManagedLeaseExpiresAt: null,
      },
    });
    return;
  }
  const byCoin = ownership.positions;
  if (byCoin.size === 0) {
    await prisma.follow.updateMany({
      where: {
        id: follow.id,
        state: 'close_requested',
        closeRequestId: requestId,
        closeManagedLeaseToken: leaseToken,
      },
      data: {
        state: 'stopped',
        closeManagedStatus: 'completed',
        closeManagedCompletedAt: new Date(),
        closeManagedRemainingPositions: [],
        closeManagedLeaseToken: null,
        closeManagedLeaseExpiresAt: null,
        liveAuthorizedAt: null,
      },
    });
    return;
  }
  let unresolved = false;
  let lastError: string | null = null;
  for (const [coin, ownership] of byCoin) {
    const eventKey = `follow-close:${requestId}:${coin}`;
    try {
      await handleReduce({
        follow,
        leadAddr: follow.smartMoney.address.toLowerCase(),
        change: {
          type: 'close',
          coin,
          side: ownership.side,
          prevSize: 1,
          currSize: 0,
          notionalUsd: 0,
          leverage: 1,
        },
        triggerType: 'close',
        eventKey,
        allowExit: true,
        managedCloseLease: { requestId, token: leaseToken },
      });
      const outcome = await prisma.copyTrade.findUnique({
        where: { eventKey },
        select: { orderActionStatus: true },
      });
      if (outcome?.orderActionStatus !== 'ok') {
        unresolved = true;
        lastError = `managed close for ${coin} ended with ${outcome?.orderActionStatus ?? 'no result'}`;
      }
    } catch (error) {
      unresolved = true;
      lastError = (error as Error).message;
      logger.error(
        { err: (error as Error).message, followId: follow.id, coin },
        'copy-engine: close request failed',
      );
    }
  }
  const refreshedRows = await prisma.copyTrade.findMany({
    where: { followId: follow.id, orderActionStatus: 'ok' },
    orderBy: [{ triggeredAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      coin: true,
      side: true,
      triggerType: true,
      filledSizeCoin: true,
      triggeredAt: true,
    },
  });
  const refreshed = managedPositionsFromRows(refreshedRows);
  let livePositions: Awaited<ReturnType<typeof getPositions>> = [];
  try {
    livePositions = await getPositions(follow.user.address, undefined, { strictStock: true });
  } catch (error) {
    unresolved = true;
    lastError = `post-close position verification failed: ${(error as Error).message}`;
  }
  const outcome = evaluateManagedCloseOutcome({
    originalPositions: byCoin,
    refreshed,
    livePositions,
    executionError: unresolved ? lastError : null,
  });
  if (outcome.completed) {
    await prisma.follow.updateMany({
      where: {
        id: follow.id,
        state: 'close_requested',
        closeRequestId: requestId,
        closeManagedLeaseToken: leaseToken,
      },
      data: {
        state: 'stopped',
        closeManagedStatus: 'completed',
        closeManagedCompletedAt: new Date(),
        closeManagedRemainingPositions: [],
        closeManagedErrorMessage: null,
        closeManagedBlockerCode: null,
        closeManagedLeaseToken: null,
        closeManagedLeaseExpiresAt: null,
        liveAuthorizedAt: null,
      },
    });
  } else {
    await prisma.follow.updateMany({
      where: {
        id: follow.id,
        state: 'close_requested',
        closeRequestId: requestId,
        closeManagedLeaseToken: leaseToken,
      },
      data: {
        closeManagedStatus: 'blocked',
        closeManagedBlockedAt: new Date(),
        closeManagedBlockerCode: outcome.blockerCode,
        closeManagedErrorMessage: outcome.errorMessage,
        closeManagedRemainingPositions: outcome.remainingPositions,
        closeManagedLeaseToken: null,
        closeManagedLeaseExpiresAt: null,
      },
    });
  }
}

function storedPlan(value: unknown): TradePlan | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  const plan = request.plan;
  if (plan == null || typeof plan !== 'object' || Array.isArray(plan)) return null;
  return plan as TradePlan;
}

function storedResult(value: unknown): ExecutionResult | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = value as Partial<ExecutionResult>;
  return typeof result.planId === 'string' && Array.isArray(result.actions)
    ? (result as ExecutionResult)
    : null;
}

async function isCurrentLiveAuthorization(follow: CopyFollow, allowExit = false): Promise<boolean> {
  const current = await prisma.follow.findUnique({
    where: { id: follow.id },
    select: {
      enabled: true,
      state: true,
      liveAuthorizedAt: true,
      liveAuthorizationVersion: true,
      authorizationRevision: true,
    },
  });
  // An in-memory Follow was loaded at the start of a tick. Re-read it at the
  // execution boundary: a user can pause or replace consent while planning is
  // in progress. Reductions for an explicit close request remain allowed.
  const allowsThisAction = allowExit
    ? current?.enabled || current?.state === 'close_requested'
    : current?.enabled && current?.state === 'active';
  return Boolean(
    current != null &&
      allowsThisAction &&
      current.liveAuthorizationVersion === follow.liveAuthorizationVersion &&
      current.authorizationRevision === follow.authorizationRevision &&
      isSupportedLiveAuthorizationVersion(current.liveAuthorizationVersion) &&
      current.liveAuthorizedAt &&
      follow.liveAuthorizedAt &&
      current.liveAuthorizedAt.getTime() === follow.liveAuthorizedAt.getTime(),
  );
}

async function prepareDurableCopyExecution(args: {
  follow: CopyFollow;
  eventKey: string;
  change: PositionChange;
  triggerType: 'open' | 'close' | 'modify';
  plan: TradePlan;
  allowExit?: boolean;
}): Promise<{
  plan: TradePlan;
  executionId: string;
  shouldExecute: boolean;
  priorResult: ExecutionResult | null;
  priorFailure: string | null;
}> {
  if (!(await isCurrentLiveAuthorization(args.follow, args.allowExit))) {
    throw new Error('live copy authorization was revoked or replaced before execution');
  }
  const deterministicPlan = attachPlanCloids({
    ...args.plan,
    id: copyPlanId(args.eventKey),
  });
  let execution: Awaited<ReturnType<typeof prepareTradeExecution>>;
  try {
    execution = await prepareTradeExecution({
      userId: args.follow.user.id,
      decisionId: null,
      plan: deterministicPlan,
      requestHash: tradePlanRequestHash(deterministicPlan),
      cloid: openingPlanCloid(deterministicPlan),
      kind: args.follow.liveAuthorizationVersion === 2 ? 'copy_trade_v2' : 'copy_trade_v1',
      metadata: {
        eventKey: args.eventKey,
        followId: args.follow.id,
        leadAddress: args.follow.smartMoney.address.toLowerCase(),
        feePolicy: await feeSnapshot(feePolicy(args.follow.user.referredBy)),
      },
    });
  } catch (err) {
    const existing = await ownedPreparedExecution(deterministicPlan.id, args.follow.user.id);
    if (!existing) throw err;
    execution = existing;
  }

  const immutablePlan = storedPlan(execution.request);
  if (!immutablePlan) {
    throw new Error(`copy execution ${execution.id} has no persisted plan`);
  }
  await prepareCopyTrade({
    followId: args.follow.id,
    eventKey: args.eventKey,
    executionId: execution.id,
    expectedPrice: immutablePlan.derived.entryPx,
    change: args.change,
    triggerType: args.triggerType,
  });

  if (execution.status === 'filled') {
    return {
      plan: immutablePlan,
      executionId: execution.id,
      shouldExecute: false,
      priorResult: storedResult(execution.response),
      priorFailure: null,
    };
  }
  if (execution.status === 'failed' || execution.status === 'blocked') {
    const response =
      execution.response != null && typeof execution.response === 'object'
        ? (execution.response as Record<string, unknown>)
        : null;
    return {
      plan: immutablePlan,
      executionId: execution.id,
      shouldExecute: false,
      priorResult: null,
      priorFailure:
        typeof response?.message === 'string' ? response.message : '此前执行已失败，未重复下单。',
    };
  }
  if (execution.status !== 'prepared') {
    return {
      plan: immutablePlan,
      executionId: execution.id,
      shouldExecute: false,
      priorResult: null,
      priorFailure: null,
    };
  }
  if (Date.now() > immutablePlan.expiresAt) {
    await failTradeExecution(execution.id, {
      code: 'COPY_PLAN_EXPIRED',
      message: '跟单计划在提交前已过期，本次未发送订单。',
    });
    return {
      plan: immutablePlan,
      executionId: execution.id,
      shouldExecute: false,
      priorResult: null,
      priorFailure: '跟单计划在提交前已过期，本次未发送订单。',
    };
  }

  const claimed = await claimTradeExecution(execution.id, args.follow.user.id);
  if (claimed && !(await isCurrentLiveAuthorization(args.follow, args.allowExit))) {
    await failTradeExecution(execution.id, {
      code: 'COPY_AUTHORIZATION_REVOKED',
      message: '跟单授权已撤销或更新，本次没有发送订单。',
    });
    return {
      plan: immutablePlan,
      executionId: execution.id,
      shouldExecute: false,
      priorResult: null,
      priorFailure: '跟单授权已撤销或更新，本次没有发送订单。',
    };
  }
  return {
    plan: immutablePlan,
    executionId: execution.id,
    shouldExecute: claimed,
    priorResult: null,
    priorFailure: null,
  };
}

function executionNeedsReconciliation(err: unknown): boolean {
  if (!(err instanceof ExecutorError)) return true;
  return ['ORDER_FAILED', 'STOPLOSS_FAILED'].includes(err.code);
}

type DurableCopyExecution = Awaited<ReturnType<typeof prepareDurableCopyExecution>>;

function requireRealExecution(result: ExecutionResult): void {
  if (result.simulated) {
    throw new ExecutorError(
      'COPY_EXECUTOR_NOT_LIVE',
      '真实跟单执行器未启用，本次没有发送订单，也不会记录模拟跟单结果。',
    );
  }
}

async function engineManagedPosition(
  followId: string,
  coin: string,
): Promise<
  ManagedPositionResult & { lastOpenExpectedPrice: number | null; hasUnprotectedExposure: boolean }
> {
  const rows = await prisma.copyTrade.findMany({
    where: { followId, coin, orderActionStatus: 'ok' },
    orderBy: [{ triggeredAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      coin: true,
      side: true,
      triggerType: true,
      filledSizeCoin: true,
      expectedPrice: true,
      reasonCode: true,
      triggeredAt: true,
    },
  });
  let lastOpenExpectedPrice: number | null = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r && r.triggerType === 'open' && r.expectedPrice != null) {
      const px = Number(r.expectedPrice);
      if (Number.isFinite(px) && px > 0) {
        lastOpenExpectedPrice = px;
        break;
      }
    }
  }
  const result = managedPositionsFromRows(rows);
  return {
    ...result,
    lastOpenExpectedPrice,
    hasUnprotectedExposure:
      result.positions.has(coin) &&
      rows.some((row) => row.reasonCode === 'STOPLOSS_FAILED_REMAINING_EXPOSURE'),
  };
}

async function accountManagedPosition(
  userId: string,
  coin: string,
): Promise<{
  totalSameSideSize: (side: 'long' | 'short') => number;
  hasOppositeSide: (side: 'long' | 'short') => boolean;
  unknownReasons: string[];
}> {
  const rows = await prisma.copyTrade.findMany({
    where: {
      coin,
      orderActionStatus: 'ok',
      follow: { userId, state: { in: ['active', 'paused', 'close_requested'] } },
    },
    orderBy: [{ triggeredAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      followId: true,
      coin: true,
      side: true,
      triggerType: true,
      filledSizeCoin: true,
      triggeredAt: true,
    },
  });
  const byFollow = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byFollow.get(row.followId) ?? [];
    list.push(row);
    byFollow.set(row.followId, list);
  }
  const unknownReasons: string[] = [];
  let longSize = 0;
  let shortSize = 0;
  for (const list of byFollow.values()) {
    const res = managedPositionsFromRows(list);
    unknownReasons.push(...res.unknownReasons);
    const pos = res.positions.get(coin);
    if (pos) {
      if (pos.side === 'long') longSize += pos.managedSize;
      else shortSize += pos.managedSize;
    }
  }
  return {
    totalSameSideSize: (side) => (side === 'long' ? longSize : shortSize),
    hasOppositeSide: (side) => (side === 'long' ? shortSize > 1e-10 : longSize > 1e-10),
    unknownReasons: [...new Set(unknownReasons)],
  };
}

export function evaluateStopLossBreach(input: {
  entryPx: number;
  markPx: number;
  side: 'long' | 'short';
  stopLossPct: number;
}): { breached: boolean; lossPct: number } {
  if (
    !Number.isFinite(input.entryPx) ||
    input.entryPx <= 0 ||
    !Number.isFinite(input.markPx) ||
    input.markPx <= 0 ||
    !Number.isFinite(input.stopLossPct) ||
    input.stopLossPct <= 0
  ) {
    return { breached: false, lossPct: 0 };
  }
  const rawLoss =
    input.side === 'long'
      ? (input.entryPx - input.markPx) / input.entryPx
      : (input.markPx - input.entryPx) / input.entryPx;
  const lossPct = Math.max(0, rawLoss);
  return { breached: lossPct >= input.stopLossPct, lossPct };
}

/**
 * Tick-level continuous stop-loss guard: checks every active follow's open
 * managed positions against live mark price so SL% is enforced even if an
 * initial trigger order failed, was edited after entry, or missed a gap.
 */
export async function enforceContinuousStopLoss(
  activeFollows: ReadonlyArray<CopyFollow>,
  v21ConfigsArg?: Map<string, FollowV21Config>,
): Promise<number> {
  if (activeFollows.length === 0) return 0;
  const v21Configs =
    v21ConfigsArg ??
    (await readExecutionConfigs(activeFollows).catch(() => new Map<string, FollowV21Config>()));
  const positionsCache = new Map<string, Awaited<ReturnType<typeof getPositions>>>();
  let triggeredCount = 0;

  for (const follow of activeFollows) {
    const slLimit = follow.stopLossPct != null ? Number(follow.stopLossPct) : 0;
    if (!Number.isFinite(slLimit) || slLimit <= 0) continue;

    const okRows = await prisma.copyTrade.findMany({
      where: { followId: follow.id, orderActionStatus: 'ok' },
      orderBy: [{ triggeredAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        coin: true,
        side: true,
        triggerType: true,
        filledSizeCoin: true,
        triggeredAt: true,
      },
    });
    const managed = managedPositionsFromRows(okRows);
    if (managed.unknownReasons.length > 0 || managed.positions.size === 0) continue;

    const followerAddr = follow.user.address.toLowerCase();
    let livePositions = positionsCache.get(followerAddr);
    if (!livePositions) {
      try {
        livePositions = await getPositions(follow.user.address, undefined, { strictStock: true });
        positionsCache.set(followerAddr, livePositions);
      } catch {
        continue;
      }
    }

    for (const [coin, managedPos] of managed.positions.entries()) {
      const livePos = livePositions.find((p) => p.coin === coin);
      if (!livePos || livePos.side !== managedPos.side) continue;
      const liveSize = Math.abs(Number(livePos.size));
      if (!Number.isFinite(liveSize) || liveSize <= 0) continue;
      const liveNotional = Math.abs(Number(livePos.positionValue));
      const entryPx = Number(livePos.entryPx);
      const markPx =
        liveSize > 0 && Number.isFinite(liveNotional) ? liveNotional / liveSize : entryPx;

      const { breached, lossPct } = evaluateStopLossBreach({
        entryPx,
        markPx,
        side: managedPos.side,
        stopLossPct: slLimit,
      });
      if (!breached) continue;

      const acctOwned = await accountManagedPosition(follow.user.id, coin);
      if (
        acctOwned.unknownReasons.length > 0 ||
        !accountCopyPositionsInSync({
          totalManagedSize: acctOwned.totalSameSideSize(managedPos.side),
          liveSize,
        })
      ) {
        const totalManaged = acctOwned.totalSameSideSize(managedPos.side);
        logger.warn(
          {
            followId: follow.id,
            coin,
            side: managedPos.side,
            managedSize: totalManaged,
            liveSize,
            lossPct,
            slLimit,
            unknownReasons: acctOwned.unknownReasons,
          },
          'copy-engine: continuous SL skipped due to position ownership drift',
        );
        const driftThrottleKey = `follow:notify:sl_drift:${follow.id}:${coin}`;
        const shouldNotify = await redis
          .set(driftThrottleKey, '1', 'EX', SL_DRIFT_NOTIFY_TTL_S, 'NX')
          .catch(() => 'OK');
        if (shouldNotify === 'OK') {
          await notifyCopyGuardrail({
            userId: follow.user.id,
            leadAddress: follow.smartMoney.address,
            coin,
            reasonCode: 'SL_SKIPPED_OWNERSHIP_DRIFT',
            message: `${coin} ${managedPos.side} 浮亏已达 -${(lossPct * 100).toFixed(2)}%（超过 -${(slLimit * 100).toFixed(2)}% 止损线），但因仓位与跟单账本不一致（managed=${totalManaged.toFixed(6)}, live=${liveSize.toFixed(6)}），系统已跳过自动止损以保护手动仓位，请尽快前往 Hyperliquid 手动处理。`,
          }).catch(() => {});
        }
        continue;
      }

      const closeSize = managedReduceSize({
        managedSize: managedPos.managedSize,
        liveSize,
        leadReductionFraction: 1,
      });
      if (closeSize <= 0) continue;

      // Stable wave + 15-minute cooldown key prevents per-minute failure/alert
      // spam while allowing retry after cooldown if the breach persists.
      const SL_RETRY_COOLDOWN_MS = 15 * 60_000;
      const lastCoinTradeId = okRows.filter((row) => row.coin === coin).at(-1)?.id ?? 'none';
      const cooldownBucket = Math.floor(Date.now() / SL_RETRY_COOLDOWN_MS);
      const eventKey = `sl:${follow.id}:${coin}:${lastCoinTradeId}:${cooldownBucket}`;
      const existingEvent = await prisma.copyTrade.findUnique({
        where: { eventKey },
        select: { id: true },
      });
      if (existingEvent) continue;

      const change: PositionChange = {
        type: 'close',
        coin,
        side: managedPos.side,
        prevSize: managedPos.managedSize,
        currSize: 0,
        notionalUsd: closeSize * markPx,
        leverage: livePos.leverage?.value ?? follow.maxLeverage,
      };
      try {
        const plan = await planClosePosition({
          address: follow.user.address,
          coin,
          sizeCoin: closeSize,
        });
        if (plan.blocked) {
          logger.warn(
            { followId: follow.id, coin, warnings: plan.warnings.map((w) => w.code) },
            'copy-engine: continuous SL close plan blocked',
          );
          continue;
        }
        const durable = await prepareDurableCopyExecution({
          follow,
          eventKey,
          change,
          triggerType: 'close',
          plan,
        });
        if (!durable.shouldExecute) continue;
        try {
          const result = await executePlan(durable.plan);
          requireRealExecution(result);
          const completed = await completeTradeExecution(durable.executionId, result);
          if (completed.status !== 'filled') {
            throw new Error(
              `SL close execution ${completed.id} completed with ${completed.status}`,
            );
          }
          await recordCopyTrade({
            followId: follow.id,
            eventKey,
            executionId: durable.executionId,
            change,
            triggerType: 'close',
            result,
            reasonCode: 'STOP_LOSS_TRIGGERED',
            errorMessage: `Continuous SL guard triggered: -${(lossPct * 100).toFixed(2)}% >= -${(slLimit * 100).toFixed(2)}%`,
          });
          const slCooldownMinutes =
            v21Configs.get(follow.id)?.slCooldownMinutes ??
            DEFAULT_FOLLOW_V21_CONFIG.slCooldownMinutes;
          await setPostSlCooldown(follow.id, coin, slCooldownMinutes);
          await notifyCopyReduceSuccess({
            userId: follow.user.id,
            leadAddress: follow.smartMoney.address,
            change,
            result,
          }).catch(() => {});
          triggeredCount++;
        } catch (execErr) {
          const msg = (execErr as Error).message;
          const needsReconciliation = executionNeedsReconciliation(execErr);
          await failTradeExecution(durable.executionId, {
            code: 'SL_CLOSE_FAILED',
            message: msg,
            needsReconciliation,
          });
          await recordFailedCopyTrade({
            followId: follow.id,
            eventKey,
            executionId: durable.executionId,
            change,
            triggerType: 'close',
            errorMessage: `Continuous SL close failed: ${msg}`,
            reasonCode: 'SL_CLOSE_FAILED',
          }).catch(() => {});
          await notifyCopyTradeFailed({
            userId: follow.user.id,
            leadAddress: follow.smartMoney.address,
            change,
            errorMessage: `连续止损平仓失败: ${msg}`,
          }).catch(() => {});
        }
      } catch (err) {
        logger.warn(
          { followId: follow.id, coin, err: (err as Error).message },
          'copy-engine: continuous SL close failed',
        );
      }
    }
  }
  return triggeredCount;
}

/**
 * When the live exchange proves the follower holds ZERO exposure in `coin`
 * (neither long nor short), any clean residual size in the copy ledger means
 * the position already exited externally (protective stop-loss triggered or
 * manual close on Hyperliquid). Zero it out idempotently so future opens and
 * reductions never deadlock or spam false failures.
 */
async function reconcileExternalFlatPosition(args: {
  followId: string;
  coin: string;
  eventKey: string;
  managed: ManagedPositionResult;
  useDirectEventKey?: boolean;
  triggerSlCooldown?: boolean;
  slCooldownMinutes?: number;
}): Promise<boolean> {
  if (args.managed.unknownReasons.length > 0) return false;
  const stale = args.managed.positions.get(args.coin);
  if (!stale || stale.managedSize <= 0) return false;
  await recordReconciledFlatClose({
    followId: args.followId,
    eventKey: args.useDirectEventKey ? args.eventKey : `${args.eventKey}:flat-reconcile`,
    coin: args.coin,
    side: stale.side,
    sizeCoin: stale.managedSize,
    reason: 'reconciled: exchange position already flat (stop-loss or manual close)',
  });
  if (args.triggerSlCooldown && (args.slCooldownMinutes ?? 0) > 0) {
    await setPostSlCooldown(args.followId, args.coin, args.slCooldownMinutes!);
  }
  logger.info(
    {
      followId: args.followId,
      coin: args.coin,
      side: stale.side,
      staleSize: stale.managedSize,
      triggerSlCooldown: Boolean(args.triggerSlCooldown),
    },
    'copy-engine: reconciled stale managed ledger because live exchange position is flat',
  );
  return true;
}

/**
 * LIVE-mode handler for a single (follow × position-change) pair.
 *
 * Returns true if a CopyTrade row was written (success OR attempted-but-failed),
 * false if pre-filtered (sizing skip / unsupported lifecycle change).
 * The returned flag drives the engine's `signals` counter so logs match
 * what's actually in the DB.
 *
 * Lifecycle handling:
 *   1. flip → close only the engine-managed size, then open the new side
 *   2. increase → mirror only the lead's incremental exposure
 *   3. close / decrease → reduce only the engine-managed size
 *   4. open: sizing.shouldCopy=false → skipped row
 * Then (open only): build plan → check plan.blocked → executePlan → record + notify.
 */
export const FRESH_SYNC_MAX_DRIFT = 0.03;

/**
 * Select lead positions eligible for optional initial fresh-position sync:
 * only positions whose live mark price is within 3% of entry price, ranked by
 * notional DESC and capped to `maxOpenPositions`.
 */
export function selectFreshSyncPositions<
  T extends { coin: string; size: string; entryPx: string; positionValue: string },
>(positions: readonly T[], maxOpenPositions: number, assetScope: 'hip3_rwa' | 'all' = 'all'): T[] {
  const cap = Math.max(1, Math.min(20, maxOpenPositions));
  return positions
    .filter((p) => {
      if (assetScope === 'hip3_rwa' && !isHip3RwaCoin(p.coin)) return false;
      const size = Math.abs(Number(p.size));
      const entryPx = Number(p.entryPx);
      const notional = Math.abs(Number(p.positionValue));
      if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(entryPx) || entryPx <= 0) {
        return false;
      }
      const markPx = notional / size;
      if (!Number.isFinite(markPx) || markPx <= 0) return false;
      return Math.abs(markPx - entryPx) / entryPx < FRESH_SYNC_MAX_DRIFT;
    })
    .sort((a, b) => Math.abs(Number(b.positionValue)) - Math.abs(Number(a.positionValue)))
    .slice(0, cap);
}

async function handleLiveCopy(args: {
  follow: CopyFollow;
  leadAddr: string;
  change: PositionChange;
  sizing: SizingResult;
  followerEquityUsd: number;
  availableMarginUsd?: number;
  eventKey: string;
  followConfig?: FollowV21Config;
}): Promise<boolean> {
  const {
    follow,
    leadAddr,
    change: ch,
    sizing,
    followerEquityUsd,
    availableMarginUsd,
    eventKey,
    followConfig,
  } = args;
  let triggerType = mapTriggerType(ch.type);

  // 1. A flip is an ordered two-leg workflow. Never open the new side unless
  // the engine-managed old side was closed (or there was no engine position).
  if (ch.type === 'flip') {
    const closeChange: PositionChange = {
      ...ch,
      type: 'close',
      side: ch.side === 'long' ? 'short' : 'long',
      currSize: 0,
      notionalUsd: 0,
    };
    await handleReduce({
      follow,
      leadAddr,
      change: closeChange,
      triggerType: 'close',
      eventKey: `${eventKey}:flip-close`,
      followConfig,
    });
    const closeRecord = await prisma.copyTrade.findUnique({
      where: { eventKey: `${eventKey}:flip-close` },
      select: { orderActionStatus: true, errorMessage: true },
    });
    if (
      closeRecord?.orderActionStatus === 'failed' ||
      closeRecord?.orderActionStatus === 'pending'
    ) {
      await recordFailedCopyTrade({
        followId: follow.id,
        eventKey: `${eventKey}:flip-open`,
        change: ch,
        triggerType: 'open',
        errorMessage: `flip open cancelled: ${closeRecord.errorMessage ?? 'old side not confirmed closed'}`,
      });
      return true;
    }
    // Do not reuse the zero-sized reduction plan for the opposite side.
    // Only size it after rechecking the exchange and post-close collateral.
    let nextSizing = sizing;
    let equity = followerEquityUsd;
    let available = availableMarginUsd;
    if (followConfig && follow.state !== 'paused') {
      const positions = await getPositions(follow.user.address, undefined, {
        strictStock: true,
      }).catch(() => null);
      const flat =
        positions && !positions.some((p) => p.coin === ch.coin && Math.abs(Number(p.size)) > 0);
      const basis = flat ? await fetchFollowerSizingBasis(follow.user.address) : null;
      const lead = basis?.ok ? await getAccountSummary(leadAddr).catch(() => null) : null;
      if (!flat || !basis?.ok || !lead) {
        await recordSkippedCopyTrade({
          followId: follow.id,
          eventKey: `${eventKey}:flip-open`,
          change: ch,
          triggerType: 'open',
          reasonCode: 'FLIP_OPEN_UNVERIFIED',
          reason: 'flip open skipped: flat position or updated account equity unavailable',
        });
        return true;
      }
      equity = basis.equityUsd;
      available = basis.availableMarginUsd;
      nextSizing = computeTargetSize({
        leadNotionalUsd: ch.notionalUsd,
        leadEquityUsd: Number(lead.totalEquity),
        followerEquityUsd: equity,
        availableMarginUsd: available,
        leadLeverage: ch.leverage,
        notionalRatio: Number(follow.notionalRatio),
        followerMaxLeverage: follow.maxLeverage,
        allowMinFloorLift: true,
        sizingMode: followConfig.sizingMode,
        fixedOrderUsd: followConfig.fixedOrderUsd,
      });
    }
    return handleLiveCopy({
      follow,
      leadAddr,
      change: { ...ch, type: 'open', prevSize: 0 },
      sizing: nextSizing,
      followerEquityUsd: equity,
      availableMarginUsd: available,
      eventKey: `${eventKey}:flip-open`,
      followConfig,
    });
  }

  // 2. Reduce-side changes (close / decrease) are RISK-REDUCING and must NOT be
  //    gated by sizing or equity. A 'close' carries notionalUsd:0 which would otherwise trip
  //    sizing.shouldCopy=false, and a follower-equity fetch failure must never
  //    block an exit. Route straight to a reduceOnly close of the follower's own
  //    live position.
  if (ch.type === 'close' || ch.type === 'decrease') {
    return await handleReduce({
      follow,
      leadAddr,
      change: ch,
      triggerType,
      eventKey,
      followConfig,
    });
  }

  // Pausing is intentionally narrower than stopping: it rejects only risk
  // increases. A later lead decrease/close above still reaches handleReduce.
  if (follow.state === 'paused') {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: 'follow paused: new risk is disabled; reductions remain enabled',
      reasonCode: 'FOLLOW_PAUSED',
    });
    return true;
  }

  // Execution configuration is deliberately fail-closed for new exposure.
  // A missing/corrupt risk configuration must never inherit permissive
  // defaults, while the close/decrease branch above remains available.
  if (!followConfig) {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: 'risk configuration is unavailable: new exposure is disabled until it is restored',
      reasonCode: 'RISK_CONFIG_UNAVAILABLE',
    });
    return true;
  }

  // V2 theme authorization gates only risk-increasing legs. A flip has already
  // closed the old engine-owned side above; its recursive open reaches this
  // guard and is skipped if the market is outside the frozen theme list.
  const scopeDecision = isRiskIncreaseWithinScope(follow, ch.coin);
  if (!scopeDecision.allowed) {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: scopeDecision.reason ?? 'outside authorized theme',
    });
    return true;
  }

  // v3.0 HIP-3 RWA assetScope filter: only blocks risk-increasing opens/increases
  // on non-`xyz:` coins; risk-reducing closes/decreases above always pass through.
  if (followConfig?.assetScope === 'hip3_rwa' && !isHip3RwaCoin(ch.coin)) {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: `assetScope is hip3_rwa: skipping non-HIP-3 asset ${ch.coin}`,
      reasonCode: 'SCOPE_RWA_ONLY',
    });
    return true;
  }

  // ── Beta 1.0.4 Capital-Protection Guardrails (risk-increasing legs only) ──
  const autoPauseOnLeadDrift =
    followConfig?.autoPauseOnLeadDrift ?? DEFAULT_FOLLOW_V21_CONFIG.autoPauseOnLeadDrift;
  if (autoPauseOnLeadDrift) {
    const leadDrift = evaluateLeadStyleDrift({
      maxDrawdown30d: follow.smartMoney?.maxDrawdown30d,
      lastSyncedAt: follow.smartMoney?.lastSyncedAt,
      leadPositionLeverage: ch.leverage,
      followMaxLeverage: follow.maxLeverage,
    });
    if (leadDrift.drifted) {
      const detail = `Lead style drift detected: ${leadDrift.reasons.join('; ')}`;
      await autoPauseFollowForGuardrail({
        follow,
        followConfig,
        leadAddr,
        coin: ch.coin,
        reasonCode: 'LEAD_STYLE_DRIFT_PAUSED',
        detailMessage: detail,
      });
      await recordSkippedCopyTrade({
        followId: follow.id,
        eventKey,
        change: ch,
        triggerType,
        reason: detail,
        reasonCode: 'LEAD_STYLE_DRIFT_PAUSED',
      });
      return true;
    }
  }

  const maxDailyLossUsd =
    followConfig?.maxDailyLossUsd ?? DEFAULT_FOLLOW_V21_CONFIG.maxDailyLossUsd;
  if (maxDailyLossUsd != null && maxDailyLossUsd > 0) {
    const rolling24hNetPnl = await sumRolling24hRealizedNetPnlUsd(follow.id);
    if (rolling24hNetPnl <= -maxDailyLossUsd) {
      const detail = `24h realized net PnL ($${rolling24hNetPnl.toFixed(2)}) reached daily loss limit (-$${maxDailyLossUsd.toFixed(2)})`;
      await autoPauseFollowForGuardrail({
        follow,
        followConfig,
        leadAddr,
        coin: ch.coin,
        reasonCode: 'DAILY_LOSS_LIMIT_REACHED',
        detailMessage: detail,
      });
      await recordSkippedCopyTrade({
        followId: follow.id,
        eventKey,
        change: ch,
        triggerType,
        reason: detail,
        reasonCode: 'DAILY_LOSS_LIMIT_REACHED',
      });
      return true;
    }
  }

  const slCooldownMinutes =
    followConfig?.slCooldownMinutes ?? DEFAULT_FOLLOW_V21_CONFIG.slCooldownMinutes;
  if (slCooldownMinutes > 0 && (await isSlCooldownActive(follow.id, ch.coin))) {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: `post-SL cooldown active for ${ch.coin} (${slCooldownMinutes}m window)`,
      reasonCode: 'SL_COOLDOWN_ACTIVE',
    });
    return true;
  }

  const maxEntryDriftPct =
    followConfig?.maxEntryDriftPct ?? DEFAULT_FOLLOW_V21_CONFIG.maxEntryDriftPct;
  if (
    ch.entryPx != null &&
    Number.isFinite(ch.entryPx) &&
    ch.entryPx > 0 &&
    ch.currSize > 0 &&
    ch.notionalUsd > 0
  ) {
    const markPx = ch.notionalUsd / ch.currSize;
    const drift = evaluateEntryPriceDrift({
      side: ch.side,
      leadEntryPx: ch.entryPx,
      markPx,
      maxEntryDriftPct,
    });
    if (drift.exceeded) {
      await recordSkippedCopyTrade({
        followId: follow.id,
        eventKey,
        change: ch,
        triggerType,
        reason: `entry price drift ${(drift.driftPct * 100).toFixed(2)}% exceeds ${(maxEntryDriftPct * 100).toFixed(2)}% cap (lead entry ${ch.entryPx}, mark ${markPx.toFixed(4)})`,
        reasonCode: 'ENTRY_PRICE_DRIFT_EXCEEDED',
      });
      return true;
    }
  }

  // ── From here only risk-increasing open / increase remains. ──

  // 3. Fast pre-filter: if even the lead's full position fails sizing (dust /
  //    follower equity = 0 / below min floor), skip before hitting HL RPCs.
  if (!sizing.shouldCopy) {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: `sizing skipped: ${sizing.reason}`,
    });
    return true;
  }

  // 4. Do not net an automatic order against a position the user opened
  //    manually. Existing exposure is safe to add to only when this follow can
  //    prove the exact filled size it owns. When the live exchange account is
  //    completely flat in `ch.coin` and the ledger has a clean residual entry
  //    (e.g. protective stop-loss fired or user closed manually), reconcile it
  //    first so new opens are never permanently deadlocked.
  //    When a lead scales in (`increase`) and the follower has NO exposure on
  //    this coin yet (`!existing && managedSize === 0`), treat it cleanly as a
  //    fresh entry (`open`) so small/new followers can join leads that build in
  //    tranches.
  let effectiveSizing = sizing;
  try {
    const [positions, managed, acctOwned] = await Promise.all([
      getPositions(follow.user.address, undefined, { strictStock: true }),
      engineManagedPosition(follow.id, ch.coin),
      accountManagedPosition(follow.user.id, ch.coin),
    ]);
    const existing = positions.find((position) => position.coin === ch.coin);
    const liveSize = existing ? Math.abs(Number(existing.size)) : 0;
    let managedPos = managed.positions.get(ch.coin);
    if (
      !existing &&
      managed.unknownReasons.length === 0 &&
      managedPos &&
      managedPos.managedSize > 0
    ) {
      const currentMarkPx =
        ch.currSize > 0 && ch.notionalUsd > 0 ? ch.notionalUsd / ch.currSize : 0;
      const hadRealizedLoss =
        managed.lastOpenExpectedPrice != null &&
        currentMarkPx > 0 &&
        ((managedPos.side === 'long' && currentMarkPx < managed.lastOpenExpectedPrice) ||
          (managedPos.side === 'short' && currentMarkPx > managed.lastOpenExpectedPrice));
      await reconcileExternalFlatPosition({
        followId: follow.id,
        coin: ch.coin,
        eventKey,
        managed,
        triggerSlCooldown: hadRealizedLoss,
        slCooldownMinutes,
      });
      managedPos = undefined;
      if (hadRealizedLoss && slCooldownMinutes > 0) {
        await recordSkippedCopyTrade({
          followId: follow.id,
          eventKey,
          change: ch,
          triggerType,
          reason: `post-SL cooldown activated after losing external flat close on ${ch.coin} (${slCooldownMinutes}m window)`,
          reasonCode: 'SL_COOLDOWN_ACTIVE',
        });
        return true;
      }
    }
    const managedSize =
      managed.unknownReasons.length > 0
        ? null
        : !managedPos
          ? 0
          : managedPos.side === ch.side
            ? managedPos.managedSize
            : null;
    if (managed.hasUnprotectedExposure) {
      await recordSkippedCopyTrade({
        followId: follow.id,
        eventKey,
        change: ch,
        triggerType,
        reason: `unprotected residual ${ch.coin} exposure must be closed or reconciled before increasing risk`,
        reasonCode: 'UNPROTECTED_EXPOSURE',
      });
      return true;
    }
    const freshEntryFromScaleIn = ch.type === 'increase' && !existing && managedSize === 0;

    if ((ch.type === 'open' || freshEntryFromScaleIn) && followConfig?.maxOpenPositions) {
      const allRows = await prisma.copyTrade.findMany({
        where: { followId: follow.id, orderActionStatus: 'ok' },
        orderBy: [{ triggeredAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          coin: true,
          side: true,
          triggerType: true,
          filledSizeCoin: true,
          triggeredAt: true,
        },
      });
      const allManaged = managedPositionsFromRows(allRows);
      const liveCoins = new Set(positions.map((p) => p.coin));
      const openManagedCount = [...allManaged.positions.keys()].filter((c) =>
        liveCoins.has(c),
      ).length;
      if (openManagedCount >= followConfig.maxOpenPositions) {
        await recordSkippedCopyTrade({
          followId: follow.id,
          eventKey,
          change: ch,
          triggerType: 'open',
          reason: `maxOpenPositions (${followConfig.maxOpenPositions}) reached`,
          reasonCode: 'MAX_OPEN_POSITIONS_REACHED',
        });
        return true;
      }
    }

    if (ch.type === 'increase') {
      effectiveSizing = computeIncreaseTargetSize({
        baseSizing: sizing,
        prevSize: ch.prevSize,
        currSize: ch.currSize,
        followerEquityUsd,
        availableMarginUsd,
        hasExistingPosition: !freshEntryFromScaleIn,
        allowMinFloorLift: true,
      });
      if (!effectiveSizing.shouldCopy) {
        await recordSkippedCopyTrade({
          followId: follow.id,
          eventKey,
          change: ch,
          triggerType,
          reason: `sizing skipped: ${effectiveSizing.reason}`,
        });
        return true;
      }
      if (freshEntryFromScaleIn) {
        triggerType = 'open';
      }
    }

    const acctInSyncWithOtherFollows =
      Boolean(existing) &&
      existing!.side === ch.side &&
      acctOwned.unknownReasons.length === 0 &&
      !acctOwned.hasOppositeSide(ch.side) &&
      accountCopyPositionsInSync({
        totalManagedSize: acctOwned.totalSameSideSize(ch.side),
        liveSize,
      });

    const ownershipConflict =
      ch.type === 'open' || freshEntryFromScaleIn
        ? (Boolean(existing) && !acctInSyncWithOtherFollows) ||
          managedSize == null ||
          managedSize > 0
        : !existing ||
          existing.side !== ch.side ||
          managedSize == null ||
          (!copyPositionInSync({ managedSize, liveSize }) && !acctInSyncWithOtherFollows);
    if (ownershipConflict) {
      await recordSkippedCopyTrade({
        followId: follow.id,
        eventKey,
        change: ch,
        triggerType,
        reason:
          ch.type === 'open'
            ? `position conflict: ${ch.coin} already has account exposure or unresolved copy fills`
            : `position ownership drift: ${ch.coin} live size no longer matches this follow's fill ledger`,
      });
      await notifyCopyTradeFailed({
        userId: follow.user.id,
        leadAddress: leadAddr,
        change: ch,
        errorMessage:
          ch.type === 'open'
            ? `${ch.coin} 已有仓位或未核销的跟单成交，本次未自动开仓。请先检查现有仓位。`
            : `${ch.coin} 仓位与跟单成交记录不一致，本次未自动加仓。请检查是否有手动交易或止损成交。`,
      });
      return true;
    }
  } catch (err) {
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: `position ownership check failed: ${(err as Error).message}`,
    });
    return true;
  }

  // 6. Build the OPEN trade plan (close/decrease handled by handleReduce above).
  let plan: TradePlan;
  try {
    const side: 'buy' | 'sell' = ch.side === 'long' ? 'buy' : 'sell';
    plan = await planTrade({
      address: follow.user.address,
      coin: ch.coin,
      side,
      sizeUsd: effectiveSizing.targetNotionalUsd,
      leverage: effectiveSizing.targetLeverage,
      takeProfitPct: follow.takeProfitPct != null ? Number(follow.takeProfitPct) : undefined,
      stopLossPct: follow.stopLossPct != null ? Number(follow.stopLossPct) : undefined,
      userMaxLeverage: follow.maxLeverage,
    });
  } catch (err) {
    const m = (err as Error).message;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: `plan failed: ${m}`,
    });
    await notifyCopyTradeFailed({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      errorMessage: `plan failed: ${m}`,
    });
    logger.error(
      { followId: follow.id, coin: ch.coin, err: m },
      'copy-engine: plan construction failed',
    );
    return true;
  }

  if (plan.blocked) {
    const reason = `plan blocked: ${plan.warnings.map((w) => w.code).join(',') || 'unknown'}`;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: reason,
    });
    await notifyCopyTradeFailed({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      errorMessage: reason,
    });
    return true;
  }

  // 6. Persist the immutable plan and claim it before any exchange call.
  let durable: DurableCopyExecution;
  try {
    durable = await prepareDurableCopyExecution({
      follow,
      eventKey,
      change: ch,
      triggerType,
      plan,
    });
  } catch (err) {
    const m = (err as Error).message;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: `execution ledger failed: ${m}`,
    });
    logger.error(
      { followId: follow.id, coin: ch.coin, err: m },
      'copy-engine: durable execution preparation failed closed',
    );
    return true;
  }

  if (!durable.shouldExecute) {
    if (durable.priorResult) {
      await recordCopyTrade({
        followId: follow.id,
        eventKey,
        executionId: durable.executionId,
        change: ch,
        triggerType,
        result: durable.priorResult,
      });
    } else if (durable.priorFailure) {
      await recordFailedCopyTrade({
        followId: follow.id,
        eventKey,
        executionId: durable.executionId,
        change: ch,
        triggerType,
        errorMessage: durable.priorFailure,
      });
    }
    logger.info(
      { followId: follow.id, eventKey, executionId: durable.executionId },
      'copy-engine: event already claimed; duplicate order suppressed',
    );
    return true;
  }

  // 7. Execute the claimed immutable plan and write both ledgers.
  try {
    const result = await executePlan(durable.plan, {
      stillAuthorized: () => isCurrentLiveAuthorization(follow),
      persistFill: async (filledSize, oid) => {
        // A late checkpoint must never overwrite a terminal or reconciled result.
        await prisma.tradeExecution.updateMany({
          where: { id: durable.executionId, status: 'submitting' },
          data: {
            acceptedAt: new Date(),
            response: {
              actions: [
                { step: 'order', status: 'ok', filledSize, ...(oid == null ? {} : { oid }) },
              ],
            },
          },
        });
      },
    });
    requireRealExecution(result);
    const completed = await completeTradeExecution(durable.executionId, result);
    if (completed.status !== 'filled') {
      throw new Error(`copy execution ${completed.id} completed with status ${completed.status}`);
    }
    await recordCopyTrade({
      followId: follow.id,
      eventKey,
      executionId: durable.executionId,
      change: ch,
      triggerType,
      result,
    });
    await notifyCopyTradeSuccess({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      plan: durable.plan,
      result,
    });
    logger.info(
      {
        followId: follow.id,
        coin: ch.coin,
        type: ch.type,
        side: ch.side,
        notional: durable.plan.derived.sizeUsd,
        leverage: durable.plan.derived.leverage,
        simulated: result.simulated,
      },
      'copy-engine: LIVE execution succeeded',
    );
    return true;
  } catch (err) {
    const m = (err as Error).message;
    // STOPLOSS_FAILED means the OPEN order FILLED (the follower now holds a real,
    // naked position) but the stop-loss AND the emergency reduce-only close both
    // failed. Record order:'ok' so the reduce ownership gate recognises this as an
    // engine-held mirror and CAN close it on a later lead exit — otherwise the
    // naked position would strand. Every other failure here (no-fill, plan error,
    // or NAKED_POSITION_EMERGENCY_CLOSED = already flat) records order:'failed' and
    // is correctly treated as not-held.
    const failedExposure = err instanceof ExecutorError ? err.exposure : undefined;
    const remainingExposure = failedExposure
      ? Math.max(0, failedExposure.filledSize - failedExposure.closedSize)
      : 0;
    const filledButUnprotected =
      err instanceof ExecutorError && err.code === 'STOPLOSS_FAILED' && remainingExposure > 0;
    const needsReconciliation = executionNeedsReconciliation(err);
    await failTradeExecution(durable.executionId, {
      code: err instanceof ExecutorError ? err.code : 'COPY_EXECUTION_FAILED',
      message: m,
      needsReconciliation,
      ...(failedExposure ? { exposure: failedExposure } : {}),
    });
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      executionId: durable.executionId,
      change: ch,
      triggerType,
      partialActions: filledButUnprotected
        ? [
            {
              step: 'order',
              status: 'ok',
              oid: failedExposure?.oid,
              filledSize: remainingExposure,
            },
            { step: 'stopLoss', status: 'failed' },
          ]
        : undefined,
      // Keep the ownership ledger aligned to exposure that remains after the
      // emergency IOC. Gross opening fills would overstate what we may later
      // reduce and must not be sent to the ordinary fill-audit path.
      remainingSizeCoin: filledButUnprotected ? remainingExposure : undefined,
      copyOid: filledButUnprotected ? null : undefined,
      reasonCode: filledButUnprotected ? 'STOPLOSS_FAILED_REMAINING_EXPOSURE' : undefined,
      errorMessage: `execute failed: ${m}`,
    });
    await notifyCopyTradeFailed({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      errorMessage: `execute failed: ${m}`,
    });
    logger.error(
      { followId: follow.id, coin: ch.coin, err: m },
      'copy-engine: LIVE execution failed',
    );
    return true;
  }
}

/**
 * LIVE-mode handler for risk-REDUCING changes (close / decrease).
 *
 * Unlike an open, a reduce needs no sizing or equity check
 * — it unwinds whatever the FOLLOWER actually holds via a reduceOnly close, and
 * must never be blocked by a follower-equity fetch failure. If the follower has
 * no position (its own stop-loss already fired, or a prior tick closed it),
 * planClosePosition throws NoPositionError, which we treat as a benign no-op
 * (skipped row, no scary ❌ alert). Always returns true (a CopyTrade row written).
 */
async function handleReduce(args: {
  follow: CopyFollow;
  leadAddr: string;
  change: PositionChange;
  triggerType: 'open' | 'close' | 'modify';
  eventKey: string;
  allowExit?: boolean;
  managedCloseLease?: ManagedCloseLease;
  followConfig?: FollowV21Config;
}): Promise<boolean> {
  const { follow, leadAddr, change: ch, triggerType, eventKey, followConfig } = args;

  if (args.managedCloseLease) {
    const blocker = await managedCloseLeaseBlocker(follow.id, args.managedCloseLease);
    if (blocker) {
      if (blocker.code === 'CLOSE_REQUEST_LEASE_LOST') {
        logger.warn(
          { followId: follow.id, coin: ch.coin, blockerCode: blocker.code },
          'copy-engine: managed close lease belongs to another worker; this worker is stopping',
        );
        return false;
      }
      await blockManagedCloseLease(follow.id, args.managedCloseLease, blocker);
      logger.warn(
        { followId: follow.id, coin: ch.coin, blockerCode: blocker.code },
        'copy-engine: managed close stopped before planning because its lease is not executable',
      );
      return false;
    }
  }

  // 0. Reconstruct the exact filled base-asset size owned by this follow and
  // compare it with the live position. Any mismatch while a live position
  // exists means a partial stop fired or the user manually changed this coin.
  // Never guess which part is still owned. If the exchange account is proven
  // flat (`!anyLivePos`), safely reconcile stale ledger state and skip cleanly
  // instead of spamming failed reduce errors.
  let managed: ManagedPositionResult;
  let acctOwned: Awaited<ReturnType<typeof accountManagedPosition>>;
  let anyLivePos: Awaited<ReturnType<typeof getPositions>>[number] | undefined;
  let liveSize = 0;
  try {
    const [owned, accountOwned, positions] = await Promise.all([
      engineManagedPosition(follow.id, ch.coin),
      accountManagedPosition(follow.user.id, ch.coin),
      getPositions(follow.user.address, undefined, { strictStock: true }),
    ]);
    managed = owned;
    acctOwned = accountOwned;
    anyLivePos = positions.find((item) => item.coin === ch.coin);
    if (anyLivePos && anyLivePos.side === ch.side) liveSize = Math.abs(Number(anyLivePos.size));
  } catch (err) {
    const m = (err as Error).message;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: `reduce ownership check failed: ${m}`,
    });
    logger.error(
      { followId: follow.id, coin: ch.coin, err: m },
      'copy-engine: reduce ownership check failed — skipping to avoid touching a manual position',
    );
    return true;
  }

  if (!anyLivePos) {
    const slCooldownMinutes =
      followConfig?.slCooldownMinutes ?? DEFAULT_FOLLOW_V21_CONFIG.slCooldownMinutes;
    const reconciled = await reconcileExternalFlatPosition({
      followId: follow.id,
      coin: ch.coin,
      eventKey,
      managed,
      useDirectEventKey: Boolean(args.allowExit),
      triggerSlCooldown: follow.stopLossPct != null,
      slCooldownMinutes,
    });
    if (reconciled && args.allowExit) {
      return true;
    }
  }

  if (liveSize <= 0) {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: `reduce skipped: this follow holds no live ${ch.coin} size`,
    });
    logger.info(
      { followId: follow.id, coin: ch.coin, type: ch.type },
      'copy-engine: reduce skipped — follower holds no live same-side position',
    );
    return true;
  }

  if (managed.unknownReasons.length > 0) {
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: 'reduce skipped: exact engine-owned fill size is unavailable',
    });
    return true;
  }

  const managedPos = managed.positions.get(ch.coin);
  const managedSize = managedPos && managedPos.side === ch.side ? managedPos.managedSize : 0;
  if (managedSize <= 0) {
    await recordSkippedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      reason: `reduce skipped: this follow holds no live ${ch.coin} size`,
    });
    logger.info(
      { followId: follow.id, coin: ch.coin, type: ch.type },
      'copy-engine: reduce skipped — engine holds no live mirror (protects manual/stock positions)',
    );
    return true;
  }

  const totalManagedSameSide = acctOwned.totalSameSideSize(ch.side);
  if (
    !copyPositionInSync({ managedSize, liveSize }) &&
    !(
      acctOwned.unknownReasons.length === 0 &&
      !acctOwned.hasOppositeSide(ch.side) &&
      accountCopyPositionsInSync({ totalManagedSize: totalManagedSameSide, liveSize })
    )
  ) {
    const reason = `position ownership drift: managed=${managedSize}, live=${liveSize}`;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: reason,
    });
    await notifyCopyTradeFailed({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      errorMessage: `${ch.coin} 仓位与跟单成交记录不一致，本次未自动减仓。请检查是否有手动交易或止损成交。`,
    });
    logger.warn(
      { followId: follow.id, coin: ch.coin, managedSize, liveSize },
      'copy-engine: position ownership drift — skipping to protect manual exposure',
    );
    return true;
  }

  // 1. Reduce the exact size attributed to this follow.
  let plan: TradePlan;
  try {
    let leadReductionFraction = 1;
    if (ch.type === 'decrease') {
      const fraction = ch.prevSize > 0 ? (ch.prevSize - ch.currSize) / ch.prevSize : 0;
      if (fraction <= 0) {
        await recordSkippedCopyTrade({
          followId: follow.id,
          eventKey,
          change: ch,
          triggerType,
          reason: `invalid decrease fraction ${fraction}`,
        });
        return true;
      }
      leadReductionFraction = fraction;
    }
    plan = await planClosePosition({
      address: follow.user.address,
      coin: ch.coin,
      sizeCoin: managedReduceSize({ managedSize, liveSize, leadReductionFraction }),
    });
    // Hyperliquid only exempts FULL closes (closing the entire remaining
    // position) from the $10 minimum notional check; partial reduceOnly trims
    // below $10 are rejected with `minTradeNtlRejected`. When a partial trim
    // falls below $10, either promote to a full managed close (if >=80% exit
    // or the leftover would be dust < $10) or skip cleanly instead of failing.
    if (
      ch.type === 'decrease' &&
      Number.isFinite(plan.derived.sizeCoin) &&
      Number.isFinite(plan.derived.sizeUsd) &&
      plan.derived.sizeCoin < liveSize - 1e-10 &&
      plan.derived.sizeUsd < MIN_NOTIONAL_USD
    ) {
      const remainingNotionalUsd =
        Math.max(0, liveSize - plan.derived.sizeCoin) * plan.derived.entryPx;
      if (leadReductionFraction >= 0.8 || remainingNotionalUsd < MIN_NOTIONAL_USD) {
        plan = await planClosePosition({
          address: follow.user.address,
          coin: ch.coin,
          sizeCoin: managedSize,
        });
        logger.info(
          {
            followId: follow.id,
            coin: ch.coin,
            leadReductionFraction,
            remainingNotionalUsd,
          },
          'copy-engine: promoted sub-$10 partial reduce to full managed close',
        );
      } else {
        await recordSkippedCopyTrade({
          followId: follow.id,
          eventKey,
          change: ch,
          triggerType,
          reason: `partial reduce skipped: $${plan.derived.sizeUsd.toFixed(2)} < HL min $${MIN_NOTIONAL_USD}; holding until larger trim or full close`,
          reasonCode: 'REDUCE_BELOW_MIN_NOTIONAL',
        });
        logger.info(
          {
            followId: follow.id,
            coin: ch.coin,
            sizeUsd: plan.derived.sizeUsd,
          },
          'copy-engine: skipped sub-$10 partial reduce to avoid HL minTradeNtlRejected',
        );
        return true;
      }
    }
  } catch (err) {
    // Follower already flat → benign, not a failure.
    if (err instanceof NoPositionError) {
      await recordSkippedCopyTrade({
        followId: follow.id,
        eventKey,
        change: ch,
        triggerType,
        reason: 'follower already flat (no position to close)',
      });
      logger.info(
        { followId: follow.id, coin: ch.coin, type: ch.type },
        'copy-engine: reduce skipped — follower already flat',
      );
      return true;
    }
    const m = (err as Error).message;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: `close plan failed: ${m}`,
    });
    await notifyCopyTradeFailed({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      errorMessage: `平仓计划失败: ${m}`,
    });
    logger.error(
      { followId: follow.id, coin: ch.coin, err: m },
      'copy-engine: reduce plan construction failed',
    );
    return true;
  }

  if (plan.blocked) {
    const reason = `close plan blocked: ${plan.warnings.map((w) => w.code).join(',') || 'unknown'}`;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: reason,
    });
    await notifyCopyTradeFailed({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      errorMessage: `平仓被拦截: ${reason}`,
    });
    return true;
  }

  // 2. Persist and claim the reduce-only plan before any exchange call.
  let durable: DurableCopyExecution;
  try {
    durable = await prepareDurableCopyExecution({
      follow,
      eventKey,
      change: ch,
      triggerType,
      plan,
      allowExit: args.allowExit,
    });
  } catch (err) {
    const m = (err as Error).message;
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      change: ch,
      triggerType,
      errorMessage: `execution ledger failed: ${m}`,
    });
    logger.error(
      { followId: follow.id, coin: ch.coin, err: m },
      'copy-engine: durable reduce preparation failed closed',
    );
    return true;
  }

  if (!durable.shouldExecute) {
    if (durable.priorResult) {
      await recordCopyTrade({
        followId: follow.id,
        eventKey,
        executionId: durable.executionId,
        change: ch,
        triggerType,
        result: durable.priorResult,
      });
    } else if (durable.priorFailure) {
      await recordFailedCopyTrade({
        followId: follow.id,
        eventKey,
        executionId: durable.executionId,
        change: ch,
        triggerType,
        errorMessage: durable.priorFailure,
      });
    }
    logger.info(
      { followId: follow.id, eventKey, executionId: durable.executionId },
      'copy-engine: reduce event already claimed; duplicate order suppressed',
    );
    return true;
  }

  if (args.managedCloseLease) {
    const blocker = await managedCloseLeaseBlocker(follow.id, args.managedCloseLease);
    if (blocker) {
      await failTradeExecution(durable.executionId, {
        code: blocker.code,
        message: blocker.message,
      });
      await recordFailedCopyTrade({
        followId: follow.id,
        eventKey,
        executionId: durable.executionId,
        change: ch,
        triggerType,
        errorMessage: blocker.message,
        reasonCode: blocker.code,
      });
      if (blocker.code !== 'CLOSE_REQUEST_LEASE_LOST') {
        await blockManagedCloseLease(follow.id, args.managedCloseLease, blocker);
      }
      logger.warn(
        { followId: follow.id, coin: ch.coin, blockerCode: blocker.code },
        'copy-engine: managed close stopped before exchange submission because its lease is not executable',
      );
      return true;
    }
  }

  // 3. Execute the claimed reduce-only plan.
  try {
    const result = await executePlan(durable.plan);
    requireRealExecution(result);
    const completed = await completeTradeExecution(durable.executionId, result);
    if (completed.status !== 'filled') {
      throw new Error(`copy reduce execution ${completed.id} completed with ${completed.status}`);
    }
    await recordCopyTrade({
      followId: follow.id,
      eventKey,
      executionId: durable.executionId,
      change: ch,
      triggerType,
      result,
    });
    await notifyCopyReduceSuccess({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      result,
    });
    logger.info(
      { followId: follow.id, coin: ch.coin, type: ch.type, simulated: result.simulated },
      'copy-engine: LIVE reduce succeeded',
    );
    return true;
  } catch (err) {
    const m = (err as Error).message;
    await failTradeExecution(durable.executionId, {
      code: err instanceof ExecutorError ? err.code : 'COPY_REDUCE_FAILED',
      message: m,
      needsReconciliation: executionNeedsReconciliation(err),
    });
    await recordFailedCopyTrade({
      followId: follow.id,
      eventKey,
      executionId: durable.executionId,
      change: ch,
      triggerType,
      errorMessage: `close execute failed: ${m}`,
    });
    await notifyCopyTradeFailed({
      userId: follow.user.id,
      leadAddress: leadAddr,
      change: ch,
      errorMessage: `⚠️ 平仓执行失败，请立即去 HL 手动平仓！${m}`,
    });
    logger.error(
      { followId: follow.id, coin: ch.coin, err: m },
      'copy-engine: LIVE reduce execution failed',
    );
    return true;
  }
}
