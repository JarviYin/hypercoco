import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMarketRadar, resetMarketRadarCache } from '../src/markets/radar.js';

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('market radar source resilience', () => {
  afterEach(() => resetMarketRadarCache());

  it('preserves last-good source data and marks it stale when all sources fail', async () => {
    const healthyFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('binance.com/fapi/v1/ticker/24hr')) {
        return jsonResponse([
          {
            symbol: 'BTCUSDT',
            lastPrice: '100000',
            priceChangePercent: '1',
            quoteVolume: '1000000',
          },
        ]);
      }
      if (url.includes('binance.com/fapi/v1/premiumIndex')) {
        return jsonResponse([
          { symbol: 'BTCUSDT', markPrice: '100000', lastFundingRate: '0.0001' },
        ]);
      }
      if (url.includes('binance.com/fapi/v1/openInterest')) {
        return jsonResponse({ openInterest: '10' });
      }
      if (url.includes('okx.com/api/v5/market/tickers')) {
        return jsonResponse({ code: '0', msg: '', data: [] });
      }
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as { dex?: string }) : {};
      if (body.dex === 'xyz') return jsonResponse([{ universe: [] }, []]);
      return jsonResponse([
        { universe: [{ name: 'BTC', maxLeverage: 40, szDecimals: 5 }] },
        [
          {
            markPx: '100000',
            prevDayPx: '99000',
            dayNtlVlm: '2000000',
            openInterest: '20',
            funding: '0.0001',
            impactPxs: ['99999', '100001'],
          },
        ],
      ]);
    }) as typeof fetch;

    const live = await getMarketRadar({ force: true, fetcher: healthyFetch });
    expect(live.sources.every((source) => source.status === 'live')).toBe(true);
    expect(live.instruments.find((item) => item.canonicalSymbol === 'BTC')).toMatchObject({
      tradable: true,
      referencePrice: 100000,
    });

    const failingFetch = vi.fn(async () => {
      throw new Error('upstream unavailable');
    }) as typeof fetch;
    const stale = await getMarketRadar({ force: true, fetcher: failingFetch });
    expect(stale.sources.every((source) => source.status === 'stale')).toBe(true);
    expect(stale.instruments.find((item) => item.canonicalSymbol === 'BTC')).toMatchObject({
      tradable: false,
      referencePrice: 100000,
    });
  });
});
