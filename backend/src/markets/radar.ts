import { env } from '../lib/env.js';
import {
  MARKET_CATALOG_VERSION,
  MARKET_INSTRUMENTS,
  MARKET_THEMES,
  type MarketInstrument,
  getMarketInstrument,
} from './catalog.js';

export type MarketVenue = 'binance' | 'okx' | 'hyperliquid';

export interface VenueMarketSnapshot {
  venue: MarketVenue;
  venueSymbol: string;
  price: number | null;
  change24hPct: number | null;
  volume24hUsd: number | null;
  openInterestUsd: number | null;
  fundingRate: number | null;
  tradable: boolean;
  fetchedAt: string;
  stale: boolean;
}

export interface RadarInstrument extends MarketInstrument {
  venues: Partial<Record<MarketVenue, VenueMarketSnapshot>>;
  referencePrice: number | null;
  change24hPct: number | null;
  aggregateVolume24hUsd: number;
  aggregateOpenInterestUsd: number;
  tradable: boolean;
  lastUpdatedAt: string | null;
}

export interface SourceStatus {
  venue: MarketVenue;
  status: 'live' | 'stale' | 'unavailable';
  fetchedAt: string | null;
  message?: string;
}

export interface MarketRadarResponse {
  catalogVersion: string;
  generatedAt: string;
  refreshAfterSeconds: number;
  sources: SourceStatus[];
  themes: typeof MARKET_THEMES;
  instruments: RadarInstrument[];
}

type VenueSnapshotMap = Map<string, VenueMarketSnapshot>;
type FetchLike = typeof fetch;

const RADAR_TTL_MS = 60_000;
const SOURCE_TIMEOUT_MS = 8_000;

let radarCache: { at: number; value: MarketRadarResponse } | null = null;
const lastGood = new Map<MarketVenue, { fetchedAt: string; values: VenueSnapshotMap }>();

