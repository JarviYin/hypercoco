import { HlAccountClient } from '../hyperliquid/account-client.js';
import { env } from '../lib/env.js';
import { withRetry429 } from '../lib/retry.js';

/** Hyperliquid's documented minimum for an address receiving builder fees. */
export const BUILDER_MIN_PERP_ACCOUNT_VALUE_USD = 100;

export type OperatorReadinessReason =
  | 'READY'
  | 'BUILDER_ADDRESS_NOT_CONFIGURED'
  | 'BUILDER_PERP_ACCOUNT_UNDERFUNDED'
  | 'BUILDER_ACCOUNT_MODE_NOT_STANDARD'
  | 'BUILDER_ACCOUNT_UNAVAILABLE';

export interface OperatorAccountSnapshot {
  perpAccountValueUsd: number;
  accountMode: string;
}

export interface OperatorReadiness {
  ready: boolean;
  address: string | null;
  network: 'mainnet' | 'testnet';
  perpAccountValueUsd: number | null;
  minimumPerpAccountValueUsd: number;
  accountMode: string | null;
  checkedAt: string;
  reason: OperatorReadinessReason;
}

export function operatorReadinessBlocker(reason: OperatorReadinessReason): string | null {
  if (reason === 'READY') return null;
  if (reason === 'BUILDER_PERP_ACCOUNT_UNDERFUNDED') return 'BUILDER_OPERATOR_UNDERFUNDED';
  if (reason === 'BUILDER_ACCOUNT_MODE_NOT_STANDARD') {
    return 'BUILDER_OPERATOR_MODE_NOT_STANDARD';
  }
  if (reason === 'BUILDER_ADDRESS_NOT_CONFIGURED') return 'BUILDER_OPERATOR_NOT_CONFIGURED';
  return 'BUILDER_OPERATOR_UNAVAILABLE';
}

interface CacheEntry {
  key: string;
  value: OperatorReadiness;
  expiresAt: number;
}

const SUCCESS_TTL_MS = 60_000;
const FAILURE_TTL_MS = 60_000;
let cached: CacheEntry | null = null;
let inFlight: { key: string; promise: Promise<OperatorReadiness> } | null = null;

/**
 * Keep the exchange-specific release rule independently testable. Hyperliquid
 * requires both at least 100 USDC in *perps account value* and Standard mode
 * for a builder address to accrue builder-code fees.
 */
export function evaluateOperatorReadiness(input: {
  address: string | null;
  network: 'mainnet' | 'testnet';
  snapshot: OperatorAccountSnapshot | null;
  checkedAtMs: number;
  unavailable?: boolean;
}): OperatorReadiness {
  const base = {
    address: input.address,
    network: input.network,
    minimumPerpAccountValueUsd: BUILDER_MIN_PERP_ACCOUNT_VALUE_USD,
    checkedAt: new Date(input.checkedAtMs).toISOString(),
  } as const;

  if (!input.address) {
    return {
      ...base,
      ready: false,
      perpAccountValueUsd: null,
      accountMode: null,
      reason: 'BUILDER_ADDRESS_NOT_CONFIGURED',
    };
  }
  if (input.unavailable || !input.snapshot) {
    return {
      ...base,
      ready: false,
      perpAccountValueUsd: null,
      accountMode: null,
      reason: 'BUILDER_ACCOUNT_UNAVAILABLE',
    };
  }
  if (input.snapshot.perpAccountValueUsd < BUILDER_MIN_PERP_ACCOUNT_VALUE_USD) {
    return {
      ...base,
      ready: false,
      perpAccountValueUsd: input.snapshot.perpAccountValueUsd,
      accountMode: input.snapshot.accountMode,
      reason: 'BUILDER_PERP_ACCOUNT_UNDERFUNDED',
    };
  }
  // `disabled` is the current userSetAbstraction value for Standard mode;
  // `default` is the legacy value returned for older Standard accounts.
  const standardMode =
    input.snapshot.accountMode === 'disabled' || input.snapshot.accountMode === 'default';
  if (!standardMode) {
    return {
      ...base,
      ready: false,
      perpAccountValueUsd: input.snapshot.perpAccountValueUsd,
      accountMode: input.snapshot.accountMode,
      reason: 'BUILDER_ACCOUNT_MODE_NOT_STANDARD',
    };
  }
  return {
    ...base,
    ready: true,
    perpAccountValueUsd: input.snapshot.perpAccountValueUsd,
    accountMode: input.snapshot.accountMode,
    reason: 'READY',
  };
}

