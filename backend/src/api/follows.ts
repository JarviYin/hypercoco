import { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { evaluateStopLossBreach } from '../follows/copy-engine.js';
import {
  DEFAULT_FOLLOW_V21_CONFIG,
  type FollowV21Config,
  persistRiskConfig,
  readExecutionConfigs,
  validatedRiskConfig,
} from '../follows/follow-config.js';
import {
  LIVE_COPY_AUTHORIZATION_VERSION_V2,
  checkStopLossLiquidationBuffer,
  liveCopyAuthorizationSchema,
  liveCopyPreflightSchema,
} from '../follows/live-authorization.js';
import { managedPositionsFromRows } from '../follows/managed-close.js';
import { computeTargetSize } from '../follows/sizing.js';
import { getWsMirrorStatus } from '../follows/ws-mirror.js';
import { getAccountSummary, getPositions } from '../hyperliquid/account.js';
import { HlTradingClient } from '../hyperliquid/trading-client.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logEventOnce } from '../lib/events.js';
import { getRuntimeHealth } from '../lib/runtime-health.js';
import { getLiveReadiness, readinessBlockers } from '../live-agent/readiness.js';
import { effectiveCopyEngineMode } from '../live-agent/release-gates.js';
import { getCanonicalSymbol, validateFrozenThemeScope } from '../markets/catalog.js';
import { TRUSTED_METRIC_VERSION } from '../specialists/metrics.js';

/**
 * Real copy-trading lifecycle. Creating a Follow is unattended trading
 * authorization, so consent is explicit, versioned and checked server-side.
 */

const idParamSchema = z.object({ id: z.string().min(1) });
const stopBodySchema = z.object({ closeManagedPositions: z.boolean().default(false) }).default({});

function roundedAuditValue(value: number): number {
  return Number(value.toFixed(4));
}

function normalizeDrawdownFraction(raw: unknown): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Number((n > 1 ? n / 100 : n).toFixed(4));
}

function extractV21ConfigPatch(
  input: {
    sizingMode?: 'fixed_notional' | 'proportional';
    fixedOrderUsd?: number | null;
    maxOpenPositions?: number | null;
    syncFreshPositions?: boolean;
    assetScope?: 'hip3_rwa' | 'all';
    maxEntryDriftPct?: number;
    slCooldownMinutes?: number;
    maxDailyLossUsd?: number | null;
    autoPauseOnLeadDrift?: boolean;
  },
  opts?: { resetFreshSyncedAtOnEnable?: boolean; clearAutoPauseReason?: boolean },
): Partial<FollowV21Config> {
  return {
    ...(input.sizingMode !== undefined ? { sizingMode: input.sizingMode } : {}),
    ...(input.fixedOrderUsd !== undefined ? { fixedOrderUsd: input.fixedOrderUsd } : {}),
    ...(input.maxOpenPositions !== undefined && input.maxOpenPositions != null
      ? { maxOpenPositions: input.maxOpenPositions }
      : {}),
    ...(input.syncFreshPositions !== undefined
      ? {
          syncFreshPositions: input.syncFreshPositions,
          ...(opts?.resetFreshSyncedAtOnEnable && input.syncFreshPositions
            ? { freshSyncedAt: null }
            : {}),
        }
      : {}),
    ...(input.assetScope !== undefined ? { assetScope: input.assetScope } : {}),
    ...(input.maxEntryDriftPct !== undefined ? { maxEntryDriftPct: input.maxEntryDriftPct } : {}),
    ...(input.slCooldownMinutes !== undefined
      ? { slCooldownMinutes: input.slCooldownMinutes }
      : {}),
    ...(input.maxDailyLossUsd !== undefined ? { maxDailyLossUsd: input.maxDailyLossUsd } : {}),
    ...(input.autoPauseOnLeadDrift !== undefined
      ? { autoPauseOnLeadDrift: input.autoPauseOnLeadDrift }
      : {}),
    ...(opts?.clearAutoPauseReason ? { lastAutoPauseReason: null } : {}),
  };
}

function closeWorkerStatus() {
  const health = getRuntimeHealth('copy-engine');
  const maxAgeMs = Math.max(5 * 60_000, env.COPY_ENGINE_INTERVAL_SECONDS * 3 * 1000);
  const fresh = health != null && Date.now() - health.updatedAt <= maxAgeMs;
  if (!env.ENABLE_SCHEDULER)
    return { status: 'disabled' as const, updatedAt: null, message: 'scheduler is disabled' };
  if (effectiveCopyEngineMode(env.COPY_ENGINE_MODE) !== 'live')
    return { status: 'blocked' as const, updatedAt: null, message: 'COPY_ENGINE_MODE is not live' };
  if (env.EXECUTOR_MODE !== 'live')
    return { status: 'blocked' as const, updatedAt: null, message: 'EXECUTOR_MODE is not live' };
  if (!health)
    return {
      status: 'starting' as const,
      updatedAt: null,
      message: 'copy engine has not reported a tick',
    };
  if (!fresh)
    return {
      status: 'stale' as const,
      updatedAt: new Date(health.updatedAt).toISOString(),
      message: health.message ?? 'copy engine heartbeat is stale',
    };
  return {
    status: health.status,
    updatedAt: new Date(health.updatedAt).toISOString(),
    message: health.message ?? null,
  };
}

function closeProgress(follow: {
  state: string;
  closeRequestId: string | null;
  closeManagedRequestedAt: Date | null;
  closeManagedCompletedAt: Date | null;
  closeManagedStatus: string;
  closeManagedAttemptCount: number;
  closeManagedLastAttemptAt: Date | null;
  closeManagedBlockerCode: string | null;
  closeManagedErrorMessage: string | null;
  closeManagedRemainingPositions: unknown;
}) {
  if (!follow.closeRequestId && follow.state !== 'close_requested') return null;
  const worker = closeWorkerStatus();
  const blocked = worker.status === 'disabled' || worker.status === 'blocked';
  return {
    status: follow.closeManagedCompletedAt
      ? 'completed'
      : blocked
        ? 'blocked'
        : follow.closeManagedStatus || 'requested',
    requestId: follow.closeRequestId,
    requestedAt: follow.closeManagedRequestedAt?.toISOString() ?? null,
    lastAttemptAt: follow.closeManagedLastAttemptAt?.toISOString() ?? null,
    completedAt: follow.closeManagedCompletedAt?.toISOString() ?? null,
    attemptCount: follow.closeManagedAttemptCount ?? 0,
    remainingPositions: Array.isArray(follow.closeManagedRemainingPositions)
      ? follow.closeManagedRemainingPositions
      : [],
    blockerCode: blocked
      ? worker.status === 'disabled'
        ? 'SCHEDULER_DISABLED'
        : env.EXECUTOR_MODE !== 'live'
          ? 'EXECUTOR_MODE_NOT_LIVE'
          : 'COPY_ENGINE_MODE_NOT_LIVE'
      : follow.closeManagedBlockerCode,
    errorMessage: blocked ? worker.message : follow.closeManagedErrorMessage,
    worker,
  };
}

function persistedCloseMessage(status: string): string {
  if (status === 'blocked' || status === 'failed')
    return '跟单仓位尚未确认关闭，需要根据 Request ID 检查执行记录或人工处理；系统不会把它显示为已平仓。';
  if (status === 'processing') return '仅跟单引擎持有的仓位正在异步关闭中。';
  return '关闭请求已登记；完成前不会显示为已平仓。';
}

function normalizedScope(input: z.infer<typeof liveCopyPreflightSchema>) {
  return input.authorizationVersion === LIVE_COPY_AUTHORIZATION_VERSION_V2
    ? validateFrozenThemeScope(input.scope)
    : { ok: true as const, symbols: null };
}

async function ownedUser(address: string) {
  return prisma.user.findUnique({ where: { address }, select: { id: true } });
}

async function ensureEligibleV2Lead(args: { leadId: string; scopeKey: string }) {
  const specialty = await prisma.traderSpecialty.findUnique({
    where: { smartMoneyId_themeKey: { smartMoneyId: args.leadId, themeKey: args.scopeKey } },
    select: { metricVersion: true, scoreStatus: true, status: true, lastSyncedAt: true },
  });
  const fresh =
    specialty?.lastSyncedAt != null &&
    Date.now() - specialty.lastSyncedAt.getTime() <= 24 * 60 * 60 * 1000;
  if (
    !specialty ||
    specialty.metricVersion !== TRUSTED_METRIC_VERSION ||
    specialty.scoreStatus !== 'eligible' ||
    specialty.status !== 'qualified' ||
    !fresh
  ) {
    return {
      ok: false as const,
      reason: 'LEAD_SPECIALTY_NOT_ELIGIBLE',
      specialty: specialty
        ? {
            metricVersion: specialty.metricVersion,
            scoreStatus: specialty.scoreStatus,
            status: specialty.status,
            lastSyncedAt: specialty.lastSyncedAt,
          }
        : null,
    };
  }
  return { ok: true as const };
}

