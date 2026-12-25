export type AssetClass = 'crypto' | 'equity' | 'forex' | 'commodity' | 'index';

export type ContractType = 'crypto_perp' | 'tradfi_perp';

export interface MarketInstrument {
  canonicalSymbol: string;
  displayName: string;
  assetClass: AssetClass;
  themes: string[];
  aliases: string[];
  venueSymbols: {
    hyperliquid?: string;
    binance?: string;
    okx?: string;
  };
  contractType: ContractType;
  tradable: boolean;
}

export interface MarketTheme {
  key: string;
  nameZh: string;
  nameEn: string;
  assetClass: AssetClass;
  symbols: string[];
}

export const MARKET_CATALOG_VERSION = '2026-08-12';

export const MARKET_THEMES: readonly MarketTheme[] = [
  {
    key: 'memory_storage',
    nameZh: '存储芯片',
    nameEn: 'Memory & Storage',
    assetClass: 'equity',
    symbols: ['MU', 'SNDK', 'SKHX', 'SMSN', 'KIOXIA'],
  },
  {
    key: 'ai_technology',
    nameZh: 'AI 科技',
    nameEn: 'AI Technology',
    assetClass: 'equity',
    symbols: ['NVDA', 'AMD', 'TSM', 'MRVL', 'PLTR'],
  },
  {
    key: 'precious_metals',
    nameZh: '贵金属',
    nameEn: 'Precious Metals',
    assetClass: 'commodity',
    symbols: ['GOLD', 'SILVER', 'PLATINUM', 'PALLADIUM'],
  },
  {
    key: 'energy',
    nameZh: '能源',
    nameEn: 'Energy',
    assetClass: 'commodity',
    symbols: ['CL', 'BRENTOIL', 'NATGAS'],
  },
  {
    key: 'major_fx',
    nameZh: '主要外汇',
    nameEn: 'Major FX',
    assetClass: 'forex',
    symbols: ['EUR', 'JPY'],
  },
  {
    key: 'global_indices',
    nameZh: '全球指数',
    nameEn: 'Global Indices',
    assetClass: 'index',
    symbols: ['SP500', 'JP225', 'KR200', 'XYZ100'],
  },
  {
    key: 'crypto_core',
    nameZh: '加密核心',
    nameEn: 'Crypto Core',
    assetClass: 'crypto',
    symbols: ['BTC', 'ETH', 'SOL', 'HYPE'],
  },
] as const;

function crypto(symbol: string, displayName: string, aliases: string[] = []): MarketInstrument {
  return {
    canonicalSymbol: symbol,
    displayName,
    assetClass: 'crypto',
    themes: ['crypto_core'],
    aliases,
    venueSymbols: {
      hyperliquid: symbol,
      binance: `${symbol}USDT`,
      okx: `${symbol}-USDT-SWAP`,
    },
    contractType: 'crypto_perp',
    tradable: true,
  };
}

function tradfi(args: {
  symbol: string;
  displayName: string;
  assetClass: Exclude<AssetClass, 'crypto'>;
  theme: string;
  aliases?: string[];
  hyperliquid?: string;
  binance?: string;
  okx?: string;
}): MarketInstrument {
  return {
    canonicalSymbol: args.symbol,
    displayName: args.displayName,
    assetClass: args.assetClass,
    themes: [args.theme],
    aliases: args.aliases ?? [],
    venueSymbols: {
      hyperliquid: args.hyperliquid ?? `xyz:${args.symbol}`,
      binance: args.binance,
      okx: args.okx,
    },
    contractType: 'tradfi_perp',
    tradable: true,
  };
}

