import { describe, expect, it, vi } from 'vitest';
import {
  BUILDER_MIN_PERP_ACCOUNT_VALUE_USD,
  clearOperatorReadinessCache,
  evaluateOperatorReadiness,
  getOperatorReadiness,
  operatorReadinessBlocker,
} from '../src/live-agent/operator-readiness.js';
import { effectiveCopyEngineMode } from '../src/live-agent/release-gates.js';

const ADDRESS = `0x${'b'.repeat(40)}`;

describe('builder operator readiness', () => {
  it('requires the documented 100 USDC in perps account value', () => {
    const result = evaluateOperatorReadiness({
      address: ADDRESS,
      network: 'mainnet',
      snapshot: { perpAccountValueUsd: 99.999, accountMode: 'default' },
      checkedAtMs: 1_700_000_000_000,
    });
    expect(BUILDER_MIN_PERP_ACCOUNT_VALUE_USD).toBe(100);
    expect(result.ready).toBe(false);
    expect(result.reason).toBe('BUILDER_PERP_ACCOUNT_UNDERFUNDED');
  });

  it('accepts exactly 100 USDC only in current or legacy Standard mode', () => {
    const ready = evaluateOperatorReadiness({
      address: ADDRESS,
      network: 'mainnet',
      snapshot: { perpAccountValueUsd: 100, accountMode: 'disabled' },
      checkedAtMs: 1_700_000_000_000,
    });
    const legacyStandard = evaluateOperatorReadiness({
      address: ADDRESS,
      network: 'mainnet',
      snapshot: { perpAccountValueUsd: 100, accountMode: 'default' },
      checkedAtMs: 1_700_000_000_000,
    });
    const unified = evaluateOperatorReadiness({
      address: ADDRESS,
      network: 'mainnet',
      snapshot: { perpAccountValueUsd: 1000, accountMode: 'unifiedAccount' },
      checkedAtMs: 1_700_000_000_000,
    });
    expect(ready.ready).toBe(true);
    expect(ready.reason).toBe('READY');
    expect(legacyStandard.ready).toBe(true);
    expect(unified.ready).toBe(false);
    expect(unified.reason).toBe('BUILDER_ACCOUNT_MODE_NOT_STANDARD');
    expect(operatorReadinessBlocker(unified.reason)).toBe('BUILDER_OPERATOR_MODE_NOT_STANDARD');
  });

  it('fails closed when configuration or the account read is unavailable', () => {
    const missing = evaluateOperatorReadiness({
      address: null,
      network: 'testnet',
      snapshot: null,
      checkedAtMs: 1_700_000_000_000,
    });
    const unavailable = evaluateOperatorReadiness({
      address: ADDRESS,
      network: 'testnet',
      snapshot: null,
      checkedAtMs: 1_700_000_000_000,
      unavailable: true,
    });
    expect(missing.reason).toBe('BUILDER_ADDRESS_NOT_CONFIGURED');
    expect(unavailable.reason).toBe('BUILDER_ACCOUNT_UNAVAILABLE');
    expect(missing.ready).toBe(false);
    expect(unavailable.ready).toBe(false);
  });

  it('coalesces reads behind the 60-second cache', async () => {
    clearOperatorReadinessCache();
    let now = 1_700_000_000_000;
    const loadAccount = vi.fn(async () => ({
      perpAccountValueUsd: 100,
      accountMode: 'default',
    }));
    const dependencies = {
      address: ADDRESS,
      network: 'mainnet' as const,
      now: () => now,
      loadAccount,
    };
    await Promise.all([
      getOperatorReadiness(dependencies),
      getOperatorReadiness(dependencies),
      getOperatorReadiness(dependencies),
    ]);
    await getOperatorReadiness(dependencies);
    expect(loadAccount).toHaveBeenCalledTimes(1);

    now += 60_001;
    await getOperatorReadiness(dependencies);
    expect(loadAccount).toHaveBeenCalledTimes(2);
    clearOperatorReadinessCache();
  });
});

describe('unattended live release gates', () => {
  it('honors the operator copy mode; per-follow consent is enforced separately', () => {
    expect(effectiveCopyEngineMode('shadow')).toBe('shadow');
    expect(effectiveCopyEngineMode('live')).toBe('live');
  });
});
