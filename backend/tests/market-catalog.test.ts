import { describe, expect, it } from 'vitest';
import {
  MARKET_CATALOG_VERSION,
  getMarketInstrument,
  getThemeSymbols,
  suggestMarketInstruments,
  validateFrozenThemeScope,
} from '../src/markets/catalog.js';

describe('market catalog', () => {
  it('normalizes cross-venue SK Hynix symbols to SKHX', () => {
    expect(getMarketInstrument('SKHYNIXUSDT')?.canonicalSymbol).toBe('SKHX');
    expect(getMarketInstrument('SKHYNIX-USDT-SWAP')?.canonicalSymbol).toBe('SKHX');
    expect(getMarketInstrument('xyz:SKHX')?.canonicalSymbol).toBe('SKHX');
    expect(getMarketInstrument('海力士')?.canonicalSymbol).toBe('SKHX');
  });

  it('suggests SNDK for SANK without silently resolving it', () => {
    expect(getMarketInstrument('SANK')).toBeNull();
    expect(suggestMarketInstruments('SANK')).toEqual([
      expect.objectContaining({ canonicalSymbol: 'SNDK', reason: 'likely_typo' }),
    ]);
  });

  it('freezes the exact current theme symbols and rejects stale catalogs', () => {
    const symbols = getThemeSymbols('memory_storage') as string[];
    expect(
      validateFrozenThemeScope({
        key: 'memory_storage',
        symbols,
        catalogVersion: MARKET_CATALOG_VERSION,
      }),
    ).toEqual({ ok: true, symbols });
    expect(
      validateFrozenThemeScope({
        key: 'memory_storage',
        symbols: symbols.slice(0, -1),
        catalogVersion: MARKET_CATALOG_VERSION,
      }).ok,
    ).toBe(false);
  });
});
