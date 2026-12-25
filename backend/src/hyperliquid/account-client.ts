import { HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { env } from '../lib/env.js';
import { hyperliquidTransportOptions } from './transport.js';

export interface HlAccountClientOptions {
  httpUrl?: string;
  timeoutMs?: number;
  info?: InfoClient<HttpTransport>;
}

/**
 * Thin wrapper around HL InfoClient. Centralizes transport config so the rest
 * of the skill (and tests) can swap a fake InfoClient without dragging the
 * whole HTTP transport in.
 */
export class HlAccountClient {
  readonly info: InfoClient<HttpTransport>;

  constructor(opts: HlAccountClientOptions = {}) {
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
}
