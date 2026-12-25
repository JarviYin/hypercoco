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

const KEY_PREFIX = 'follow:v21:cfg:';
const cfgKey = (followId: string): string => `${KEY_PREFIX}${followId}`;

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

export async function readFollowV21Config(followId: string): Promise<FollowV21Config> {
  try {
    const raw = await redis.get(cfgKey(followId));
    if (!raw) return { ...DEFAULT_FOLLOW_V21_CONFIG };
    return normalizeFollowV21Config(JSON.parse(raw) as Partial<FollowV21Config>);
  } catch (err) {
    logger.warn({ followId, err: (err as Error).message }, 'follow-config: read failed');
    return { ...DEFAULT_FOLLOW_V21_CONFIG };
  }
}

export async function readFollowV21Configs(
  followIds: readonly string[],
): Promise<Map<string, FollowV21Config>> {
  const out = new Map<string, FollowV21Config>();
  if (followIds.length === 0) return out;
  try {
    const values = await redis.mget(...followIds.map(cfgKey));
    values.forEach((raw, idx) => {
      const id = followIds[idx];
      if (!id) return;
      if (!raw) {
        out.set(id, { ...DEFAULT_FOLLOW_V21_CONFIG });
        return;
      }
      try {
        out.set(id, normalizeFollowV21Config(JSON.parse(raw) as Partial<FollowV21Config>));
      } catch {
        out.set(id, { ...DEFAULT_FOLLOW_V21_CONFIG });
      }
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'follow-config: mget failed');
    for (const id of followIds) out.set(id, { ...DEFAULT_FOLLOW_V21_CONFIG });
  }
  return out;
}

export async function writeFollowV21Config(
  followId: string,
  partial: Partial<FollowV21Config>,
): Promise<FollowV21Config> {
  const prev = await readFollowV21Config(followId);
  const next = normalizeFollowV21Config(partial, prev);
  // Persisted with NO TTL so live risk parameters survive restarts and pauses.
  await redis.set(cfgKey(followId), JSON.stringify(next));
  return next;
}

export async function markFollowFreshSynced(followId: string): Promise<void> {
  await writeFollowV21Config(followId, { freshSyncedAt: new Date().toISOString() });
}
