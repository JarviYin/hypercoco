import type { HttpTransportOptions } from '@nktkas/hyperliquid';
import { env } from '../lib/env.js';

/**
 * Build one network-aware transport configuration for every Hyperliquid client.
 * `HL_HTTP_URL` always belongs to the network selected by `HL_MAINNET`, so a
 * testnet deployment cannot silently fall back to the SDK's mainnet transport.
 */
export function hyperliquidTransportOptions(timeout: number): HttpTransportOptions {
  const server = env.HL_MAINNET
    ? { mainnet: { api: env.HL_HTTP_URL } }
    : { testnet: { api: env.HL_HTTP_URL } };

  return {
    isTestnet: !env.HL_MAINNET,
    server,
    timeout,
  };
}