export interface OperatorReadinessDependencies {
  now?: () => number;
  loadAccount?: (address: string) => Promise<OperatorAccountSnapshot>;
  address?: string | null;
  network?: ExecutionNetwork;
  cache?: boolean;
}

type ExecutionNetwork = 'mainnet' | 'testnet';

/**
 * Cached, fail-closed operator preflight shared by readiness, preview and
 * confirmation. A short negative TTL allows recovery without hammering the
 * public Info API during an outage.
 */
export async function getOperatorReadiness(
  dependencies: OperatorReadinessDependencies = {},
): Promise<OperatorReadiness> {
  const now = dependencies.now?.() ?? Date.now();
  const address =
    dependencies.address === undefined
      ? (env.HYPERCOCO_BUILDER_ADDRESS?.toLowerCase() ?? null)
      : (dependencies.address?.toLowerCase() ?? null);
  const network = dependencies.network ?? (env.HL_MAINNET ? 'mainnet' : 'testnet');
  const cacheKey = `${network}:${address ?? 'unconfigured'}`;
  const useCache = dependencies.cache !== false;
  if (useCache && cached?.key === cacheKey && cached.expiresAt > now) return cached.value;
  if (useCache && inFlight?.key === cacheKey) return inFlight.promise;

  const loadAccount =
    dependencies.loadAccount ??
    (async (builderAddress: string): Promise<OperatorAccountSnapshot> => {
      const user = builderAddress.toLowerCase() as `0x${string}`;
      const client = new HlAccountClient();
      const [state, mode] = await Promise.all([
        withRetry429(() => client.info.clearinghouseState({ user }), {
          label: 'operator-readiness.clearinghouseState',
        }),
        withRetry429(
          async () => {
            const response = await fetch(`${env.HL_HTTP_URL}/info`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ type: 'userAbstraction', user }),
            });
            if (!response.ok) throw new Error(`operator account-mode HTTP ${response.status}`);
            const value = (await response.json()) as unknown;
            if (typeof value !== 'string')
              throw new Error('operator account-mode response invalid');
            return value;
          },
          { label: 'operator-readiness.userAbstraction' },
        ),
      ]);
      return {
        // The documented threshold is specifically perps account value, not
        // cross-margin equity, unified total equity, spot USDC or vault equity.
        perpAccountValueUsd: Number(state.marginSummary.accountValue) || 0,
        accountMode: mode,
      };
    });

  const check = async (): Promise<OperatorReadiness> => {
    if (!address) {
      return evaluateOperatorReadiness({ address, network, snapshot: null, checkedAtMs: now });
    }
    try {
      const snapshot = await loadAccount(address);
      return evaluateOperatorReadiness({ address, network, snapshot, checkedAtMs: now });
    } catch {
      return evaluateOperatorReadiness({
        address,
        network,
        snapshot: null,
        checkedAtMs: now,
        unavailable: true,
      });
    }
  };

  if (!useCache) return check();
  const promise = check();
  inFlight = { key: cacheKey, promise };
  try {
    const value = await promise;
    cached = {
      key: cacheKey,
      value,
      expiresAt: now + (value.ready ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
    };
    return value;
  } finally {
    if (inFlight?.promise === promise) inFlight = null;
  }
}

/** Test/release-check hook; production callers should use the TTL. */
export function clearOperatorReadinessCache(): void {
  cached = null;
  inFlight = null;
}
