import { describe, expect, it } from 'vitest';
import type { TradePlan } from '../src/hyperliquid/planner.js';
import { humanizeOnboardingHlError } from '../src/live-agent/hl-errors.js';
import { LIVE_POLICY, evaluateLivePlan } from '../src/live-agent/policy.js';
import {
  attachPlanCloids,
  inspectTradeExecutionNetworkBinding,
  openingPlanCloid,
  tradePlanRequestHash,
} from '../src/live-agent/request-hash.js';

function plan(over: Partial<TradePlan['derived']> = {}, coin = 'BTC'): TradePlan {
  const now = Date.now();
  return {
    id: '11111111-1111-4111-8111-111111111111',
    network: 'testnet',
    intent: 'open',
    createdAt: now,
    expiresAt: now + 600_000,
    status: 'pending',
    blocked: false,
    input: {
      address: `0x${'a'.repeat(40)}`,
      coin,
      side: 'buy',
      sizeUsd: 20,
      leverage: 2,
      stopLossPct: 0.01,
    },
    coinMeta: {
      coin,
      assetIndex: 0,
      dex: '',
      maxLeverage: 40,
      szDecimals: 5,
      onlyIsolated: false,
      markPx: '100',
      midPx: '100',
      funding: '0',
      openInterest: '0',
      dayNtlVlm: '0',
    },
    derived: {
      side: 'long',
      sizeCoin: 0.2,
      sizeUsd: 20,
      entryPx: 100,
      leverage: 2,
      marginUsed: 10,
      approxLiqPx: 51,
      builderFeeUsd: 0.02,
      builderFeeBps: 10,
      takeProfitPx: 102,
      stopLossPx: 99,
      accountValueBefore: 100,
      marginUsageRatioBefore: 0,
      marginUsageRatioAfter: 0.1,
      ...over,
    },
    warnings: [],
    actions: [
      { step: 'updateLeverage', description: '2x', payload: { asset: 0, leverage: 2 } },
      {
        step: 'order',
        description: 'open',
        payload: {
          orders: [{ a: 0, b: true, p: '101', s: '0.2', r: false, t: { limit: { tif: 'Ioc' } } }],
          grouping: 'na',
        },
      },
      {
        step: 'stopLoss',
        description: 'stop',
        payload: {
          orders: [
            {
              a: 0,
              b: false,
              p: '98',
              s: '0.2',
              r: true,
              t: { trigger: { isMarket: true, triggerPx: '99', tpsl: 'sl' } },
            },
          ],
          grouping: 'na',
        },
      },
    ],
  };
}

describe('Live Agent confirmation integrity', () => {
  it('accepts a funded plan and reports optional stop exposure', () => {
    const result = evaluateLivePlan(plan());
    expect(result.allowed).toBe(true);
    expect(result.estimatedLossUsd).toBe(0.2);
    expect(result.limits.marketMoveReviewPct).toBe(1);
  });

  it('does not impose a coin, notional, leverage or mandatory-stop product cap', () => {
    const result = evaluateLivePlan(
      plan(
        {
          sizeUsd: 50_000,
          sizeCoin: 500,
          leverage: 20,
          stopLossPx: null,
          accountValueBefore: 100_000,
        },
        'SOL',
      ),
    );
    expect(result.allowed).toBe(true);
    expect(result.estimatedLossUsd).toBeNull();
    expect(result.violations).toEqual([]);
  });

  it('still rejects an unfunded account', () => {
    const result = evaluateLivePlan(plan({ accountValueBefore: 0 }));
    expect(result.allowed).toBe(false);
    expect(result.violations.map((item) => item.code)).toContain('ACCOUNT_NOT_FUNDED');
  });

  it('requires a fresh review when the market moves more than 1% after preview', () => {
    const result = evaluateLivePlan(plan(), 100, 102);
    expect(result.allowed).toBe(false);
    expect(result.violations.map((item) => item.code)).toContain('MARKET_MOVED_REVIEW_REQUIRED');
  });
});

describe('Live request identity and error UX', () => {
  it('attaches deterministic cloids before producing a stable request hash', () => {
    const base = plan();
    const first = attachPlanCloids(base);
    const second = attachPlanCloids(base);
    expect(openingPlanCloid(first)).toMatch(/^0x[a-f0-9]{32}$/);
    expect(openingPlanCloid(first)).toBe(openingPlanCloid(second));
    expect(tradePlanRequestHash(first)).toBe(tradePlanRequestHash(second));
    expect(tradePlanRequestHash(first)).not.toBe(
      tradePlanRequestHash(
        attachPlanCloids({ ...base, derived: { ...base.derived, sizeUsd: 19 } }),
      ),
    );
    expect(tradePlanRequestHash(first)).not.toBe(
      tradePlanRequestHash({ ...first, network: 'mainnet' }),
    );
  });

  it('keeps the request hash invariant across a JSON roundtrip when an optional field is undefined', () => {
    // The preview handler passes `takeProfitPct: undefined` whenever the user
    // omits a take-profit, so the in-memory plan carries an explicit undefined
    // key. JSON.stringify (Redis storage + HTTP transport) drops that key, and
    // confirm re-hashes the JSON-roundtripped plan read back from Redis. If the
    // hash is not roundtrip-invariant, every no-take-profit live confirm fails
    // with RequestHashMismatch — the trade loop's final step is unreachable.
    const base = attachPlanCloids(plan());
    const withUndefinedOptional: TradePlan = {
      ...base,
      input: { ...base.input, takeProfitPct: undefined },
    };
    const roundtripped = JSON.parse(JSON.stringify(withUndefinedOptional)) as TradePlan;
    expect(tradePlanRequestHash(withUndefinedOptional)).toBe(tradePlanRequestHash(roundtripped));
  });

  it('fails closed when a testnet preview reaches a mainnet confirm runtime', () => {
    const previewPlan = attachPlanCloids(plan());
    const binding = inspectTradeExecutionNetworkBinding(
      previewPlan,
      { network: 'testnet', plan: previewPlan },
      'mainnet',
    );

    expect(binding).toEqual({
      ok: false,
      planNetwork: 'testnet',
      recordNetwork: 'testnet',
      recordPlanNetwork: 'testnet',
      runtimeNetwork: 'mainnet',
    });
  });

  it('turns the unfunded protocol error into an actionable product message', () => {
    const result = humanizeOnboardingHlError(
      'HL status="err": "Must deposit before performing actions. User: 0xabc"',
    );
    expect(result.code).toBe('ACCOUNT_NOT_FUNDED');
    expect(result.nextAction).toBe('fund');
    expect(result.message).not.toContain('HL status');
  });

  it('keeps only the stale-preview review threshold as a server policy', () => {
    expect(LIVE_POLICY).toEqual({ marketMoveReviewPct: 1 });
  });
});
