import { env } from '../lib/env.js';

/** One policy snapshot per execution. Hyperliquid's wire unit is 0.1 bps. */
export function feePolicy(referredBy?: string | null) {
  const builder = env.HYPERCOCO_BUILDER_ADDRESS?.toLowerCase();
  const baseTenths = env.HYPERCOCO_BUILDER_FEE_BPS * 10;
  if (!builder || !baseTenths) return null;
  const chargedTenths = referredBy
    ? Math.round(baseTenths * (1 - env.INVITEE_FEE_DISCOUNT))
    : baseTenths;
  return { builder, baseTenths, chargedTenths, referrer: referredBy?.toLowerCase() ?? null };
}

export function walletActionsEnabled(): boolean {
  return env.HL_MAINNET && env.EXECUTOR_MODE === 'live' && !!env.AGENT_KEY_ENC_SECRET;
}

/** Freeze the partner rule before submission. A missing rule never invents a credit. */
export async function feeSnapshot(policy: ReturnType<typeof feePolicy>) {
  if (!policy?.referrer) return policy;
  const { getPartnerRebateRate } = await import('../leads/lead-profiles.js');
  const rebateRate = await getPartnerRebateRate(policy.referrer).catch(() => null);
  return { ...policy, rebateRate };
}
