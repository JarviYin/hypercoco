import { describe, expect, it } from 'vitest';
import {
  LIVE_COPY_AUTHORIZATION_VERSION,
  LIVE_COPY_AUTHORIZATION_VERSION_V2,
  liveCopyAuthorizationSchema,
} from '../src/follows/live-authorization.js';
import { MARKET_CATALOG_VERSION, getThemeSymbols } from '../src/markets/catalog.js';

const valid = {
  leadAddress: '0x1111111111111111111111111111111111111111',
  notionalRatio: 0.5,
  maxLeverage: 5,
  stopLossPct: 0.05,
  confirmLiveExecution: true as const,
  authorizationVersion: LIVE_COPY_AUTHORIZATION_VERSION,
};

describe('live copy authorization', () => {
  it('requires an explicit real-money confirmation', () => {
    expect(liveCopyAuthorizationSchema.safeParse(valid).success).toBe(true);
    expect(
      liveCopyAuthorizationSchema.safeParse({ ...valid, confirmLiveExecution: false }).success,
    ).toBe(false);
    const { confirmLiveExecution: _, ...missing } = valid;
    expect(liveCopyAuthorizationSchema.safeParse(missing).success).toBe(false);
  });

  it('rejects stale consent versions and unsafe stop-loss values', () => {
    expect(
      liveCopyAuthorizationSchema.safeParse({ ...valid, authorizationVersion: 0 }).success,
    ).toBe(false);
    expect(liveCopyAuthorizationSchema.safeParse({ ...valid, stopLossPct: 0 }).success).toBe(false);
  });

  it('requires a frozen theme scope for V2', () => {
    const v2 = {
      ...valid,
      authorizationVersion: LIVE_COPY_AUTHORIZATION_VERSION_V2,
      scope: {
        type: 'theme' as const,
        key: 'memory_storage',
        symbols: getThemeSymbols('memory_storage'),
        catalogVersion: MARKET_CATALOG_VERSION,
      },
    };
    expect(liveCopyAuthorizationSchema.safeParse(v2).success).toBe(true);
    const { scope: _, ...missingScope } = v2;
    expect(liveCopyAuthorizationSchema.safeParse(missingScope).success).toBe(false);
  });
});