function finite(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function fetchJson<T>(
  fetcher: FetchLike,
  url: string,
  init?: RequestInit,
  timeoutMs = SOURCE_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
}

interface BinancePremium {
  symbol: string;
  markPrice: string;
  lastFundingRate: string;
}

export async function fetchBinanceRadar(fetcher: FetchLike = fetch): Promise<VenueSnapshotMap> {
  const [tickers, premiums] = await Promise.all([
    fetchJson<BinanceTicker[]>(fetcher, 'https://fapi.binance.com/fapi/v1/ticker/24hr'),
    fetchJson<BinancePremium[]>(fetcher, 'https://fapi.binance.com/fapi/v1/premiumIndex'),
  ]);
  const tickerBySymbol = new Map(tickers.map((item) => [item.symbol.toUpperCase(), item]));
  const premiumBySymbol = new Map(premiums.map((item) => [item.symbol.toUpperCase(), item]));
  const listed = MARKET_INSTRUMENTS.filter(
    (instrument) =>
      instrument.venueSymbols.binance &&
      tickerBySymbol.has(instrument.venueSymbols.binance.toUpperCase()),
  );
  const oiEntries = await mapLimit(listed, 6, async (instrument) => {
    const symbol = instrument.venueSymbols.binance as string;
    try {
      const response = await fetchJson<{ openInterest?: string }>(
        fetcher,
        `https://fapi.binance.com/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`,
      );
      return [symbol.toUpperCase(), finite(response.openInterest)] as const;
    } catch {
      return [symbol.toUpperCase(), null] as const;
    }
  });
  const oiBySymbol = new Map(oiEntries);
  const fetchedAt = new Date().toISOString();
  const values = new Map<string, VenueMarketSnapshot>();
  for (const instrument of listed) {
    const venueSymbol = instrument.venueSymbols.binance as string;
    const ticker = tickerBySymbol.get(venueSymbol.toUpperCase());
    if (!ticker) continue;
    const premium = premiumBySymbol.get(venueSymbol.toUpperCase());
    const markPrice = finite(premium?.markPrice) ?? finite(ticker.lastPrice);
    const openInterest = oiBySymbol.get(venueSymbol.toUpperCase()) ?? null;
    values.set(instrument.canonicalSymbol, {
      venue: 'binance',
      venueSymbol,
      price: markPrice,
      change24hPct: finite(ticker.priceChangePercent),
      volume24hUsd: finite(ticker.quoteVolume),
      openInterestUsd: openInterest != null && markPrice != null ? openInterest * markPrice : null,
      fundingRate: finite(premium?.lastFundingRate),
      tradable: true,
      fetchedAt,
      stale: false,
    });
  }
  return values;
}

interface OkxTicker {
  instId: string;
  last: string;
  open24h: string;
  volCcy24h: string;
}

interface OkxResponse<T> {
  code: string;
  msg: string;
  data: T[];
}

export async function fetchOkxRadar(fetcher: FetchLike = fetch): Promise<VenueSnapshotMap> {
  const tickersResponse = await fetchJson<OkxResponse<OkxTicker>>(
    fetcher,
    'https://www.okx.com/api/v5/market/tickers?instType=SWAP',
  );
  if (tickersResponse.code !== '0') throw new Error(tickersResponse.msg || 'OKX ticker error');
  const tickerBySymbol = new Map(
    tickersResponse.data.map((item) => [item.instId.toUpperCase(), item]),
  );
  const listed = MARKET_INSTRUMENTS.filter(
    (instrument) =>
      instrument.venueSymbols.okx && tickerBySymbol.has(instrument.venueSymbols.okx.toUpperCase()),
  );
  const details = await mapLimit(listed, 5, async (instrument) => {
    const instId = instrument.venueSymbols.okx as string;
    const [funding, oi] = await Promise.all([
      fetchJson<OkxResponse<{ fundingRate?: string }>>(
        fetcher,
        `https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(instId)}`,
      ).catch(() => null),
      fetchJson<OkxResponse<{ oiUsd?: string }>>(
        fetcher,
        `https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${encodeURIComponent(instId)}`,
      ).catch(() => null),
    ]);
    return {
      symbol: instrument.canonicalSymbol,
      fundingRate: finite(funding?.data[0]?.fundingRate),
      openInterestUsd: finite(oi?.data[0]?.oiUsd),
    };
  });
  const detailBySymbol = new Map(details.map((item) => [item.symbol, item]));
  const fetchedAt = new Date().toISOString();
  const values = new Map<string, VenueMarketSnapshot>();
  for (const instrument of listed) {
    const venueSymbol = instrument.venueSymbols.okx as string;
    const ticker = tickerBySymbol.get(venueSymbol.toUpperCase());
    if (!ticker) continue;
    const price = finite(ticker.last);
    const open24h = finite(ticker.open24h);
    const underlyingVolume = finite(ticker.volCcy24h);
    const detail = detailBySymbol.get(instrument.canonicalSymbol);
    values.set(instrument.canonicalSymbol, {
      venue: 'okx',
      venueSymbol,
      price,
      change24hPct:
        price != null && open24h != null && open24h > 0
          ? ((price - open24h) / open24h) * 100
          : null,
      volume24hUsd: underlyingVolume != null && price != null ? underlyingVolume * price : null,
      openInterestUsd: detail?.openInterestUsd ?? null,
      fundingRate: detail?.fundingRate ?? null,
      tradable: true,
      fetchedAt,
      stale: false,
    });
  }
  return values;
}

interface HyperliquidMeta {
  universe?: Array<{
    name: string;
    isDelisted?: boolean;
  }>;
}

interface HyperliquidContext {
  markPx?: string;
  prevDayPx?: string;
  dayNtlVlm?: string;
  openInterest?: string;
  funding?: string;
  impactPxs?: string[] | null;
}

type HyperliquidMetaResponse = [HyperliquidMeta, HyperliquidContext[]];

function mapHyperliquidUniverse(
  response: HyperliquidMetaResponse,
  isXyz: boolean,
  fetchedAt: string,
): VenueSnapshotMap {
  const [meta, contexts] = response;
  const values = new Map<string, VenueMarketSnapshot>();
  for (let index = 0; index < (meta.universe?.length ?? 0); index++) {
    const universe = meta.universe?.[index];
    const context = contexts[index];
    if (!universe || !context) continue;
    const instrument = getMarketInstrument(universe.name);
    if (!instrument) continue;
    const expected = instrument.venueSymbols.hyperliquid?.toUpperCase();
    if (!expected || expected !== universe.name.toUpperCase()) continue;
    const price = finite(context.markPx);
    const prevDay = finite(context.prevDayPx);
    const openInterest = finite(context.openInterest);
    const hasBook = Array.isArray(context.impactPxs) && context.impactPxs.length >= 2;
    values.set(instrument.canonicalSymbol, {
      venue: 'hyperliquid',
      venueSymbol: universe.name,
      price,
      change24hPct:
        price != null && prevDay != null && prevDay > 0
          ? ((price - prevDay) / prevDay) * 100
          : null,
      volume24hUsd: finite(context.dayNtlVlm),
      openInterestUsd: price != null && openInterest != null ? price * openInterest : null,
      fundingRate: finite(context.funding),
      tradable: universe.isDelisted !== true && price != null && (!isXyz || hasBook),
      fetchedAt,
      stale: false,
    });
  }
  return values;
}

export async function fetchHyperliquidRadar(fetcher: FetchLike = fetch): Promise<VenueSnapshotMap> {
  const url = `${env.HL_HTTP_URL.replace(/\/$/, '')}/info`;
  const headers = { 'Content-Type': 'application/json' };
  const [core, xyz] = await Promise.all([
    fetchJson<HyperliquidMetaResponse>(fetcher, url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
    }),
    fetchJson<HyperliquidMetaResponse>(fetcher, url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'metaAndAssetCtxs', dex: 'xyz' }),
    }),
  ]);
  const fetchedAt = new Date().toISOString();
  return new Map([
    ...mapHyperliquidUniverse(core, false, fetchedAt),
    ...mapHyperliquidUniverse(xyz, true, fetchedAt),
  ]);
}

