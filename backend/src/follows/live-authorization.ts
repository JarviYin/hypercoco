import { z } from 'zod';

export const LIVE_COPY_AUTHORIZATION_VERSION = 1;
export const LIVE_COPY_AUTHORIZATION_VERSION_V2 = 2;
export const SUPPORTED_LIVE_COPY_AUTHORIZATION_VERSIONS = [
  LIVE_COPY_AUTHORIZATION_VERSION,
  LIVE_COPY_AUTHORIZATION_VERSION_V2,
] as const;

export const MAX_SL_LEVERAGE_PRODUCT = 0.7;

/**
 * Hard leverage-safe stop-loss buffer guard:
 * Stop-loss is applied to price move, so estimated margin ROE loss is
 * `stopLossPct * maxLeverage`. Above 70% margin loss, isolated/cross
 * liquidation can fire before the protective stop-loss triggers.
 */
export function checkStopLossLiquidationBuffer(
  stopLossPct: number | null | undefined,
  maxLeverage: number,
):
  | { ok: true }
  | {
      ok: false;
      code: 'SL_EXCEEDS_LIQUIDATION_BUFFER';
      maxSafeStopLossPct: number;
      stopLossPct: number;
      maxLeverage: number;
      message: string;
    } {
  if (
    stopLossPct == null ||
    !Number.isFinite(stopLossPct) ||
    !Number.isFinite(maxLeverage) ||
    maxLeverage <= 0
  ) {
    return { ok: true };
  }
  const product = stopLossPct * maxLeverage;
  if (product > MAX_SL_LEVERAGE_PRODUCT + 1e-9) {
    const maxSafeStopLossPct = Number((MAX_SL_LEVERAGE_PRODUCT / maxLeverage).toFixed(4));
    const maxSafePctDisplay = Number((maxSafeStopLossPct * 100).toFixed(2));
    const currentRoePct = Number((product * 100).toFixed(1));
    return {
      ok: false,
      code: 'SL_EXCEEDS_LIQUIDATION_BUFFER',
      maxSafeStopLossPct,
      stopLossPct,
      maxLeverage,
      message: `Stop-loss ${(stopLossPct * 100).toFixed(2)}% at ${maxLeverage}x leverage risks ${currentRoePct}% margin loss (>70% liquidation buffer). Lower stop-loss to <= ${maxSafePctDisplay}% or reduce maxLeverage.`,
    };
  }
  return { ok: true };
}

const commonGuardrailFields = {
  takeProfitPct: z.number().finite().min(0.01).max(5.0).nullable().optional(),
  maxEntryDriftPct: z.number().finite().min(0.002).max(0.1).optional(),
  slCooldownMinutes: z.number().int().min(0).max(1440).optional(),
  maxDailyLossUsd: z.number().finite().min(5).max(1_000_000).nullable().optional(),
  autoPauseOnLeadDrift: z.boolean().optional(),
};

const commonAuthorization = {
  leadAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'invalid EVM address'),
  notionalRatio: z.number().min(0.01).max(1).default(0.5),
  maxLeverage: z.number().int().min(1).default(5),
  stopLossPct: z.number().min(0.005).max(0.5).default(0.05),
  sizingMode: z.enum(['fixed_notional', 'proportional']).optional(),
  fixedOrderUsd: z.number().finite().min(10).max(50_000).nullable().optional(),
  maxOpenPositions: z.number().int().min(1).max(20).nullable().optional(),
  syncFreshPositions: z.boolean().optional(),
  assetScope: z.enum(['hip3_rwa', 'all']).optional(),
  ...commonGuardrailFields,
  confirmLiveExecution: z.literal(true),
};

const commonPreflight = {
  leadAddress: commonAuthorization.leadAddress,
  notionalRatio: commonAuthorization.notionalRatio,
  maxLeverage: commonAuthorization.maxLeverage,
  stopLossPct: commonAuthorization.stopLossPct,
  sizingMode: commonAuthorization.sizingMode,
  fixedOrderUsd: commonAuthorization.fixedOrderUsd,
  maxOpenPositions: commonAuthorization.maxOpenPositions,
  syncFreshPositions: commonAuthorization.syncFreshPositions,
  assetScope: commonAuthorization.assetScope,
  ...commonGuardrailFields,
};

export const liveCopyAuthorizationV1Schema = z.object({
  ...commonAuthorization,
  authorizationVersion: z.literal(LIVE_COPY_AUTHORIZATION_VERSION),
});

export const liveCopyAuthorizationV2Schema = z.object({
  ...commonAuthorization,
  scope: z.object({
    type: z.literal('theme'),
    key: z.string().min(1).max(64),
    symbols: z.array(z.string().min(1).max(64)).min(1).max(100),
    catalogVersion: z.string().min(1).max(64),
  }),
  authorizationVersion: z.literal(LIVE_COPY_AUTHORIZATION_VERSION_V2),
});

export const liveCopyAuthorizationSchema = z.discriminatedUnion('authorizationVersion', [
  liveCopyAuthorizationV1Schema,
  liveCopyAuthorizationV2Schema,
]);

/** Same deterministic configuration as a live authorization, but intentionally
 * excludes the irreversible confirmation checkbox so the UI can preflight
 * before asking the user to authorize unattended execution. */
export const liveCopyPreflightSchema = z.discriminatedUnion('authorizationVersion', [
  z.object({
    ...commonPreflight,
    authorizationVersion: z.literal(LIVE_COPY_AUTHORIZATION_VERSION),
  }),
  z.object({
    ...commonPreflight,
    scope: liveCopyAuthorizationV2Schema.shape.scope,
    authorizationVersion: z.literal(LIVE_COPY_AUTHORIZATION_VERSION_V2),
  }),
]);

export function isSupportedLiveAuthorizationVersion(value: number | null): boolean {
  return SUPPORTED_LIVE_COPY_AUTHORIZATION_VERSIONS.some((version) => version === value);
}
