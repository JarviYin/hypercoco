import { getAccountSummary } from '../hyperliquid/account.js';
import { feePolicy, walletActionsEnabled } from '../hyperliquid/fees.js';
import { maxBuilderFeeForHyperCoco, onChainAgentStatus } from '../hyperliquid/info.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { type RuntimeHealthComponent, getRuntimeHealth } from '../lib/runtime-health.js';
import {
  type OperatorReadiness,
  getOperatorReadiness,
  operatorReadinessBlocker,
} from './operator-readiness.js';

export type ReadinessStepId = 'fund' | 'agent' | 'builder';
export type ReadinessStepStatus = 'complete' | 'current' | 'locked';

export interface LiveReadiness {
  address: string;
  funded: boolean;
  walletActionsEnabled: boolean;
  builderFeeBps: number;
  effectiveBuilderFeeBps: number;
  account: {
    equityUsd: number;
    withdrawableUsd: number;
    mode: string;
    fetchedAt: number;
  };
  permissions: {
    agentApproved: boolean;
    builderApproved: boolean;
  };
  /**
   * On-chain reconciliation detail for the agent step. Set only when the DB
   * says the agent was approved but HL's registry no longer lists it (or lists
   * it as expired) — the source of the cryptic "User or API Wallet does not
   * exist" executor failure. Absent when everything checks out.
   */
  agentAuthIssue?: 'EXPIRED' | 'MISSING';
  operator: OperatorReadiness;
  execution: {
    network: 'mainnet' | 'testnet';
    executorEnabled: boolean;
    reconciliationWorkerEnabled: boolean;
  };
  steps: Array<{
    id: ReadinessStepId;
    status: ReadinessStepStatus;
  }>;
  canPreview: boolean;
  canConfirm: boolean;
}

export const RECONCILIATION_HEALTH_MAX_AGE_MS = 3 * 60_000;

export function isReconciliationWorkerHealthy(input: {
  schedulerEnabled: boolean;
  health: RuntimeHealthComponent | undefined;
  nowMs: number;
}): boolean {
  if (!input.schedulerEnabled) return false;
  const { health, nowMs } = input;
  return (
    health?.status === 'healthy' && nowMs - health.updatedAt <= RECONCILIATION_HEALTH_MAX_AGE_MS
  );
}

function reconciliationWorkerHealthy(nowMs = Date.now()): boolean {
  return isReconciliationWorkerHealthy({
    schedulerEnabled: env.ENABLE_SCHEDULER,
    health: getRuntimeHealth('trade-execution-reconcile'),
    nowMs,
  });
}

function stepStatus(done: boolean, unlocked: boolean): ReadinessStepStatus {
  if (done) return 'complete';
  return unlocked ? 'current' : 'locked';
}

/**
 * One server-owned readiness source for onboarding, Agent preview/confirm and
 * manual trading. Read failures throw so any money-moving path fails closed.
 */