export const MARKET_INSTRUMENTS: readonly MarketInstrument[] = [
  crypto('BTC', 'Bitcoin', ['XBT']),
  crypto('ETH', 'Ethereum'),
  crypto('SOL', 'Solana'),
  crypto('HYPE', 'Hyperliquid'),
  tradfi({
    symbol: 'MU',
    displayName: 'Micron Technology',
    assetClass: 'equity',
    theme: 'memory_storage',
    binance: 'MUUSDT',
    okx: 'MU-USDT-SWAP',
  }),
  tradfi({
    symbol: 'SNDK',
    displayName: 'SanDisk',
    assetClass: 'equity',
    theme: 'memory_storage',
    aliases: ['SANDISK'],
    binance: 'SNDKUSDT',
    okx: 'SNDK-USDT-SWAP',
  }),
  tradfi({
    symbol: 'SKHX',
    displayName: 'SK Hynix',
    assetClass: 'equity',
    theme: 'memory_storage',
    aliases: ['SKHY', 'SKHYNIX', '海力士'],
    binance: 'SKHYNIXUSDT',
    okx: 'SKHYNIX-USDT-SWAP',
  }),
  tradfi({
    symbol: 'SMSN',
    displayName: 'Samsung Electronics',
    assetClass: 'equity',
    theme: 'memory_storage',
    aliases: ['SAMSUNG', '三星'],
    binance: 'SAMSUNGUSDT',
    okx: 'SAMSUNG-USDT-SWAP',
  }),
  tradfi({
    symbol: 'KIOXIA',
    displayName: 'Kioxia',
    assetClass: 'equity',
    theme: 'memory_storage',
    aliases: ['KIOXIA HOLDINGS', '铠侠'],
    binance: 'KIOXIAUSDT',
    okx: 'KIOXIA-USDT-SWAP',
  }),
  ...['NVDA', 'AMD', 'TSM', 'MRVL', 'PLTR'].map((symbol) =>
    tradfi({
      symbol,
      displayName: symbol,
      assetClass: 'equity',
      theme: 'ai_technology',
      binance: `${symbol}USDT`,
      okx: `${symbol}-USDT-SWAP`,
    }),
  ),
  tradfi({
    symbol: 'GOLD',
    displayName: 'Gold',
    assetClass: 'commodity',
    theme: 'precious_metals',
    aliases: ['XAU'],
    binance: 'XAUUSDT',
    okx: 'XAU-USDT-SWAP',
  }),
  tradfi({
    symbol: 'SILVER',
    displayName: 'Silver',
    assetClass: 'commodity',
    theme: 'precious_metals',
    aliases: ['XAG'],
    binance: 'XAGUSDT',
    okx: 'XAG-USDT-SWAP',
  }),
  tradfi({
    symbol: 'PLATINUM',
    displayName: 'Platinum',
    assetClass: 'commodity',
    theme: 'precious_metals',
    aliases: ['XPT'],
    binance: 'XPTUSDT',
    okx: 'XPT-USDT-SWAP',
  }),
  tradfi({
    symbol: 'PALLADIUM',
    displayName: 'Palladium',
    assetClass: 'commodity',
    theme: 'precious_metals',
    aliases: ['XPD'],
    binance: 'XPDUSDT',
    okx: 'XPD-USDT-SWAP',
  }),
  tradfi({
    symbol: 'CL',
    displayName: 'WTI Crude Oil',
    assetClass: 'commodity',
    theme: 'energy',
    aliases: ['WTI', 'CRUDEOIL'],
    binance: 'WTIUSDT',
    okx: 'WTI-USDT-SWAP',
  }),
  tradfi({
    symbol: 'BRENTOIL',
    displayName: 'Brent Crude Oil',
    assetClass: 'commodity',
    theme: 'energy',
    aliases: ['BRENT'],
    binance: 'BRENTUSDT',
    okx: 'BRENT-USDT-SWAP',
  }),
  tradfi({
    symbol: 'NATGAS',
    displayName: 'Natural Gas',
    assetClass: 'commodity',
    theme: 'energy',
    aliases: ['NG'],
    binance: 'NATGASUSDT',
    okx: 'NATGAS-USDT-SWAP',
  }),
  tradfi({
    symbol: 'EUR',
    displayName: 'EUR/USD',
    assetClass: 'forex',
    theme: 'major_fx',
    aliases: ['EURUSD'],
    binance: 'EURUSDT',
    okx: 'EUR-USDT-SWAP',
  }),
  tradfi({
    symbol: 'JPY',
    displayName: 'USD/JPY',
    assetClass: 'forex',
    theme: 'major_fx',
    aliases: ['USDJPY'],
    binance: 'JPYUSDT',
    okx: 'JPY-USDT-SWAP',
  }),
  ...['SP500', 'JP225', 'KR200', 'XYZ100'].map((symbol) =>
    tradfi({
      symbol,
      displayName: symbol,
      assetClass: 'index',
      theme: 'global_indices',
      binance: `${symbol}USDT`,
      okx: `${symbol}-USDT-SWAP`,
    }),
  ),
] as const;

