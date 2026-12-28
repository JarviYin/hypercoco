import { describe, expect, it } from 'vitest';
import {
  type LiveReadiness,
  RECONCILIATION_HEALTH_MAX_AGE_MS,
  describeReadinessBlockers,
  isReconciliationWorkerHealthy,
  readinessBlockers,
} from '../src/live-agent/readiness.js';

const NOW = 1_700_000_000_000;

function readyFixture(): LiveReadiness {
  return {
    address: `0x${'a'.repeat(40)}`,
    funded: true,
    account: {
      equityUsd: 100,
      withdrawableUsd: 100,
      mode: 'unified',
      fetchedAt: NOW,
    },
    permissions: { agentApproved: true, builderApproved: true },
    operator: {
      ready: true,
      address: `0x${'b'.repeat(40)}`,
      network: 'mainnet',
      perpAccountValueUsd: 100,
      minimumPerpAccountValueUsd: 1,
      accountMode: 'standard',
      checkedAt: new Date(NOW).toISOString(),
      reason: 'READY',
    },
    execution: {
      network: 'mainnet',
      executorEnabled: true,
      reconciliationWorkerEnabled: true,
    },
    steps: [
      { id: 'fund', status: 'complete' },
      { id: 'agent', status: 'complete' },
      { id: 'builder', status: 'complete' },
    ],
    canPreview: true,
    walletActionsEnabled: true,
    builderFeeBps: 4,
    effectiveBuilderFeeBps: 4,
    canConfirm: true,
  };
}

describe('live reconciliation readiness', () => {
  it('requires the scheduler and a recent healthy heartbeat', () => {
    const health = {
      name: 'trade-execution-reconcile',
      status: 'healthy' as const,
      updatedAt: NOW - 1_000,
    };
    expect(isReconciliationWorkerHealthy({ schedulerEnabled: true, health, nowMs: NOW })).toBe(
      true,
    );
    expect(isReconciliationWorkerHealthy({ schedulerEnabled: false, health, nowMs: NOW })).toBe(
      false,
    );
  });

  it('fails closed for missing, degraded or stale heartbeats', () => {
    expect(
      isReconciliationWorkerHealthy({ schedulerEnabled: true, health: undefined, nowMs: NOW }),
    ).toBe(false);
    expect(
      isReconciliationWorkerHealthy({
        schedulerEnabled: true,
        health: {
          name: 'trade-execution-reconcile',
          status: 'degraded',
          updatedAt: NOW,
        },
        nowMs: NOW,
      }),
    ).toBe(false);
    expect(
      isReconciliationWorkerHealthy({
        schedulerEnabled: true,
        health: {
          name: 'trade-execution-reconcile',
          status: 'healthy',
          updatedAt: NOW - RECONCILIATION_HEALTH_MAX_AGE_MS - 1,
        },
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it('does not require a second persistent live-access switch', () => {
    expect(readinessBlockers(readyFixture())).toEqual([]);
  });

  it('distinguishes expired/missing on-chain agent authorizations from missing approvals', () => {
    const expired: LiveReadiness = {
      ...readyFixture(),
      permissions: { agentApproved: false, builderApproved: true },
      agentAuthIssue: 'EXPIRED',
    };
    expect(readinessBlockers(expired)).toEqual(['AGENT_AUTH_EXPIRED']);

    const missing: LiveReadiness = {
      ...readyFixture(),
      permissions: { agentApproved: false, builderApproved: true },
      agentAuthIssue: 'MISSING',
    };
    expect(readinessBlockers(missing)).toEqual(['AGENT_AUTH_MISSING']);

    const neverApproved: LiveReadiness = {
      ...readyFixture(),
      permissions: { agentApproved: false, builderApproved: true },
    };
    expect(readinessBlockers(neverApproved)).toEqual(['AGENT_NOT_APPROVED']);
  });

  it('turns blocker codes into actionable sentences', () => {
    expect(
      describeReadinessBlockers(
        ['AGENT_AUTH_EXPIRED', 'BUILDER_NOT_APPROVED'],
        'https://selfhost.example.test',
      ),
    ).toContain('https://selfhost.example.test/onboard');
    expect(describeReadinessBlockers(['SOME_FUTURE_CODE'])).toBe('SOME_FUTURE_CODE');
  });
});