export async function getLiveReadiness(
  address: string,
  opts: { lightweight?: boolean } = {},
): Promise<LiveReadiness> {
  const normalized = address.toLowerCase();
  const [user, account, operator] = await Promise.all([
    prisma.user.findUnique({
      where: { address: normalized },
      select: {
        referredBy: true,
        agentApprovedAt: true,
        agentAddress: true,
        builderApproved: true,
        builderMaxFeeBps: true,
      },
    }),
    getAccountSummary(normalized, undefined, { lightweight: Boolean(opts.lightweight) }),
    getOperatorReadiness(),
  ]);

  const funded = account.totalEquity > 0;
  const dbAgentApproved = Boolean(user?.agentApprovedAt);
  // The DB flag is written once at onboarding and can be stale: HL prunes API
  // wallets on expiry (90-day default) or when the registering account stops
  // holding funds, while our row still says "approved". Reconcile against the
  // on-chain extraAgents registry when possible; on info-endpoint failure keep
  // DB truth (the executor still fails closed at the exchange itself).
  let agentApproved = dbAgentApproved;
  let agentAuthIssue: LiveReadiness['agentAuthIssue'];
  if (dbAgentApproved && user?.agentAddress) {
    const onChain = await onChainAgentStatus(normalized, user.agentAddress);
    if (onChain.known && !onChain.registered) {
      agentApproved = false;
      agentAuthIssue = onChain.expired ? 'EXPIRED' : 'MISSING';
    }
  }
  // DB can be stale after a lost confirm response or after fee bps increased
  // (e.g. legacy 1bps row when current fee is 4bps). Read on-chain only when DB
  // does not already confirm >= current fee bps.
  const builderRequired =
    Boolean(env.HYPERCOCO_BUILDER_ADDRESS) && env.HYPERCOCO_BUILDER_FEE_BPS > 0;
  const dbBuilderSufficient =
    Boolean(user?.builderApproved) &&
    (user?.builderMaxFeeBps == null || user.builderMaxFeeBps >= env.HYPERCOCO_BUILDER_FEE_BPS);
  const requiredTenthsBps = Math.max(1, env.HYPERCOCO_BUILDER_FEE_BPS * 10);
  const builderApproved =
    !builderRequired ||
    dbBuilderSufficient ||
    (agentApproved && (await maxBuilderFeeForHyperCoco(normalized)) >= requiredTenthsBps);
  const policy = feePolicy(user?.referredBy);
  const permissionsReady = agentApproved && builderApproved;
  const operatorReady = operator.ready;
  const reconciliationReady = reconciliationWorkerHealthy();

  return {
    address: normalized,
    walletActionsEnabled: walletActionsEnabled(),
    builderFeeBps: (policy?.baseTenths ?? 0) / 10,
    effectiveBuilderFeeBps: (policy?.chargedTenths ?? 0) / 10,
    funded,
    account: {
      equityUsd: account.totalEquity,
      withdrawableUsd: account.withdrawableTotal,
      mode: account.accountMode,
      fetchedAt: account.fetchedAt,
    },
    permissions: { agentApproved, builderApproved },
    ...(agentAuthIssue ? { agentAuthIssue } : {}),
    operator,
    execution: {
      network: env.HL_MAINNET ? 'mainnet' : 'testnet',
      executorEnabled: env.EXECUTOR_MODE === 'live',
      reconciliationWorkerEnabled: reconciliationReady,
    },
    steps: [
      { id: 'fund', status: stepStatus(funded, true) },
      { id: 'agent', status: stepStatus(agentApproved, funded) },
      { id: 'builder', status: stepStatus(builderApproved, funded && agentApproved) },
    ],
    // Manual openings require per-order confirmation. Automated copy openings
    // instead require a versioned Follow authorization. Both paths share this
    // funding, exchange-permission and operator-health boundary.
    canPreview: true,
    canConfirm:
      funded &&
      permissionsReady &&
      operatorReady &&
      env.EXECUTOR_MODE === 'live' &&
      reconciliationReady,
  };
}

export function readinessBlockers(readiness: LiveReadiness): string[] {
  const blockers: string[] = [];
  if (!readiness.funded) blockers.push('ACCOUNT_NOT_FUNDED');
  if (!readiness.permissions.agentApproved) {
    blockers.push(
      readiness.agentAuthIssue ? `AGENT_AUTH_${readiness.agentAuthIssue}` : 'AGENT_NOT_APPROVED',
    );
  }
  if (!readiness.permissions.builderApproved) blockers.push('BUILDER_NOT_APPROVED');
  if (!readiness.operator.ready) {
    const operatorBlocker = operatorReadinessBlocker(readiness.operator.reason);
    if (operatorBlocker) blockers.push(operatorBlocker);
  }
  if (!readiness.execution.executorEnabled) blockers.push('LIVE_EXECUTOR_DISABLED');
  if (!readiness.execution.reconciliationWorkerEnabled) {
    blockers.push('EXECUTION_RECONCILIATION_DISABLED');
  }
  return blockers;
}

/** Turn blocker codes into a short, actionable sentence for user-facing messages. */
export function describeReadinessBlockers(
  blockers: string[],
  webUrl: string = env.PUBLIC_WEB_URL,
): string {
  const base = webUrl?.replace(/\/+$/, '');
  const onboardUrl = base ? `${base}/onboard` : '/onboard';
  const descriptions: Record<string, string> = {
    ACCOUNT_NOT_FUNDED: 'Hyperliquid 账户未入金',
    AGENT_NOT_APPROVED: 'Agent Wallet 未授权',
    AGENT_AUTH_EXPIRED: `Agent 授权已过期（需重新去 ${onboardUrl} 签名一次）`,
    AGENT_AUTH_MISSING: `Agent 授权未在 Hyperliquid 链上生效（需重新去 ${onboardUrl} 签名一次）`,
    BUILDER_NOT_APPROVED: 'Builder 手续费授权未完成',
    LIVE_EXECUTOR_DISABLED: '真实执行器未启用',
    EXECUTION_RECONCILIATION_DISABLED: '执行对账服务未就绪',
  };
  return blockers.map((b) => descriptions[b] ?? b).join('；');
}
