import type { TradePlan } from '../hyperliquid/planner.js';

/**
 * Integrity checks for a human-confirmed Agent preview. Position sizing,
 * leverage and optional TP/SL are chosen by the user and then validated by
 * Hyperliquid. HyperCoco only invalidates a stale preview here.
 */
export const LIVE_POLICY = Object.freeze({
  marketMoveReviewPct: 1,
});

export interface LivePolicyViolation {
  code: 'ACCOUNT_NOT_FUNDED' | 'MARKET_MOVED_REVIEW_REQUIRED';
  message: string;
}

export interface LivePolicyEvaluation {
  allowed: boolean;
  limits: typeof LIVE_POLICY;
  estimatedLossUsd: number | null;
  violations: LivePolicyViolation[];
}

function finitePositive(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Evaluate the immutable server-side plan immediately before it can enter the
 * human-confirmation gate. A changed market requires a fresh human review;
 * exchange limits and account capacity remain the source of truth.
 */
export function evaluateLivePlan(
  plan: TradePlan,
  accountEquityUsd?: number,
  currentMarkPx?: number,
): LivePolicyEvaluation {
  const violations: LivePolicyViolation[] = [];
  const equity = Math.max(0, accountEquityUsd ?? plan.derived.accountValueBefore);
  const previewEntry = finitePositive(plan.derived.entryPx);
  const currentEntry = finitePositive(currentMarkPx ?? plan.derived.entryPx);
  const stop = finitePositive(plan.derived.stopLossPx ?? 0);
  const size = finitePositive(plan.derived.sizeCoin);
  const estimatedLossUsd =
    currentEntry != null && stop != null && size != null
      ? Math.abs(currentEntry - stop) * size
      : null;

  if (
    previewEntry != null &&
    currentEntry != null &&
    Math.abs(currentEntry - previewEntry) / previewEntry > LIVE_POLICY.marketMoveReviewPct / 100
  ) {
    violations.push({
      code: 'MARKET_MOVED_REVIEW_REQUIRED',
      message: 'Market price moved more than 1% since preview. Generate and review a fresh plan.',
    });
  }
  if (equity <= 0) {
    violations.push({
      code: 'ACCOUNT_NOT_FUNDED',
      message:
        'The Hyperliquid account has no available equity. Fund it before enabling live trading.',
    });
  }

  return {
    allowed: violations.length === 0 && !plan.blocked,
    limits: LIVE_POLICY,
    estimatedLossUsd: estimatedLossUsd == null ? null : Number(estimatedLossUsd.toFixed(8)),
    violations,
  };
}
