import { z } from 'zod';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';

export type FollowSizingMode = 'fixed_notional' | 'proportional';
export type FollowAssetScope = 'hip3_rwa' | 'all';

export interface FollowV21Config {
  sizingMode: FollowSizingMode;
  fixedOrderUsd: number | null;
  maxOpenPositions: number;
  syncFreshPositions: boolean;
  freshSyncedAt: string | null;
  assetScope: FollowAssetScope;
  /** Max allowed adverse mark-price drift from lead entry price on open/increase/flip (0.002..0.10). */
  maxEntryDriftPct: number;
  /** Cooldown minutes per (follow, coin) after SL / losing external flat close (0..1440). */
  slCooldownMinutes: number;
  /** Rolling 24h realized net loss limit in USD before auto-pausing new opens (min 5 when set). */
  maxDailyLossUsd: number | null;
  /** Auto-pause new opens when lead style drifts (DD > 30%, stale > 24h, or leverage spike). */
  autoPauseOnLeadDrift: boolean;
  /** Reason code recorded when the engine auto-paused this follow (cleared on manual resume). */
  lastAutoPauseReason: string | null;
}

export const DEFAULT_FOLLOW_V21_CONFIG: FollowV21Config = {
  sizingMode: 'proportional',
  fixedOrderUsd: null,
  maxOpenPositions: 5,
  syncFreshPositions: false,
  freshSyncedAt: null,
  assetScope: 'all',
  maxEntryDriftPct: 0.015,
  slCooldownMinutes: 60,
  maxDailyLossUsd: null,
  autoPauseOnLeadDrift: true,
  lastAutoPauseReason: null,
};

export function normalizeFollowV21Config(
  partial: Partial<FollowV21Config> | null | undefined,
  prev?: FollowV21Config,
): FollowV21Config {
  const base = prev ?? DEFAULT_FOLLOW_V21_CONFIG;
  const sizingMode: FollowSizingMode =
    partial?.sizingMode === 'fixed_notional' || partial?.sizingMode === 'proportional'
      ? partial.sizingMode
      : base.sizingMode;
  const fixedOrderUsd =
    partial?.fixedOrderUsd !== undefined
      ? partial.fixedOrderUsd != null && Number.isFinite(partial.fixedOrderUsd)
        ? Math.max(10, Math.min(50_000, partial.fixedOrderUsd))
        : null
      : base.fixedOrderUsd;
  const maxOpenPositions =
    partial?.maxOpenPositions != null && Number.isFinite(partial.maxOpenPositions)
      ? Math.max(1, Math.min(20, Math.round(partial.maxOpenPositions)))
      : base.maxOpenPositions;
  const syncFreshPositions =
    partial?.syncFreshPositions !== undefined
      ? Boolean(partial.syncFreshPositions)
      : base.syncFreshPositions;
  const freshSyncedAt =
    partial?.freshSyncedAt !== undefined ? partial.freshSyncedAt : base.freshSyncedAt;
  const assetScope: FollowAssetScope =
    partial?.assetScope === 'hip3_rwa' || partial?.assetScope === 'all'
      ? partial.assetScope
      : base.assetScope;
  const maxEntryDriftPct =
    partial?.maxEntryDriftPct != null && Number.isFinite(partial.maxEntryDriftPct)
      ? Math.max(0.002, Math.min(0.1, partial.maxEntryDriftPct))
      : base.maxEntryDriftPct;
  const slCooldownMinutes =
    partial?.slCooldownMinutes != null && Number.isFinite(partial.slCooldownMinutes)
      ? Math.max(0, Math.min(1440, Math.round(partial.slCooldownMinutes)))
      : base.slCooldownMinutes;
  const maxDailyLossUsd =
    partial?.maxDailyLossUsd !== undefined
      ? partial.maxDailyLossUsd != null && Number.isFinite(partial.maxDailyLossUsd)
        ? Math.max(5, Math.min(1_000_000, partial.maxDailyLossUsd))
        : null
      : base.maxDailyLossUsd;
  const autoPauseOnLeadDrift =
    partial?.autoPauseOnLeadDrift !== undefined
      ? Boolean(partial.autoPauseOnLeadDrift)
      : base.autoPauseOnLeadDrift;
  const lastAutoPauseReason =
    partial?.lastAutoPauseReason !== undefined
      ? typeof partial.lastAutoPauseReason === 'string' &&
        partial.lastAutoPauseReason.trim().length > 0
        ? partial.lastAutoPauseReason.trim()
        : null
      : base.lastAutoPauseReason;
  return {
    sizingMode,
    fixedOrderUsd,
    maxOpenPositions,
    syncFreshPositions,
    freshSyncedAt,
    assetScope,
    maxEntryDriftPct,
    slCooldownMinutes,
    maxDailyLossUsd,
    autoPauseOnLeadDrift,
    lastAutoPauseReason,
  };
}

