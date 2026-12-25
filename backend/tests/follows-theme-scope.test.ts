import { describe, expect, it } from 'vitest';
import { isRiskIncreaseWithinScope } from '../src/follows/theme-scope.js';

describe('copy follow theme scope', () => {
  it('keeps V1 whole-account behavior unchanged', () => {
    expect(
      isRiskIncreaseWithinScope(
        {
          liveAuthorizationVersion: 1,
          scopeType: null,
          scopeKey: null,
          scopeSymbols: null,
          scopeCatalogVersion: null,
        },
        'DOGE',
      ),
    ).toEqual({ allowed: true });
  });

  it('allows only symbols frozen in a valid V2 theme authorization', () => {
    const follow = {
      liveAuthorizationVersion: 2,
      scopeType: 'theme',
      scopeKey: 'memory_storage',
      scopeSymbols: ['MU', 'SNDK', 'SKHX', 'SMSN', 'KIOXIA'],
      scopeCatalogVersion: '2026-08-12',
    };
    expect(isRiskIncreaseWithinScope(follow, 'xyz:MU')).toEqual({ allowed: true });
    expect(isRiskIncreaseWithinScope(follow, 'BTC')).toMatchObject({
      allowed: false,
      reason: 'outside authorized theme: memory_storage',
    });
  });

  it('fails closed when a V2 scope is incomplete', () => {
    expect(
      isRiskIncreaseWithinScope(
        {
          liveAuthorizationVersion: 2,
          scopeType: 'theme',
          scopeKey: 'memory_storage',
          scopeSymbols: null,
          scopeCatalogVersion: '2026-08-12',
        },
        'MU',
      ).allowed,
    ).toBe(false);
  });
});