async function preflightSnapshot(args: {
  followerAddress: string;
  leadAddress: string;
  notionalRatio: number;
  maxLeverage: number;
  sizingMode?: 'fixed_notional' | 'proportional';
  fixedOrderUsd?: number | null;
  scopeSymbols: string[] | null;
}) {
  // Preflight only needs perp/spot/stock equity + perpCollateralAvailable
  // (lightweight skips unused vault/portfolio/userAbstraction endpoints = 60w each).
  const [readiness, follower, leadSummary, leadPositions] = await Promise.all([
    getLiveReadiness(args.followerAddress, { lightweight: true }),
    getAccountSummary(args.followerAddress, undefined, { lightweight: true }),
    getAccountSummary(args.leadAddress, undefined, { lightweight: true }),
    getPositions(args.leadAddress, undefined, { strictStock: true }),
  ]);
  const inScope = leadPositions.filter((position) => {
    if (!args.scopeSymbols) return true;
    const canonical = getCanonicalSymbol(position.coin);
    return canonical != null && args.scopeSymbols.includes(canonical);
  });
  const leadThemeNotionalUsd = inScope.reduce(
    (sum, position) => sum + Math.abs(Number(position.positionValue)),
    0,
  );
  // For full-account follows (no theme scope) where a whale splits equity
  // across many positions, estimate a TYPICAL single-position mirror order
  // (median position notional) rather than the sum of all 50 positions — the
  // live copy engine sizes each coin independently and skips orders < $10.
  const sortedNotionals = inScope
    .map((position) => Math.abs(Number(position.positionValue)))
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  const medianSinglePositionNotionalUsd =
    sortedNotionals.length > 0 ? sortedNotionals[Math.floor((sortedNotionals.length - 1) / 2)]! : 0;
  const estimateLeadNotionalUsd =
    !args.scopeSymbols && inScope.length > 1
      ? medianSinglePositionNotionalUsd
      : leadThemeNotionalUsd;
  const representative = inScope[0];
  const followerTotalEquity = Number(follower.totalEquity);
  const followerAvailMargin = Number(follower.perpCollateralAvailable);
  const sizing = representative
    ? computeTargetSize({
        leadNotionalUsd: estimateLeadNotionalUsd,
        leadEquityUsd: Number(leadSummary.totalEquity),
        followerEquityUsd:
          Number.isFinite(followerTotalEquity) && followerTotalEquity > 0
            ? followerTotalEquity
            : followerAvailMargin,
        availableMarginUsd: followerAvailMargin,
        leadLeverage: representative.leverage.value,
        notionalRatio: args.notionalRatio,
        followerMaxLeverage: args.maxLeverage,
        allowMinFloorLift: true,
        sizingMode: args.sizingMode,
        fixedOrderUsd: args.fixedOrderUsd,
      })
    : computeTargetSize({
        leadNotionalUsd: 0,
        leadEquityUsd: Number(leadSummary.totalEquity),
        followerEquityUsd:
          Number.isFinite(followerTotalEquity) && followerTotalEquity > 0
            ? followerTotalEquity
            : followerAvailMargin,
        availableMarginUsd: followerAvailMargin,
        leadLeverage: 1,
        notionalRatio: args.notionalRatio,
        followerMaxLeverage: args.maxLeverage,
        allowMinFloorLift: true,
        sizingMode: args.sizingMode,
        fixedOrderUsd: args.fixedOrderUsd,
      });
  return {
    readiness,
    blockers: readinessBlockers(readiness),
    totalEquityUsd: Number(follower.totalEquity),
    followerEquityUsd: Number(follower.perpCollateralAvailable),
    leadEquityUsd: Number(leadSummary.totalEquity),
    leadThemeExposure: {
      notionalUsd: leadThemeNotionalUsd,
      positions: inScope.map((position) => ({
        coin: position.coin,
        side: position.side,
        notionalUsd: Math.abs(Number(position.positionValue)),
        leverage: position.leverage.value,
      })),
      fetchedAt: new Date().toISOString(),
    },
    estimate: {
      shouldCopy: sizing.shouldCopy,
      notionalUsd: sizing.targetNotionalUsd,
      marginUsd: sizing.targetLeverage > 0 ? sizing.targetNotionalUsd / sizing.targetLeverage : 0,
      effectiveLeverage: sizing.targetLeverage,
      leadExposureFraction: sizing.leadFraction,
      liftedToMin: Boolean(sizing.liftedToMin),
      reason: sizing.reason,
    },
  };
}

async function validateScopeLeverage(scopeSymbols: string[] | null, requested: number) {
  if (!scopeSymbols) return { ok: true as const, effectiveMaxLeverage: null };
  try {
    const client = new HlTradingClient();
    const metas = await Promise.all(scopeSymbols.map((symbol) => client.getCoinMeta(symbol)));
    const effectiveMaxLeverage = Math.min(...metas.map((meta) => meta.maxLeverage));
    return requested <= effectiveMaxLeverage
      ? { ok: true as const, effectiveMaxLeverage }
      : { ok: false as const, effectiveMaxLeverage };
  } catch {
    return { ok: false as const, effectiveMaxLeverage: null };
  }
}