const riskSchema = z
  .object({
    sizingMode: z.enum(['fixed_notional', 'proportional']),
    fixedOrderUsd: z.number().min(10).max(50_000).nullable(),
    maxOpenPositions: z.number().int().min(1).max(20),
    syncFreshPositions: z.boolean(),
    freshSyncedAt: z.string().datetime().nullable(),
    assetScope: z.enum(['hip3_rwa', 'all']),
    maxEntryDriftPct: z.number().min(0.002).max(0.1),
    slCooldownMinutes: z.number().int().min(0).max(1440),
    maxDailyLossUsd: z.number().min(5).max(1_000_000).nullable(),
    autoPauseOnLeadDrift: z.boolean(),
    lastAutoPauseReason: z.string().min(1).nullable(),
  })
  .strict()
  .refine((cfg) => cfg.sizingMode !== 'fixed_notional' || cfg.fixedOrderUsd !== null);

export function validatedRiskConfig(patch: Partial<FollowV21Config>, previous?: FollowV21Config) {
  const parsed = riskSchema.safeParse({ ...(previous ?? DEFAULT_FOLLOW_V21_CONFIG), ...patch });
  return parsed.success ? parsed.data : null;
}

interface Revision {
  id: string;
  authorizationRevision: number;
}

const cfgKey = (row: Revision) => `follow:risk:${row.id}:${row.authorizationRevision}`;

/** Never replace missing, invalid or stale risk settings with execution defaults. */
export async function readExecutionConfigs(follows: readonly Revision[]) {
  const result = new Map<string, FollowV21Config>();
  if (!follows.length) return result;
  try {
    const raw = await redis.mget(...follows.map(cfgKey));
    for (const [i, row] of follows.entries()) {
      try {
        const value = raw[i] ? JSON.parse(raw[i] as string) : null;
        if (value?.id !== row.id || value.authorizationRevision !== row.authorizationRevision)
          continue;
        const parsed = riskSchema.safeParse(value.config);
        if (parsed.success) result.set(row.id, parsed.data);
      } catch {
        // Bad JSON invalidates only this follow.
      }
    }
  } catch {
    logger.warn('follow-config: risk store unavailable, new exposure blocked');
  }
  return result;
}

export async function persistRiskConfig(row: Revision, config: FollowV21Config) {
  const value = {
    id: row.id,
    authorizationRevision: row.authorizationRevision,
    config: riskSchema.parse(config),
  };
  const stored = await redis.set(cfgKey(row), JSON.stringify(value));
  if (stored !== 'OK') throw new Error('FOLLOW_RISK_CONFIG_WRITE_FAILED');
}

/** Engine-only metadata. A delayed write cannot touch another revision's risk. */
export async function writeFollowV21Config(
  id: string,
  patch: Partial<Pick<FollowV21Config, 'freshSyncedAt' | 'lastAutoPauseReason'>>,
  authorizationRevision: number,
): Promise<void> {
  const previous = {
    id,
    authorizationRevision: patch.lastAutoPauseReason
      ? authorizationRevision - 1
      : authorizationRevision,
  };
  const config = (await readExecutionConfigs([previous])).get(id);
  if (!config) throw new Error('FOLLOW_RISK_CONFIG_UNAVAILABLE');
  await persistRiskConfig({ id, authorizationRevision }, { ...config, ...patch });
}

export async function markFollowFreshSynced(
  id: string,
  authorizationRevision: number,
): Promise<void> {
  await writeFollowV21Config(
    id,
    { freshSyncedAt: new Date().toISOString() },
    authorizationRevision,
  );
}
