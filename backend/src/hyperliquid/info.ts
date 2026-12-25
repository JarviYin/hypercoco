import { HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { env } from '../lib/env.js';
import { hyperliquidTransportOptions } from './transport.js';

/**
 * Shared read-only HL InfoClient. Unlike ExchangeClient (per-request, bound to a
 * user's agent key), info queries are unauthenticated, so a single cached client
 * is fine.
 */
let cached: InfoClient<HttpTransport> | null = null;
function infoClient(): InfoClient<HttpTransport> {
  if (!cached) {
    const transport = new HttpTransport(hyperliquidTransportOptions(10_000));
    cached = new InfoClient({ transport });
  }
  return cached;
}

/**
 * The max builder fee (in TENTHS OF A BASIS POINT) this user has approved on-chain
 * for the HyperCoco builder address. `> 0` means an active approveBuilderFee exists
 * (e.g. 100 = 10 bps = 0.1%). Returns 0 on any error or if the builder env is unset,
 * so callers can treat it as "not approved" safely.
 *
 * Used to reconcile a stale `User.builderApproved` flag against on-chain truth: the
 * DB flag is only written by the onboarding confirm path, so a user who approved
 * out-of-band (or whose confirm never persisted) can read as `false` while actually
 * being approved + paying builder fees on-chain.
 */
export async function maxBuilderFeeForHyperCoco(userAddress: string): Promise<number> {
  const builder = env.HYPERCOCO_BUILDER_ADDRESS;
  if (!builder) return 0;
  try {
    const v = await infoClient().maxBuilderFee({
      user: userAddress.toLowerCase() as `0x${string}`,
      builder: builder.toLowerCase() as `0x${string}`,
    });
    return typeof v === 'number' ? v : Number(v) || 0;
  } catch {
    return 0;
  }
}

export interface OnChainAgentStatus {
  /** False when the info lookup itself failed — on-chain truth is unknown. */
  known: boolean;
  /** The agent is listed in the user's extraAgents AND its validity window has not ended. */
  registered: boolean;
  /** The agent is listed but its validUntil timestamp is in the past. */
  expired: boolean;
  /** Latest validUntil across the agent's registrations (ms epoch), or null when unknown. */
  validUntil: number | null;
}

/**
 * Reconcile a DB `agentApprovedAt` flag against Hyperliquid's on-chain agent
 * registry. HL prunes/deregisters API wallets when they expire (default 90 days
 * unless the approveAgent name carries a `valid_until <ts>` suffix) or when the
 * registering account no longer holds funds — after which agent-signed actions
 * fail with "User or API Wallet <agent> does not exist". Returns `known: false`
 * (rather than throwing) on info-endpoint failures so callers can fall back to
 * DB truth; money-moving paths still fail closed at the exchange itself.
 *
 * A re-approval with a NEW name (e.g. a fresh `valid_until` suffix) adds a
 * second registration for the same agent address rather than replacing the
 * old one, so the agent counts as registered when ANY entry is still valid and
 * `validUntil` is the max across entries.
 */
export async function onChainAgentStatus(
  userAddress: string,
  agentAddress: string,
  nowMs = Date.now(),
): Promise<OnChainAgentStatus> {
  try {
    const agents = await infoClient().extraAgents({
      user: userAddress.toLowerCase() as `0x${string}`,
    });
    const target = agentAddress.toLowerCase();
    const matches = agents.filter((a) => a.address.toLowerCase() === target);
    if (matches.length === 0) {
      return { known: true, registered: false, expired: false, validUntil: null };
    }
    const validUntil = matches.reduce((max, a) => Math.max(max, a.validUntil ?? 0), 0);
    const expired = validUntil > 0 && validUntil <= nowMs;
    return { known: true, registered: validUntil === 0 || !expired, expired, validUntil };
  } catch {
    return { known: false, registered: false, expired: false, validUntil: null };
  }
}

function dexPrefixForCoin(coin: string): string | undefined {
  const idx = coin.indexOf(':');
  return idx > 0 ? coin.slice(0, idx) : undefined;
}

/**
 * Best-effort check whether the user is flat (zero open size) on `coin`,
 * supporting both core perp coins and HIP-3 builder-dex coins (e.g. `xyz:NVDA`).
 * Returns false on any lookup error so callers fail safe and never cancel active stops.
 */
export async function isPositionFlatOnChain(userAddress: string, coin: string): Promise<boolean> {
  try {
    const dex = dexPrefixForCoin(coin);
    const state = await infoClient().clearinghouseState({
      user: userAddress.toLowerCase() as `0x${string}`,
      ...(dex ? { dex } : {}),
    });
    const match = (state.assetPositions ?? []).find((ap) => ap.position.coin === coin);
    if (!match) return true;
    return Math.abs(Number(match.position.szi || 0)) === 0;
  } catch {
    return false;
  }
}

/**
 * List open reduceOnly trigger order IDs (SL/TP) on `coin` for best-effort
 * orphan cleanup after a full position close. Never throws.
 */
export async function fetchCoinReduceOnlyTriggerOids(
  userAddress: string,
  coin: string,
): Promise<number[]> {
  try {
    const dex = dexPrefixForCoin(coin);
    const orders = await infoClient().frontendOpenOrders({
      user: userAddress.toLowerCase() as `0x${string}`,
      ...(dex ? { dex } : {}),
    });
    return (orders ?? [])
      .filter((o) => o.coin === coin && o.isTrigger && o.reduceOnly && typeof o.oid === 'number')
      .map((o) => o.oid);
  } catch {
    return [];
  }
}