export async function followsRoutes(app: FastifyInstance): Promise<void> {
  app.setErrorHandler((error, _req, reply) => {
    const code = error instanceof Error && 'code' in error ? error.code : null;
    if (code === 'P2025' || code === 'P2002') {
      return reply
        .code(409)
        .send({ error: 'FollowChanged', message: 'Refresh the follow before retrying.' });
    }
    return reply.send(error);
  });
  /** Preview readiness and deterministic risk sizing before the user grants live authorization. */
  app.post('/api/follows/preflight', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = liveCopyPreflightSchema.safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    const slGuard = checkStopLossLiquidationBuffer(
      parsed.data.stopLossPct,
      parsed.data.maxLeverage,
    );
    if (!slGuard.ok) {
      return reply.code(400).send({
        error: slGuard.code,
        message: slGuard.message,
        maxSafeStopLossPct: slGuard.maxSafeStopLossPct,
        stopLossPct: slGuard.stopLossPct,
        maxLeverage: slGuard.maxLeverage,
      });
    }
    const scope = normalizedScope(parsed.data);
    if (!scope.ok)
      return reply
        .code(409)
        .send({ error: 'FollowScopeChanged', currentSymbols: scope.currentSymbols });
    const user = await ownedUser(req.user.sub);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    const lead = await prisma.smartMoney.findUnique({
      where: { address: parsed.data.leadAddress.toLowerCase() },
      select: { id: true, address: true },
    });
    if (!lead) return reply.code(404).send({ error: 'LeadNotTracked' });
    if (parsed.data.authorizationVersion === LIVE_COPY_AUTHORIZATION_VERSION_V2) {
      const eligible = await ensureEligibleV2Lead({
        leadId: lead.id,
        scopeKey: parsed.data.scope.key,
      });
      if (!eligible.ok)
        return reply.code(409).send({ error: eligible.reason, specialty: eligible.specialty });
    }
    const leverage = await validateScopeLeverage(scope.symbols, parsed.data.maxLeverage);
    if (!leverage.ok) {
      return reply.code(409).send({
        error: 'FOLLOW_LEVERAGE_UNAVAILABLE',
        effectiveMaxLeverage: leverage.effectiveMaxLeverage,
      });
    }
    const snapshot = await preflightSnapshot({
      followerAddress: req.user.sub,
      leadAddress: lead.address,
      notionalRatio: parsed.data.notionalRatio,
      maxLeverage: parsed.data.maxLeverage,
      sizingMode: parsed.data.sizingMode,
      fixedOrderUsd: parsed.data.fixedOrderUsd,
      scopeSymbols: scope.symbols,
    });
    const executionMode = effectiveCopyEngineMode(env.COPY_ENGINE_MODE);
    const reasons = [
      ...snapshot.blockers,
      ...(executionMode === 'live' ? [] : ['LIVE_COPY_DISABLED']),
    ];
    const ready = snapshot.readiness.canConfirm && reasons.length === 0;
    return {
      executionMode,
      canAuthorize: ready,
      ready,
      reasons,
      availableEquityUsd: snapshot.followerEquityUsd,
      estimatedNotionalUsd: snapshot.estimate.notionalUsd,
      estimatedMarginUsd: snapshot.estimate.marginUsd,
      effectiveMaxLeverage: leverage.effectiveMaxLeverage,
      maxLeverage: leverage.effectiveMaxLeverage,
      executionPollSeconds: env.COPY_ENGINE_INTERVAL_SECONDS,
      leadThemeExposurePct:
        snapshot.leadEquityUsd > 0
          ? snapshot.leadThemeExposure.notionalUsd / snapshot.leadEquityUsd
          : null,
      ...snapshot,
      futureChangesOnly: true,
      pollIntervalSeconds: env.COPY_ENGINE_INTERVAL_SECONDS,
      scope:
        parsed.data.authorizationVersion === LIVE_COPY_AUTHORIZATION_VERSION_V2
          ? parsed.data.scope
          : null,
    };
  });
  /**
   * POST /api/follows — start following a leaderboard wallet.
   * Idempotent per (user, lead): re-following updates the config and re-enables.
   */
  app.post('/api/follows', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = liveCopyAuthorizationSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const {
      leadAddress,
      notionalRatio,
      maxLeverage,
      stopLossPct,
      takeProfitPct,
      authorizationVersion,
    } = parsed.data;
    const slGuard = checkStopLossLiquidationBuffer(stopLossPct, maxLeverage);
    if (!slGuard.ok) {
      return reply.code(400).send({
        error: slGuard.code,
        message: slGuard.message,
        maxSafeStopLossPct: slGuard.maxSafeStopLossPct,
        stopLossPct: slGuard.stopLossPct,
        maxLeverage: slGuard.maxLeverage,
      });
    }
    const scope = normalizedScope(parsed.data);
    if (!scope.ok) {
      return reply.code(409).send({
        error: 'FollowScopeChanged',
        message: '主题目录已更新。请核对最新资产列表后重新确认真实跟单。',
        currentSymbols: scope.currentSymbols,
      });
    }
    const storedScopeSymbols = authorizationVersion === 2 ? (scope.symbols ?? []) : Prisma.DbNull;

    const user = await ownedUser(req.user.sub);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });

    const executionMode = effectiveCopyEngineMode(env.COPY_ENGINE_MODE);
    if (executionMode !== 'live') {
      return reply.code(503).send({
        error: 'LiveCopyUnavailable',
        message: '真实跟单服务尚未启用，本次未创建跟单授权。',
      });
    }
    const readiness = await getLiveReadiness(req.user.sub);
    const blockers = readinessBlockers(readiness);
    if (!readiness.canConfirm || blockers.length > 0) {
      return reply.code(409).send({
        error: 'LiveCopyNotReady',
        blockers,
        message: '真实跟单尚未就绪。请先完成入金、Agent 与 Builder 授权后再开启。',
      });
    }

    const lead = await prisma.smartMoney.findUnique({
      where: { address: leadAddress.toLowerCase() },
      select: { id: true },
    });
    if (!lead) {
      return reply
        .code(404)
        .send({ error: 'LeadNotTracked', message: '该钱包不在聪明钱榜单里，暂不可跟单。' });
    }
    if (authorizationVersion === LIVE_COPY_AUTHORIZATION_VERSION_V2) {
      const eligible = await ensureEligibleV2Lead({
        leadId: lead.id,
        scopeKey: parsed.data.scope.key,
      });
      if (!eligible.ok) {
        return reply.code(409).send({
          error: eligible.reason,
          specialty: eligible.specialty,
          message: '该主题的专业度数据尚未达到可跟单标准，暂不能创建新的真实跟单授权。',
        });
      }
    }
    const leverage = await validateScopeLeverage(scope.symbols, maxLeverage);
    if (!leverage.ok) {
      return reply.code(409).send({
        error: 'FOLLOW_LEVERAGE_UNAVAILABLE',
        effectiveMaxLeverage: leverage.effectiveMaxLeverage,
      });
    }

    const existing = await prisma.follow.findUnique({
      where: { userId_smartMoneyId: { userId: user.id, smartMoneyId: lead.id } },
      select: { id: true, authorizationRevision: true, state: true, closeManagedCompletedAt: true },
    });
    if (existing?.state === 'close_requested' && !existing.closeManagedCompletedAt) {
      return reply.code(409).send({
        error: 'FollowClosePending',
        message: '该跟单关系正在异步关闭仅属于它的仓位。关闭完成前不能重新开启，避免新旧授权竞争。',
      });
    }

    const previous = existing
      ? (await readExecutionConfigs([existing])).get(existing.id)
      : undefined;
    if (existing?.authorizationRevision && !previous && !parsed.data.sizingMode) {
      return reply.code(409).send({ error: 'FollowRiskReauthorizationRequired' });
    }
    const v21Config = validatedRiskConfig(
      extractV21ConfigPatch(parsed.data, {
        resetFreshSyncedAtOnEnable: true,
        clearAutoPauseReason: true,
      }),
      previous,
    );
    if (!v21Config) return reply.code(400).send({ error: 'InvalidRiskConfig' });
    const follow = await prisma.follow.upsert({
      where: {
        userId_smartMoneyId: { userId: user.id, smartMoneyId: lead.id },
        authorizationRevision: existing?.authorizationRevision ?? 0,
      },
      create: {
        userId: user.id,
        smartMoneyId: lead.id,
        notionalRatio,
        maxLeverage,
        stopLossPct,
        ...(takeProfitPct !== undefined ? { takeProfitPct } : {}),
        enabled: true,
        state: 'active',
        pausedAt: null,
        closeRequestId: null,
        closeManagedRequestedAt: null,
        closeManagedCompletedAt: null,
        liveAuthorizedAt: new Date(),
        liveAuthorizationVersion: authorizationVersion,
        scopeType: authorizationVersion === 2 ? parsed.data.scope.type : null,
        scopeKey: authorizationVersion === 2 ? parsed.data.scope.key : null,
        scopeSymbols: storedScopeSymbols,
        scopeCatalogVersion: authorizationVersion === 2 ? parsed.data.scope.catalogVersion : null,
      },
      update: {
        notionalRatio,
        maxLeverage,
        stopLossPct,
        ...(takeProfitPct !== undefined ? { takeProfitPct } : {}),
        enabled: true,
        state: 'active',
        pausedAt: null,
        stoppedAt: null,
        closeRequestId: null,
        closeManagedRequestedAt: null,
        closeManagedCompletedAt: null,
        authorizationRevision: { increment: 1 },
        liveAuthorizedAt: new Date(),
        liveAuthorizationVersion: authorizationVersion,
        scopeType: authorizationVersion === 2 ? parsed.data.scope.type : null,
        scopeKey: authorizationVersion === 2 ? parsed.data.scope.key : null,
        scopeSymbols: storedScopeSymbols,
        scopeCatalogVersion: authorizationVersion === 2 ? parsed.data.scope.catalogVersion : null,
      },
    });
    // Funnel milestone: user's first follow (idempotent, once per user).
    void logEventOnce({ type: 'first_follow', userId: user.id });
    await persistRiskConfig(follow, v21Config);
    return { follow: { ...follow, ...v21Config, v21Config }, executionMode };
  });

  /**
   * GET /api/follows — my real-money copy authorizations and executions.
   */
  app.get('/api/follows', { preHandler: [requireAuth] }, async (req, reply) => {
    const user = await prisma.user.findUnique({
      where: { address: req.user.sub },
      select: { id: true, agentApprovedAt: true, agentKmsKeyId: true },
    });
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });

    const follows = await prisma.follow.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      include: {
        smartMoney: {
          select: {
            address: true,
            cohort: true,
            perpEquity: true,
            pnlAllTime: true,
            maxDrawdown30d: true,
            lastSyncedAt: true,
          },
        },
        // Actual executed copies (LIVE mode) — what the user really wants to see.
        copyTrades: {
          orderBy: { triggeredAt: 'desc' },
          take: 8,
          select: {
            id: true,
            coin: true,
            side: true,
            triggerType: true,
            orderActionStatus: true,
            copyOid: true,
            filledSizeCoin: true,
            filledNotionalUsd: true,
            expectedPrice: true,
            fillPrice: true,
            feeUsd: true,
            slippageUsd: true,
            realizedPnlUsd: true,
            unrealizedPnlUsd: true,
            netPnlUsd: true,
            reasonCode: true,
            requestId: true,
            errorMessage: true,
            triggeredAt: true,
            submittedAt: true,
            executedAt: true,
          },
        },
      },
    });
    const MAX_AUDIT_ROWS = 2_000;
    const auditSelect = {
      id: true,
      followId: true,
      coin: true,
      side: true,
      triggerType: true,
      orderActionStatus: true,
      filledSizeCoin: true,
      filledNotionalUsd: true,
      feeUsd: true,
      slippageUsd: true,
      realizedPnlUsd: true,
      netPnlUsd: true,
      reasonCode: true,
      triggeredAt: true,
    } as const;

    // Scope audit queries PER follow and separate `ok` rows from `skipped`/`failed`
    // rows so noisy skip volume on one follow (or within one follow) can NEVER
    // truncate another follow's executed ownership ledger or PnL history.
    const auditRowsByFollow = new Map<
      string,
      Array<{
        id?: string;
        followId: string;
        coin?: string;
        side?: string;
        triggerType?: string;
        orderActionStatus: string;
        filledSizeCoin?: unknown;
        filledNotionalUsd?: unknown;
        feeUsd?: unknown;
        slippageUsd?: unknown;
        realizedPnlUsd?: unknown;
        netPnlUsd?: unknown;
        reasonCode?: string | null;
        triggeredAt?: Date | string;
      }>
    >();
    const countsByFollow = new Map<string, { ok: number; skipped: number; failed: number }>();

    if (follows.length > 0) {
      const followIds = follows.map((follow) => follow.id);
      const hasGroupBy = typeof prisma.copyTrade.groupBy === 'function';
      const [groupedCounts, perFollowRows] = await Promise.all([
        hasGroupBy
          ? prisma.copyTrade.groupBy({
              by: ['followId', 'orderActionStatus'],
              where: {
                followId: { in: followIds },
                orderActionStatus: { in: ['ok', 'skipped', 'failed'] },
              },
              _count: { _all: true },
            })
          : Promise.resolve(null),
        Promise.all(
          follows.map(async (follow) => {
            const [okRows, nonOkRows] = await Promise.all([
              prisma.copyTrade.findMany({
                where: { followId: follow.id, orderActionStatus: 'ok' },
                orderBy: [{ triggeredAt: 'desc' }, { id: 'desc' }],
                take: MAX_AUDIT_ROWS,
                select: auditSelect,
              }),
              prisma.copyTrade.findMany({
                where: { followId: follow.id, orderActionStatus: { in: ['failed', 'skipped'] } },
                orderBy: [{ triggeredAt: 'desc' }, { id: 'desc' }],
                take: MAX_AUDIT_ROWS,
                select: auditSelect,
              }),
            ]);
            // Filter strictly by followId + status for defense-in-depth (and test mocks).
            const combined = [
              ...okRows.filter((r) => r.followId === follow.id && r.orderActionStatus === 'ok'),
              ...nonOkRows.filter(
                (r) =>
                  r.followId === follow.id &&
                  (r.orderActionStatus === 'failed' || r.orderActionStatus === 'skipped'),
              ),
            ];
            combined.sort((a, b) => {
              const ta = a.triggeredAt ? new Date(a.triggeredAt).getTime() : 0;
              const tb = b.triggeredAt ? new Date(b.triggeredAt).getTime() : 0;
              if (ta !== tb) return ta - tb;
              return String(a.id ?? '').localeCompare(String(b.id ?? ''));
            });
            return [follow.id, combined] as const;
          }),
        ),
      ]);

      for (const [followId, rows] of perFollowRows) {
        auditRowsByFollow.set(followId, rows);
      }
      if (Array.isArray(groupedCounts)) {
        for (const followId of followIds) {
          countsByFollow.set(followId, { ok: 0, skipped: 0, failed: 0 });
        }
        for (const g of groupedCounts) {
          const entry = countsByFollow.get(g.followId) ?? { ok: 0, skipped: 0, failed: 0 };
          const c = g._count?._all ?? 0;
          if (g.orderActionStatus === 'ok') entry.ok += c;
          else if (g.orderActionStatus === 'skipped') entry.skipped += c;
          else if (g.orderActionStatus === 'failed') entry.failed += c;
          countsByFollow.set(g.followId, entry);
        }
      }
    }

    const livePositions =
      follows.length === 0
        ? []
        : await getPositions(req.user.sub, undefined, { strictStock: true }).catch(() =>
            getPositions(req.user.sub).catch(() => []),
          );
    const livePosByCoin = new Map(livePositions.map((p) => [p.coin, p] as const));
    const wsMirrorStatus = getWsMirrorStatus();
    const engineHealth = getRuntimeHealth('copy-engine');
    const lastTickAt = engineHealth ? new Date(engineHealth.updatedAt).toISOString() : null;
    const nextCheckAt = engineHealth
      ? new Date(engineHealth.updatedAt + env.COPY_ENGINE_INTERVAL_SECONDS * 1000).toISOString()
      : null;
    const syncMode = wsMirrorStatus.connected ? ('realtime_ws' as const) : ('polling' as const);

    // Precompute managed ownership per follow and total claimed size per
    // (coin, side) across all follows so attributed exposure/PnL across
    // multiple follows on the same coin can never exceed 100% of live size.
    const managedByFollow = new Map<string, ReturnType<typeof managedPositionsFromRows>>();
    const totalClaimedByCoinSide = new Map<string, number>();
    for (const follow of follows) {
      const terminal = auditRowsByFollow.get(follow.id) ?? [];
      const executed = terminal.filter((trade) => trade.orderActionStatus === 'ok');
      const managed = managedPositionsFromRows(
        executed.map((t, idx) => ({
          id: t.id ?? `${follow.id}-${idx}`,
          coin: t.coin ?? 'UNKNOWN',
          side: t.side ?? 'long',
          triggerType: t.triggerType ?? 'open',
          filledSizeCoin: t.filledSizeCoin ?? null,
          triggeredAt: t.triggeredAt ? new Date(t.triggeredAt) : new Date(0),
        })),
      );
      managedByFollow.set(follow.id, managed);
      for (const [coin, owned] of managed.positions.entries()) {
        const key = `${coin}:${owned.side}`;
        totalClaimedByCoinSide.set(key, (totalClaimedByCoinSide.get(key) ?? 0) + owned.managedSize);
      }
    }

    // Surface whether copies will actually execute, so the UI can warn "following but
    // not yet active — finish agent onboarding" instead of implying live copying.
    const v21Configs = await readExecutionConfigs(follows);
    const followsWithAudit = follows.map((follow) => {
      const cfg = v21Configs.get(follow.id) ?? { ...DEFAULT_FOLLOW_V21_CONFIG };
      const terminal = auditRowsByFollow.get(follow.id) ?? [];
      const executed = terminal.filter((trade) => trade.orderActionStatus === 'ok');
      const counts = countsByFollow.get(follow.id) ?? {
        ok: executed.length,
        skipped: terminal.filter((trade) => trade.orderActionStatus === 'skipped').length,
        failed: terminal.filter((trade) => trade.orderActionStatus === 'failed').length,
      };
      const failedCount = counts.failed;

      // Reconstruct open positions owned by this follow & value them against live HL state
      const managed = managedByFollow.get(follow.id) ?? managedPositionsFromRows([]);
      const openPositions: Array<{
        coin: string;
        side: 'long' | 'short';
        size: number;
        entryPx: number;
        markPx: number;
        exposureUsd: number;
        unrealizedPnlUsd: number;
        roePct: number;
        fundingUsd: number;
        leverage: number;
      }> = [];
      let maxDrawdownPct = 0;
      const slLimit = follow.stopLossPct != null ? Number(follow.stopLossPct) : null;

      for (const [coin, owned] of managed.positions.entries()) {
        const live = livePosByCoin.get(coin);
        if (!live || live.side !== owned.side) continue;
        const liveSize = Math.abs(Number(live.size));
        if (!Number.isFinite(liveSize) || liveSize <= 0) continue;
        const totalClaimed =
          totalClaimedByCoinSide.get(`${coin}:${owned.side}`) ?? owned.managedSize;
        const attributionDenom = Math.max(liveSize, totalClaimed);
        const share =
          attributionDenom > 0 ? Math.max(0, Math.min(1, owned.managedSize / attributionDenom)) : 0;
        const ownedSize = liveSize * share;
        const liveNotional = Math.abs(Number(live.positionValue));
        const rawEntryPx = Number(live.entryPx);
        const entryPx = Number.isFinite(rawEntryPx) && rawEntryPx > 0 ? rawEntryPx : 0;
        const markPx =
          liveSize > 0 && Number.isFinite(liveNotional) && liveNotional > 0
            ? liveNotional / liveSize
            : entryPx;
        const posExposure = Number.isFinite(liveNotional)
          ? liveNotional * share
          : ownedSize * markPx;
        const rawUpnl = Number(live.unrealizedPnl);
        const posUpnl = Number.isFinite(rawUpnl) ? rawUpnl * share : 0;
        const rawRoe = Number(live.returnOnEquity);
        const roePct = Number.isFinite(rawRoe) ? Number((rawRoe * 100).toFixed(2)) : 0;
        const rawFunding = Number(live.funding?.sinceOpen ?? 0);
        // Hyperliquid cumFunding.sinceOpen is positive when paid, negative when received.
        const fundingUsd = Number.isFinite(rawFunding) ? roundedAuditValue(-rawFunding * share) : 0;
        const leverage = live.leverage?.value ?? follow.maxLeverage;

        const slCheck = evaluateStopLossBreach({
          entryPx,
          markPx,
          side: owned.side,
          stopLossPct: slLimit ?? 0.05,
        });
        maxDrawdownPct = Math.max(maxDrawdownPct, Number((slCheck.lossPct * 100).toFixed(2)));

        openPositions.push({
          coin,
          side: owned.side,
          size: Number(ownedSize.toFixed(6)),
          entryPx: Number(entryPx.toFixed(4)),
          markPx: Number(markPx.toFixed(4)),
          exposureUsd: roundedAuditValue(posExposure),
          unrealizedPnlUsd: roundedAuditValue(posUpnl),
          roePct,
          fundingUsd,
          leverage,
        });
      }

      const exposureUsd = roundedAuditValue(openPositions.reduce((s, p) => s + p.exposureUsd, 0));
      const unrealizedPnlUsd = roundedAuditValue(
        openPositions.reduce((s, p) => s + p.unrealizedPnlUsd, 0),
      );
      const realizedPnlUsd = roundedAuditValue(
        executed.reduce((s, t) => s + (t.realizedPnlUsd != null ? Number(t.realizedPnlUsd) : 0), 0),
      );
      const totalFeesUsd = roundedAuditValue(
        executed.reduce((s, t) => s + (t.feeUsd != null ? Number(t.feeUsd) : 0), 0),
      );
      // openPositions[].fundingUsd is already sign-flipped from HL cumFunding.sinceOpen:
      // negative = funding paid (reduces net PnL), positive = funding received (increases net PnL).
      const fundingUsd = roundedAuditValue(openPositions.reduce((s, p) => s + p.fundingUsd, 0));
      const netPnlUsd = roundedAuditValue(
        realizedPnlUsd + unrealizedPnlUsd - totalFeesUsd + fundingUsd,
      );

      const filledNotionalAll = executed.reduce(
        (s, t) => s + (t.filledNotionalUsd != null ? Number(t.filledNotionalUsd) : 0),
        0,
      );
      const slippageAll = executed.reduce(
        (s, t) => s + (t.slippageUsd != null ? Number(t.slippageUsd) : 0),
        0,
      );

      // Group skips & failures by structured reasonCode
      const skipMap = new Map<string, { count: number; lastAtMs: number }>();
      for (const row of terminal) {
        if (row.orderActionStatus !== 'skipped' && row.orderActionStatus !== 'failed') continue;
        const code =
          row.reasonCode ??
          (row.orderActionStatus === 'failed' ? 'EXECUTION_FAILED' : 'COPY_SKIPPED');
        const prev = skipMap.get(code);
        const ts = row.triggeredAt ? new Date(row.triggeredAt).getTime() : 0;
        skipMap.set(code, {
          count: (prev?.count ?? 0) + 1,
          lastAtMs: prev ? Math.max(prev.lastAtMs, ts) : ts,
        });
      }
      const skipBreakdown = [...skipMap.entries()]
        .map(([code, info]) => ({
          code,
          count: info.count,
          lastAt: new Date(info.lastAtMs).toISOString(),
        }))
        .sort((a, b) => b.count - a.count);

      const slLimitPct = slLimit != null ? Number((slLimit * 100).toFixed(2)) : null;
      const warnings: string[] = [];
      if (slLimitPct != null && maxDrawdownPct >= slLimitPct) warnings.push('SL_BREACHED');
      else if (slLimitPct != null && maxDrawdownPct >= slLimitPct * 0.7)
        warnings.push('SL_APPROACHING');
      if (managed.unknownReasons.length > 0) warnings.push('OWNERSHIP_UNVERIFIABLE');
      if (failedCount > 0) warnings.push('EXECUTION_FAILURES');
      if (skipBreakdown.some((s) => s.code.includes('MARGIN') || s.code === 'SIZING_SKIPPED')) {
        warnings.push('MARGIN_OR_SIZING_SKIPS');
      }
      const health: 'healthy' | 'warning' | 'at_risk' | 'degraded' =
        follow.state === 'paused' || managed.unknownReasons.length > 0 || failedCount >= 3
          ? 'degraded'
          : warnings.includes('SL_BREACHED') || warnings.includes('SL_APPROACHING')
            ? 'at_risk'
            : warnings.length > 0
              ? 'warning'
              : 'healthy';

      const lastSignalMs =
        terminal.length > 0
          ? Math.max(
              ...terminal
                .map((t) => (t.triggeredAt ? new Date(t.triggeredAt).getTime() : 0))
                .filter((ms) => ms > 0),
              0,
            )
          : 0;
      const lastSignalAt = lastSignalMs > 0 ? new Date(lastSignalMs).toISOString() : null;

      const leadDrawdown30d = normalizeDrawdownFraction(follow.smartMoney?.maxDrawdown30d);
      const leadStaleHours =
        follow.smartMoney?.lastSyncedAt != null
          ? Number(
              (
                (Date.now() - new Date(follow.smartMoney.lastSyncedAt).getTime()) /
                3_600_000
              ).toFixed(1),
            )
          : null;
      const leadHealth = {
        maxDrawdown30d: leadDrawdown30d,
        staleHours: leadStaleHours,
        autoPausedReason: cfg.lastAutoPauseReason,
      };
      const totalLifetimeAttempts = counts.ok + counts.skipped + counts.failed;

      return {
        ...follow,
        takeProfitPct: follow.takeProfitPct != null ? Number(follow.takeProfitPct) : null,
        ...cfg,
        riskConfigAvailable: v21Configs.has(follow.id),
        v21Config: v21Configs.get(follow.id) ?? null,
        counts,
        leadHealth,
        exposureUsd,
        unrealizedPnlUsd,
        realizedPnlUsd,
        totalFeesUsd,
        feesUsd: totalFeesUsd,
        fundingUsd,
        netPnlUsd,
        openPositionsCount: openPositions.length,
        openPositions,
        skipBreakdown,
        riskStatus: {
          health,
          drawdownPct: maxDrawdownPct,
          slLimitPct,
          openPositions: openPositions.length,
          maxOpenPositions: cfg.maxOpenPositions,
          warnings,
        },
        lastTickAt,
        lastSignalAt,
        wsConnected: wsMirrorStatus.connected,
        syncMode,
        slippageBps:
          filledNotionalAll > 0
            ? roundedAuditValue((slippageAll / filledNotionalAll) * 10_000)
            : null,
        executionSuccessRate:
          totalLifetimeAttempts > 0 ? roundedAuditValue(counts.ok / totalLifetimeAttempts) : null,
        nextCheckAt,
        executionPollSeconds: env.COPY_ENGINE_INTERVAL_SECONDS,
        closeProgress: closeProgress(follow),
        audit: {
          feesUsd: totalFeesUsd,
          fundingUsd,
          slippageUsd: roundedAuditValue(slippageAll),
          netPnlUsd,
          nextCheckAt,
        },
      };
    });
    const portfolioSummary = {
      activeFollowsCount: followsWithAudit.filter((f) => f.state === 'active').length,
      pausedFollowsCount: followsWithAudit.filter((f) => f.state === 'paused').length,
      totalExposureUsd: roundedAuditValue(followsWithAudit.reduce((s, f) => s + f.exposureUsd, 0)),
      realizedPnlUsd: roundedAuditValue(followsWithAudit.reduce((s, f) => s + f.realizedPnlUsd, 0)),
      unrealizedPnlUsd: roundedAuditValue(
        followsWithAudit.reduce((s, f) => s + f.unrealizedPnlUsd, 0),
      ),
      totalFeesUsd: roundedAuditValue(followsWithAudit.reduce((s, f) => s + f.totalFeesUsd, 0)),
      fundingUsd: roundedAuditValue(followsWithAudit.reduce((s, f) => s + f.fundingUsd, 0)),
      netPnlUsd: roundedAuditValue(followsWithAudit.reduce((s, f) => s + f.netPnlUsd, 0)),
      counts: {
        ok: followsWithAudit.reduce((s, f) => s + f.counts.ok, 0),
        skipped: followsWithAudit.reduce((s, f) => s + f.counts.skipped, 0),
        failed: followsWithAudit.reduce((s, f) => s + f.counts.failed, 0),
      },
    };
    return {
      follows: followsWithAudit,
      portfolioSummary,
      onboardingComplete: Boolean(user.agentApprovedAt && user.agentKmsKeyId),
      executionMode: effectiveCopyEngineMode(env.COPY_ENGINE_MODE),
      wsMirror: wsMirrorStatus,
      lastTickAt,
    };
  });

  app.post('/api/follows/:id/pause', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = idParamSchema.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: 'BadRequest' });
    const user = await ownedUser(req.user.sub);
    const follow = await prisma.follow.findUnique({
      where: { id: parsed.data.id },
      select: {
        id: true,
        authorizationRevision: true,
        userId: true,
        state: true,
        enabled: true,
        liveAuthorizedAt: true,
      },
    });
    if (!user || !follow || follow.userId !== user.id)
      return reply.code(404).send({ error: 'NotFound' });
    if (
      !follow.enabled ||
      !follow.liveAuthorizedAt ||
      follow.state === 'close_requested' ||
      follow.state === 'stopped'
    ) {
      return reply.code(409).send({ error: 'FollowNotPausable' });
    }
    const updated = await prisma.follow.update({
      where: { id: parsed.data.id, authorizationRevision: follow.authorizationRevision },
      data: { state: 'paused', pausedAt: new Date(), authorizationRevision: { increment: 1 } },
    });
    const previous = (await readExecutionConfigs([follow])).get(follow.id);
    if (previous) await persistRiskConfig(updated, previous);
    return { follow: updated };
  });

  app.post('/api/follows/:id/resume', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = idParamSchema.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: 'BadRequest' });
    const user = await ownedUser(req.user.sub);
    const follow = await prisma.follow.findUnique({
      where: { id: parsed.data.id },
      include: { smartMoney: { select: { id: true } } },
    });
    if (!user || !follow || follow.userId !== user.id)
      return reply.code(404).send({ error: 'NotFound' });
    if (follow.state !== 'paused') return reply.code(409).send({ error: 'FollowNotPaused' });
    if (effectiveCopyEngineMode(env.COPY_ENGINE_MODE) !== 'live') {
      return reply.code(503).send({ error: 'LiveCopyUnavailable' });
    }
    if (follow.liveAuthorizationVersion === LIVE_COPY_AUTHORIZATION_VERSION_V2) {
      if (!follow.scopeKey) return reply.code(409).send({ error: 'FollowScopeInvalid' });
      const eligible = await ensureEligibleV2Lead({
        leadId: follow.smartMoney.id,
        scopeKey: follow.scopeKey,
      });
      if (!eligible.ok)
        return reply.code(409).send({ error: eligible.reason, specialty: eligible.specialty });
    }
    const readiness = await getLiveReadiness(req.user.sub);
    const blockers = readinessBlockers(readiness);
    if (!readiness.canConfirm || blockers.length > 0)
      return reply.code(409).send({ error: 'LiveCopyNotReady', blockers });
    const prior = (await readExecutionConfigs([follow])).get(follow.id);
    if (!prior) return reply.code(409).send({ error: 'FollowRiskReauthorizationRequired' });
    const v21Config = validatedRiskConfig({ lastAutoPauseReason: null }, prior);
    if (!v21Config) return reply.code(400).send({ error: 'InvalidRiskConfig' });
    const updated = await prisma.follow.update({
      where: { id: follow.id, authorizationRevision: follow.authorizationRevision },
      data: {
        enabled: true,
        state: 'active',
        pausedAt: null,
        stoppedAt: null,
        liveAuthorizedAt: new Date(),
        authorizationRevision: { increment: 1 },
      },
    });
    await persistRiskConfig(updated, v21Config);
    return { follow: { ...updated, ...v21Config, v21Config } };
  });

  /** Replace risk parameters with a new explicit authorization revision. */
  app.put('/api/follows/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const params = idParamSchema.safeParse(req.params);
    const parsed = liveCopyAuthorizationSchema.safeParse(req.body);
    if (!params.success || !parsed.success)
      return reply.code(400).send({
        error: 'BadRequest',
        details: parsed.success ? undefined : parsed.error.flatten(),
      });
    const slGuard = checkStopLossLiquidationBuffer(
      parsed.data.stopLossPct,
      parsed.data.maxLeverage,
    );
    if (!slGuard.ok) {
      return reply.code(400).send({
        error: slGuard.code,
        message: slGuard.message,
        maxSafeStopLossPct: slGuard.maxSafeStopLossPct,
        stopLossPct: slGuard.stopLossPct,
        maxLeverage: slGuard.maxLeverage,
      });
    }
    const user = await ownedUser(req.user.sub);
    const follow = await prisma.follow.findUnique({
      where: { id: params.data.id },
      include: { smartMoney: { select: { id: true, address: true } } },
    });
    if (!user || !follow || follow.userId !== user.id)
      return reply.code(404).send({ error: 'NotFound' });
    if (follow.state === 'close_requested')
      return reply.code(409).send({ error: 'FollowClosePending' });
    if (effectiveCopyEngineMode(env.COPY_ENGINE_MODE) !== 'live') {
      return reply.code(503).send({ error: 'LiveCopyUnavailable' });
    }
    if (follow.smartMoney.address !== parsed.data.leadAddress.toLowerCase())
      return reply.code(409).send({ error: 'LeadImmutable' });
    const scope = normalizedScope(parsed.data);
    if (!scope.ok)
      return reply
        .code(409)
        .send({ error: 'FollowScopeChanged', currentSymbols: scope.currentSymbols });
    if (parsed.data.authorizationVersion === LIVE_COPY_AUTHORIZATION_VERSION_V2) {
      const eligible = await ensureEligibleV2Lead({
        leadId: follow.smartMoney.id,
        scopeKey: parsed.data.scope.key,
      });
      if (!eligible.ok)
        return reply.code(409).send({ error: eligible.reason, specialty: eligible.specialty });
    }
    const leverage = await validateScopeLeverage(scope.symbols, parsed.data.maxLeverage);
    if (!leverage.ok)
      return reply.code(409).send({
        error: 'FOLLOW_LEVERAGE_UNAVAILABLE',
        effectiveMaxLeverage: leverage.effectiveMaxLeverage,
      });
    const readiness = await getLiveReadiness(req.user.sub);
    const blockers = readinessBlockers(readiness);
    if (!readiness.canConfirm || blockers.length > 0)
      return reply.code(409).send({ error: 'LiveCopyNotReady', blockers });
    const prior = (await readExecutionConfigs([follow])).get(follow.id);
    if (!prior && !parsed.data.sizingMode)
      return reply.code(409).send({ error: 'FollowRiskReauthorizationRequired' });
    const v21Config = validatedRiskConfig(
      extractV21ConfigPatch(parsed.data, { clearAutoPauseReason: true }),
      prior,
    );
    if (!v21Config) return reply.code(400).send({ error: 'InvalidRiskConfig' });
    const updated = await prisma.follow.update({
      where: { id: follow.id, authorizationRevision: follow.authorizationRevision },
      data: {
        notionalRatio: parsed.data.notionalRatio,
        maxLeverage: parsed.data.maxLeverage,
        stopLossPct: parsed.data.stopLossPct,
        ...(parsed.data.takeProfitPct !== undefined
          ? { takeProfitPct: parsed.data.takeProfitPct }
          : {}),
        liveAuthorizedAt: new Date(),
        liveAuthorizationVersion: parsed.data.authorizationVersion,
        scopeType: parsed.data.authorizationVersion === 2 ? parsed.data.scope.type : null,
        scopeKey: parsed.data.authorizationVersion === 2 ? parsed.data.scope.key : null,
        scopeSymbols:
          parsed.data.authorizationVersion === 2 ? (scope.symbols ?? []) : Prisma.DbNull,
        scopeCatalogVersion:
          parsed.data.authorizationVersion === 2 ? parsed.data.scope.catalogVersion : null,
        enabled: true,
        state: 'active',
        pausedAt: null,
        stoppedAt: null,
        authorizationRevision: { increment: 1 },
      },
    });
    await persistRiskConfig(updated, v21Config);
    return { follow: { ...updated, ...v21Config, v21Config } };
  });

  /** Partial update for v2.1 risk / fixed-order sizing & guardrail config on an existing follow. */
  app.patch('/api/follows/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const params = idParamSchema.safeParse(req.params);
    const body = z
      .object({
        notionalRatio: z.number().min(0.01).max(1).optional(),
        maxLeverage: z.number().int().min(1).max(50).optional(),
        stopLossPct: z.number().min(0.005).max(0.5).optional(),
        takeProfitPct: z.number().finite().min(0.01).max(5.0).nullable().optional(),
        sizingMode: z.enum(['fixed_notional', 'proportional']).optional(),
        fixedOrderUsd: z.number().finite().min(10).max(50_000).nullable().optional(),
        maxOpenPositions: z.number().int().min(1).max(20).nullable().optional(),
        syncFreshPositions: z.boolean().optional(),
        assetScope: z.enum(['hip3_rwa', 'all']).optional(),
        maxEntryDriftPct: z.number().finite().min(0.002).max(0.1).optional(),
        slCooldownMinutes: z.number().int().min(0).max(1440).optional(),
        maxDailyLossUsd: z.number().finite().min(5).max(1_000_000).nullable().optional(),
        autoPauseOnLeadDrift: z.boolean().optional(),
        state: z.enum(['active', 'paused']).optional(),
      })
      .safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      return reply.code(400).send({
        error: 'BadRequest',
        details: body.success ? undefined : body.error.flatten(),
      });
    }
    const user = await ownedUser(req.user.sub);
    const follow = await prisma.follow.findUnique({
      where: { id: params.data.id },
      select: {
        id: true,
        userId: true,
        state: true,
        enabled: true,
        liveAuthorizedAt: true,
        maxLeverage: true,
        stopLossPct: true,
        scopeSymbols: true,
        authorizationRevision: true,
      },
    });
    if (!user || !follow || follow.userId !== user.id) {
      return reply.code(404).send({ error: 'NotFound' });
    }
    if (follow.state === 'close_requested') {
      return reply.code(409).send({ error: 'FollowClosePending' });
    }
    if (body.data.state === 'active' && follow.state === 'stopped') {
      return reply.code(409).send({ error: 'FollowNotResumable' });
    }
    const effectiveMaxLeverage = body.data.maxLeverage ?? follow.maxLeverage;
    const effectiveStopLossPct =
      body.data.stopLossPct !== undefined
        ? body.data.stopLossPct
        : follow.stopLossPct != null
          ? Number(follow.stopLossPct)
          : null;
    const slGuard = checkStopLossLiquidationBuffer(effectiveStopLossPct, effectiveMaxLeverage);
    if (!slGuard.ok) {
      return reply.code(400).send({
        error: slGuard.code,
        message: slGuard.message,
        maxSafeStopLossPct: slGuard.maxSafeStopLossPct,
        stopLossPct: slGuard.stopLossPct,
        maxLeverage: slGuard.maxLeverage,
      });
    }
    if (body.data.maxLeverage !== undefined) {
      const frozenSymbols = Array.isArray(follow.scopeSymbols)
        ? follow.scopeSymbols.filter((symbol): symbol is string => typeof symbol === 'string')
        : null;
      const leverage = await validateScopeLeverage(frozenSymbols, body.data.maxLeverage);
      if (!leverage.ok) {
        return reply.code(409).send({
          error: 'FOLLOW_LEVERAGE_UNAVAILABLE',
          effectiveMaxLeverage: leverage.effectiveMaxLeverage,
        });
      }
    }
    const prior = (await readExecutionConfigs([follow])).get(follow.id);
    if (!prior) return reply.code(409).send({ error: 'FollowRiskReauthorizationRequired' });
    const v21Config = validatedRiskConfig(
      extractV21ConfigPatch(body.data, {
        clearAutoPauseReason: body.data.state === 'active',
      }),
      prior,
    );
    if (!v21Config) return reply.code(400).send({ error: 'InvalidRiskConfig' });
    const updated = await prisma.follow.update({
      where: { id: follow.id, authorizationRevision: follow.authorizationRevision },
      data: {
        ...(body.data.notionalRatio !== undefined
          ? { notionalRatio: body.data.notionalRatio }
          : {}),
        ...(body.data.maxLeverage !== undefined ? { maxLeverage: body.data.maxLeverage } : {}),
        ...(body.data.stopLossPct !== undefined ? { stopLossPct: body.data.stopLossPct } : {}),
        ...(body.data.takeProfitPct !== undefined
          ? { takeProfitPct: body.data.takeProfitPct }
          : {}),
        ...(body.data.state === 'active'
          ? { state: 'active', pausedAt: null, enabled: true }
          : body.data.state === 'paused'
            ? { state: 'paused', pausedAt: new Date() }
            : {}),
        authorizationRevision: { increment: 1 },
      },
    });
    await persistRiskConfig(updated, v21Config);
    return { follow: { ...updated, ...v21Config, v21Config } };
  });

  /** Frontend-compatible risk-only authorization revision. The lead and frozen
   * scope are reused from the persisted authorization; the client cannot widen
   * scope by sending a new address or symbols here. */
  app.post('/api/follows/:id/authorization', { preHandler: [requireAuth] }, async (req, reply) => {
    const params = idParamSchema.safeParse(req.params);
    const body = z
      .object({
        notionalRatio: z.number().min(0.01).max(1),
        maxLeverage: z.number().int().min(1),
        stopLossPct: z.number().min(0.005).max(0.5),
        takeProfitPct: z.number().finite().min(0.01).max(5.0).nullable().optional(),
        sizingMode: z.enum(['fixed_notional', 'proportional']).optional(),
        fixedOrderUsd: z.number().finite().min(10).max(50_000).nullable().optional(),
        maxOpenPositions: z.number().int().min(1).max(20).nullable().optional(),
        syncFreshPositions: z.boolean().optional(),
        assetScope: z.enum(['hip3_rwa', 'all']).optional(),
        maxEntryDriftPct: z.number().finite().min(0.002).max(0.1).optional(),
        slCooldownMinutes: z.number().int().min(0).max(1440).optional(),
        maxDailyLossUsd: z.number().finite().min(5).max(1_000_000).nullable().optional(),
        autoPauseOnLeadDrift: z.boolean().optional(),
        confirmLiveExecution: z.literal(true),
      })
      .safeParse(req.body);
    if (!params.success || !body.success)
      return reply
        .code(400)
        .send({ error: 'BadRequest', details: body.success ? undefined : body.error.flatten() });
    const slGuard = checkStopLossLiquidationBuffer(body.data.stopLossPct, body.data.maxLeverage);
    if (!slGuard.ok) {
      return reply.code(400).send({
        error: slGuard.code,
        message: slGuard.message,
        maxSafeStopLossPct: slGuard.maxSafeStopLossPct,
        stopLossPct: slGuard.stopLossPct,
        maxLeverage: slGuard.maxLeverage,
      });
    }
    const user = await ownedUser(req.user.sub);
    const follow = await prisma.follow.findUnique({
      where: { id: params.data.id },
      include: { smartMoney: { select: { id: true } } },
    });
    if (!user || !follow || follow.userId !== user.id)
      return reply.code(404).send({ error: 'NotFound' });
    if (follow.state === 'close_requested')
      return reply.code(409).send({ error: 'FollowClosePending' });
    if (effectiveCopyEngineMode(env.COPY_ENGINE_MODE) !== 'live') {
      return reply.code(503).send({ error: 'LiveCopyUnavailable' });
    }
    const frozenSymbols = Array.isArray(follow.scopeSymbols)
      ? follow.scopeSymbols.filter((symbol): symbol is string => typeof symbol === 'string')
      : null;
    if (follow.liveAuthorizationVersion === LIVE_COPY_AUTHORIZATION_VERSION_V2) {
      if (!follow.scopeKey || !frozenSymbols?.length)
        return reply.code(409).send({ error: 'FollowScopeInvalid' });
      const eligible = await ensureEligibleV2Lead({
        leadId: follow.smartMoney.id,
        scopeKey: follow.scopeKey,
      });
      if (!eligible.ok)
        return reply.code(409).send({ error: eligible.reason, specialty: eligible.specialty });
    }
    const leverage = await validateScopeLeverage(frozenSymbols, body.data.maxLeverage);
    if (!leverage.ok)
      return reply.code(409).send({
        error: 'FOLLOW_LEVERAGE_UNAVAILABLE',
        effectiveMaxLeverage: leverage.effectiveMaxLeverage,
      });
    const readiness = await getLiveReadiness(req.user.sub);
    const blockers = readinessBlockers(readiness);
    if (!readiness.canConfirm || blockers.length > 0)
      return reply.code(409).send({ error: 'LiveCopyNotReady', blockers });
    const prior = (await readExecutionConfigs([follow])).get(follow.id);
    if (!prior && !body.data.sizingMode)
      return reply.code(409).send({ error: 'FollowRiskReauthorizationRequired' });
    const v21Config = validatedRiskConfig(
      extractV21ConfigPatch(body.data, {
        resetFreshSyncedAtOnEnable: true,
        clearAutoPauseReason: true,
      }),
      prior,
    );
    if (!v21Config) return reply.code(400).send({ error: 'InvalidRiskConfig' });
    const updated = await prisma.follow.update({
      where: { id: follow.id, authorizationRevision: follow.authorizationRevision },
      data: {
        notionalRatio: body.data.notionalRatio,
        maxLeverage: body.data.maxLeverage,
        stopLossPct: body.data.stopLossPct,
        ...(body.data.takeProfitPct !== undefined
          ? { takeProfitPct: body.data.takeProfitPct }
          : {}),
        enabled: true,
        state: 'active',
        pausedAt: null,
        stoppedAt: null,
        liveAuthorizedAt: new Date(),
        authorizationRevision: { increment: 1 },
      },
    });
    await persistRiskConfig(updated, v21Config);
    return {
      follow: { ...updated, ...v21Config, v21Config },
      effectiveMaxLeverage: leverage.effectiveMaxLeverage,
    };
  });

  /**
   * POST /api/follows/:id/stop — revoke future automatic execution.
   */
  app.post('/api/follows/:id/stop', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = idParamSchema.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: 'BadRequest' });

    const body = stopBodySchema.safeParse(req.body);
    if (!body.success)
      return reply.code(400).send({ error: 'BadRequest', details: body.error.flatten() });
    const user = await ownedUser(req.user.sub);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });

    const follow = await prisma.follow.findUnique({
      where: { id: parsed.data.id },
      select: {
        id: true,
        userId: true,
        state: true,
        closeRequestId: true,
        closeManagedRequestedAt: true,
        closeManagedCompletedAt: true,
        closeManagedStatus: true,
        closeManagedAttemptCount: true,
        closeManagedLastAttemptAt: true,
        closeManagedBlockerCode: true,
        closeManagedErrorMessage: true,
        closeManagedRemainingPositions: true,
      },
    });
    if (!follow || follow.userId !== user.id) {
      return reply.code(404).send({ error: 'NotFound' });
    }

    if (follow.state === 'close_requested' && follow.closeRequestId) {
      if (!body.data.closeManagedPositions) {
        return reply.code(409).send({
          error: 'FollowClosePending',
          closeRequestId: follow.closeRequestId,
          message:
            'A managed-position close is already pending and cannot be cancelled by a normal stop.',
        });
      }
      return {
        follow,
        closeManagedPositions: true,
        closeStatus: follow.closeManagedStatus || 'requested',
        closeRequestId: follow.closeRequestId,
        closeProgress: closeProgress(follow),
        message: persistedCloseMessage(follow.closeManagedStatus),
      };
    }
    const requestId = body.data.closeManagedPositions ? crypto.randomUUID() : null;
    // Conditional mutation is essential: a concurrent close=true request must
    // never be overwritten by a later ordinary stop after this initial read.
    const changed = await prisma.follow.updateMany({
      where: {
        id: parsed.data.id,
        userId: user.id,
        state: { not: 'close_requested' },
        // A close request needs the existing live authorization to perform a
        // reduce-only exit. Do not manufacture an unexecutable request after
        // a user already chose ordinary stop.
        ...(body.data.closeManagedPositions ? { liveAuthorizedAt: { not: null } } : {}),
      },
      data: body.data.closeManagedPositions
        ? {
            enabled: false,
            state: 'close_requested',
            stoppedAt: new Date(),
            closeRequestId: requestId,
            closeManagedRequestedAt: new Date(),
            closeManagedCompletedAt: null,
            closeManagedStatus: 'requested',
            closeManagedAttemptCount: 0,
            closeManagedLastAttemptAt: null,
            closeManagedLeaseToken: null,
            closeManagedLeaseExpiresAt: null,
            closeManagedBlockedAt: null,
            closeManagedBlockerCode: null,
            closeManagedErrorMessage: null,
            closeManagedRemainingPositions: Prisma.DbNull,
          }
        : { enabled: false, state: 'stopped', stoppedAt: new Date(), liveAuthorizedAt: null },
    });
    if (changed.count !== 1) {
      const current = await prisma.follow.findUnique({ where: { id: parsed.data.id } });
      if (
        current?.userId === user.id &&
        current.state === 'close_requested' &&
        current.closeRequestId
      ) {
        if (!body.data.closeManagedPositions)
          return reply
            .code(409)
            .send({ error: 'FollowClosePending', closeRequestId: current.closeRequestId });
        return {
          follow: current,
          closeManagedPositions: true,
          closeStatus: current.closeManagedStatus || 'requested',
          closeRequestId: current.closeRequestId,
          closeProgress: closeProgress(current),
          message: persistedCloseMessage(current.closeManagedStatus),
        };
      }
      return reply.code(409).send({
        error: body.data.closeManagedPositions ? 'FollowNotClosable' : 'FollowStateChanged',
      });
    }
    const updated = await prisma.follow.findUnique({ where: { id: parsed.data.id } });
    return {
      follow: updated,
      closeManagedPositions: body.data.closeManagedPositions,
      closeStatus: body.data.closeManagedPositions ? 'requested' : 'not_requested',
      closeRequestId: requestId,
      closeProgress: body.data.closeManagedPositions && updated ? closeProgress(updated) : null,
      message: body.data.closeManagedPositions
        ? '已停止未来跟单；仅跟单引擎可证明持有的仓位将由后台异步平仓。未完成前不会声称已平仓。'
        : '已停止未来跟单；现有仓位保持不变。',
    };
  });

  /**
   * POST /api/follows/:id/close-retry — re-queue a blocked/failed managed close
   * request, or finalize it when zero engine-managed positions remain.
   */
  app.post('/api/follows/:id/close-retry', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = idParamSchema.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: 'BadRequest' });
    const user = await ownedUser(req.user.sub);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });

    const follow = await prisma.follow.findUnique({
      where: { id: parsed.data.id },
      select: {
        id: true,
        userId: true,
        state: true,
        closeRequestId: true,
        closeManagedRequestedAt: true,
        closeManagedCompletedAt: true,
        closeManagedStatus: true,
        closeManagedAttemptCount: true,
        closeManagedLastAttemptAt: true,
        closeManagedBlockerCode: true,
        closeManagedErrorMessage: true,
        closeManagedRemainingPositions: true,
      },
    });
    if (!follow || follow.userId !== user.id) {
      return reply.code(404).send({ error: 'NotFound' });
    }

    if (follow.state !== 'close_requested') {
      return {
        follow,
        closeStatus: follow.closeManagedStatus ?? 'completed',
        closeProgress: closeProgress(follow),
        message: '该跟单已停止，无需重试平仓。',
      };
    }

    const remaining = Array.isArray(follow.closeManagedRemainingPositions)
      ? follow.closeManagedRemainingPositions
      : [];
    const noManagedRemaining =
      follow.closeManagedStatus === 'blocked' &&
      follow.closeManagedBlockerCode === 'MANAGED_CLOSE_REQUIRES_REVIEW' &&
      remaining.length === 0;

    const updated = await prisma.follow.update({
      where: { id: follow.id },
      data: noManagedRemaining
        ? {
            enabled: false,
            state: 'stopped',
            closeManagedStatus: 'completed',
            closeManagedCompletedAt: new Date(),
            closeManagedBlockedAt: null,
            closeManagedBlockerCode: null,
            closeManagedErrorMessage: null,
            closeManagedLeaseToken: null,
            closeManagedLeaseExpiresAt: null,
            closeManagedRemainingPositions: [],
            liveAuthorizedAt: null,
          }
        : {
            closeManagedStatus: 'requested',
            closeManagedBlockedAt: null,
            closeManagedBlockerCode: null,
            closeManagedErrorMessage: null,
            closeManagedLeaseToken: null,
            closeManagedLeaseExpiresAt: null,
          },
    });

    return {
      follow: updated,
      closeStatus: updated.closeManagedStatus ?? 'requested',
      closeRequestId: updated.closeRequestId,
      closeProgress: closeProgress(updated),
      message: noManagedRemaining
        ? '本跟单托管仓位已全部清零，跟单已确认关闭（账户内其他手动/他路同向仓位未受影响）。'
        : '已重新加入后台平仓队列，copy-engine 将在下一轮自动重试。',
    };
  });
}
