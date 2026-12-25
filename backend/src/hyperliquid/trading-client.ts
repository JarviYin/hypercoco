import { HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { env } from '../lib/env.js';
import { hyperliquidTransportOptions } from './transport.js';

export interface CoinMeta {
  coin: string;
  assetIndex: number;
  /** HIP-3 builder dex this coin lives on ('' = core perps). Margin for
   *  builder dexs sits in a SEPARATE clearinghouse — callers checking
   *  collateral must query clearinghouseState with this dex. */
  dex: string;
  maxLeverage: number;
  szDecimals: number;
  onlyIsolated: boolean;
  markPx: string;
  midPx: string | null;
  funding: string; // hourly
  openInterest: string;
  dayNtlVlm: string;
}

/** The HIP-3 builder dex carrying US stocks / commodities (trade.xyz markets). */
export const STOCK_DEX = 'xyz';

/** Split "xyz:TSLA" → { dex: "xyz", ... }. Core coins ("BTC") have dex ''. */
export function parseCoinDex(coin: string): { dex: string } {
  const i = coin.indexOf(':');
  return { dex: i > 0 ? coin.slice(0, i) : '' };
}

export interface HlTradingClientOptions {
  httpUrl?: string;
  timeoutMs?: number;
  info?: InfoClient<HttpTransport>;
}

export class HlTradingClient {
  readonly info: InfoClient<HttpTransport>;

  constructor(opts: HlTradingClientOptions = {}) {
    if (opts.info) {
      this.info = opts.info;
      return;
    }
    const timeout = opts.timeoutMs ?? 10_000;
    const transport = new HttpTransport(
      opts.httpUrl
        ? {
            ...hyperliquidTransportOptions(timeout),
            server: env.HL_MAINNET
              ? { mainnet: { api: opts.httpUrl } }
              : { testnet: { api: opts.httpUrl } },
          }
        : hyperliquidTransportOptions(timeout),
    );
    this.info = new InfoClient({ transport });
  }

  /** perpDexs list is effectively static — cache it for the process. */
  private perpDexNames: string[] | null = null;

  /** Index of a builder dex in HL's perpDexs array (core = 0). The order
   *  asset ID for builder-deployed perps is encoded from this index. */
  private async getPerpDexIndex(dex: string): Promise<number> {
    if (!this.perpDexNames) {
      const dexs = await this.info.perpDexs();
      this.perpDexNames = dexs.map((d) => d?.name ?? '');
    }
    const i = this.perpDexNames.indexOf(dex);
    if (i < 0) throw new UnknownCoinError(`${dex}:*`, this.perpDexNames.filter(Boolean));
    return i;
  }

  /**
   * Resolve `coin` (e.g. "BTC", or "xyz:TSLA" on a HIP-3 builder dex) to its
   * full metadata including assetIndex, markPx, maxLeverage, szDecimals.
   * Throws if coin not in HL universe.
   *
   * Builder-dex asset IDs follow HL's encoding (python SDK info.py):
   *   asset = 100000 + perpDexIndex * 10000 + indexInDexUniverse
   * so "xyz:TSLA" (dex #1, universe idx 1) → 110001. Core perps keep their
   * plain universe index. Everything downstream (order `a`, updateLeverage
   * `asset`) consumes this one value unchanged.
   */
  async getCoinMeta(coin: string): Promise<CoinMeta> {
    let resolvedCoin = coin;
    let { dex } = parseCoinDex(resolvedCoin);
    let [meta, assetCtxs] = await this.info.metaAndAssetCtxs(dex ? { dex } : undefined);
    let idx = meta.universe.findIndex((u) => u.name === resolvedCoin);
    if (idx < 0 && !dex) {
      // Bare-symbol alias: "SPCX" → "xyz:SPCX". Users (and the AI) say the
      // ticker, not the namespaced name — without this, every stock request
      // dies with UnknownCoinError even though the market exists.
      const stock = `${STOCK_DEX}:${resolvedCoin.toUpperCase()}`;
      const [stockMeta, stockCtxs] = await this.info.metaAndAssetCtxs({ dex: STOCK_DEX });
      const stockIdx = stockMeta.universe.findIndex((u) => u.name === stock);
      if (stockIdx >= 0) {
        resolvedCoin = stock;
        dex = STOCK_DEX;
        meta = stockMeta;
        assetCtxs = stockCtxs;
        idx = stockIdx;
      }
    }
    if (idx < 0) {
      throw new UnknownCoinError(
        resolvedCoin,
        meta.universe.map((u) => u.name),
      );
    }
    const universe = meta.universe[idx];
    const ctx = assetCtxs[idx];
    if (!universe || !ctx) {
      throw new Error(`HL meta/assetCtxs out of sync for ${resolvedCoin} (idx=${idx})`);
    }
    const assetIndex = dex ? 100000 + (await this.getPerpDexIndex(dex)) * 10000 + idx : idx;
    return {
      coin: universe.name,
      assetIndex,
      dex,
      maxLeverage: universe.maxLeverage,
      szDecimals: universe.szDecimals,
      onlyIsolated: universe.onlyIsolated === true,
      markPx: ctx.markPx,
      midPx: ctx.midPx,
      funding: ctx.funding,
      openInterest: ctx.openInterest,
      dayNtlVlm: ctx.dayNtlVlm,
    };
  }
}

export class UnknownCoinError extends Error {
  constructor(
    public readonly coin: string,
    public readonly availableCoins: string[],
  ) {
    super(`Unknown coin "${coin}". Available: ${availableCoins.slice(0, 10).join(', ')}...`);
    this.name = 'UnknownCoinError';
  }
}
