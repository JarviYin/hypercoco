import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import { privateKeyToAccount } from 'viem/accounts';
import { env } from '../lib/env.js';
import { hyperliquidTransportOptions } from './transport.js';

/**
 * Wrap an HL ExchangeClient bound to a specific Agent Wallet private key.
 * The Agent key signs all L1 actions (order/cancel/updateLeverage). The
 * protocol enforces the Agent can't `withdraw3` or transfer USDC out, so
 * even a stolen Agent key can't drain the user — only place bad orders.
 *
 * Each instance is short-lived (per-request). We don't cache because the
 * caller may use a different user's Agent key on each call.
 */
export function exchangeFor(
  agentPrivateKey: `0x${string}`,
): ExchangeClient<HttpTransport, ReturnType<typeof privateKeyToAccount>> {
  const transport = new HttpTransport(hyperliquidTransportOptions(15_000));
  const wallet = privateKeyToAccount(agentPrivateKey);
  return new ExchangeClient({ transport, wallet, isTestnet: !env.HL_MAINNET });
}