const byCanonical = new Map(MARKET_INSTRUMENTS.map((item) => [item.canonicalSymbol, item]));

function normalize(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[\s_:/-]+/g, '');
}

export function getMarketTheme(key: string): MarketTheme | null {
  return MARKET_THEMES.find((theme) => theme.key === key) ?? null;
}

export function getMarketInstrument(symbol: string): MarketInstrument | null {
  const normalized = normalize(symbol);
  for (const instrument of MARKET_INSTRUMENTS) {
    if (normalize(instrument.canonicalSymbol) === normalized) return instrument;
    if (normalize(instrument.displayName) === normalized) return instrument;
    if (instrument.aliases.some((alias) => normalize(alias) === normalized)) return instrument;
    if (
      Object.values(instrument.venueSymbols).some(
        (venueSymbol) => venueSymbol && normalize(venueSymbol) === normalized,
      )
    ) {
      return instrument;
    }
  }
  return null;
}

export function getCanonicalSymbol(symbol: string): string | null {
  return getMarketInstrument(symbol)?.canonicalSymbol ?? null;
}

export function getThemeSymbols(key: string): string[] | null {
  const theme = getMarketTheme(key);
  return theme ? [...theme.symbols] : null;
}

export function isSymbolInTheme(themeKey: string, coin: string): boolean {
  const canonical = getCanonicalSymbol(coin);
  return canonical != null && (getThemeSymbols(themeKey)?.includes(canonical) ?? false);
}

export interface MarketSuggestion {
  canonicalSymbol: string;
  displayName: string;
  reason: 'likely_typo' | 'partial_match';
}

export function suggestMarketInstruments(query: string): MarketSuggestion[] {
  const normalized = normalize(query);
  if (!normalized) return [];
  if (normalized === 'SANK') {
    const sndk = byCanonical.get('SNDK');
    return sndk
      ? [
          {
            canonicalSymbol: sndk.canonicalSymbol,
            displayName: sndk.displayName,
            reason: 'likely_typo',
          },
        ]
      : [];
  }
  return MARKET_INSTRUMENTS.filter((item) => {
    const values = [item.canonicalSymbol, item.displayName, ...item.aliases].map(normalize);
    return values.some((value) => value.includes(normalized) || normalized.includes(value));
  })
    .slice(0, 5)
    .map((item) => ({
      canonicalSymbol: item.canonicalSymbol,
      displayName: item.displayName,
      reason: 'partial_match' as const,
    }));
}

export function validateFrozenThemeScope(args: {
  key: string;
  symbols: string[];
  catalogVersion: string;
}): { ok: true; symbols: string[] } | { ok: false; currentSymbols: string[]; reason: string } {
  const currentSymbols = getThemeSymbols(args.key);
  if (!currentSymbols) return { ok: false, currentSymbols: [], reason: 'unknown theme' };
  const submitted = [
    ...new Set(args.symbols.map((symbol) => getCanonicalSymbol(symbol) ?? symbol.toUpperCase())),
  ].sort();
  const current = [...currentSymbols].sort();
  if (args.catalogVersion !== MARKET_CATALOG_VERSION || submitted.join(',') !== current.join(',')) {
    return { ok: false, currentSymbols, reason: 'catalog changed' };
  }
  return { ok: true, symbols: currentSymbols };
}