function staleCopy(values: VenueSnapshotMap): VenueSnapshotMap {
  return new Map([...values].map(([symbol, snapshot]) => [symbol, { ...snapshot, stale: true }]));
}

async function readSource(
  venue: MarketVenue,
  reader: () => Promise<VenueSnapshotMap>,
): Promise<{ values: VenueSnapshotMap; status: SourceStatus }> {
  try {
    const values = await reader();
    const fetchedAt = [...values.values()][0]?.fetchedAt ?? new Date().toISOString();
    lastGood.set(venue, { fetchedAt, values });
    return { values, status: { venue, status: 'live', fetchedAt } };
  } catch (error) {
    const cached = lastGood.get(venue);
    if (cached) {
      return {
        values: staleCopy(cached.values),
        status: {
          venue,
          status: 'stale',
          fetchedAt: cached.fetchedAt,
          message: (error as Error).message,
        },
      };
    }
    return {
      values: new Map(),
      status: {
        venue,
        status: 'unavailable',
        fetchedAt: null,
        message: (error as Error).message,
      },
    };
  }
}

function aggregateInstrument(
  instrument: MarketInstrument,
  sourceMaps: Record<MarketVenue, VenueSnapshotMap>,
): RadarInstrument {
  const venues: Partial<Record<MarketVenue, VenueMarketSnapshot>> = {};
  for (const venue of ['binance', 'okx', 'hyperliquid'] as const) {
    const snapshot = sourceMaps[venue].get(instrument.canonicalSymbol);
    if (snapshot) venues[venue] = snapshot;
  }
  const snapshots = Object.values(venues);
  const preferred = venues.hyperliquid ?? venues.binance ?? venues.okx;
  const liveHyperliquid = venues.hyperliquid;
  return {
    ...instrument,
    venues,
    referencePrice: preferred?.price ?? null,
    change24hPct: preferred?.change24hPct ?? null,
    aggregateVolume24hUsd: snapshots.reduce(
      (total, snapshot) => total + (snapshot.volume24hUsd ?? 0),
      0,
    ),
    aggregateOpenInterestUsd: snapshots.reduce(
      (total, snapshot) => total + (snapshot.openInterestUsd ?? 0),
      0,
    ),
    tradable: Boolean(liveHyperliquid?.tradable && !liveHyperliquid.stale),
    lastUpdatedAt:
      snapshots
        .map((snapshot) => snapshot.fetchedAt)
        .sort()
        .at(-1) ?? null,
  };
}

export async function getMarketRadar(args?: {
  force?: boolean;
  fetcher?: FetchLike;
}): Promise<MarketRadarResponse> {
  if (!args?.force && radarCache && Date.now() - radarCache.at < RADAR_TTL_MS) {
    return radarCache.value;
  }
  const fetcher = args?.fetcher ?? fetch;
  const [binance, okx, hyperliquid] = await Promise.all([
    readSource('binance', () => fetchBinanceRadar(fetcher)),
    readSource('okx', () => fetchOkxRadar(fetcher)),
    readSource('hyperliquid', () => fetchHyperliquidRadar(fetcher)),
  ]);
  const sourceMaps: Record<MarketVenue, VenueSnapshotMap> = {
    binance: binance.values,
    okx: okx.values,
    hyperliquid: hyperliquid.values,
  };
  const value: MarketRadarResponse = {
    catalogVersion: MARKET_CATALOG_VERSION,
    generatedAt: new Date().toISOString(),
    refreshAfterSeconds: RADAR_TTL_MS / 1000,
    sources: [binance.status, okx.status, hyperliquid.status],
    themes: MARKET_THEMES,
    instruments: MARKET_INSTRUMENTS.map((instrument) =>
      aggregateInstrument(instrument, sourceMaps),
    ),
  };
  radarCache = { at: Date.now(), value };
  return value;
}

export function resetMarketRadarCache(): void {
  radarCache = null;
  lastGood.clear();
}
