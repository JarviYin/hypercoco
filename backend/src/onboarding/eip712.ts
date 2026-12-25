/**
 * Hyperliquid user-signed action EIP-712 typed-data builders.
 *
 * These actions (approveAgent, approveBuilderFee) MUST be signed by the
 * user's main wallet, not by an Agent Wallet — see the
 * reference-hyperliquid-account-architecture memory for the protocol-level
 * restriction. We return the typed data; the frontend prompts the wallet
 * to sign and broadcasts to Hyperliquid directly.
 *
 * Domain & types pulled from https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing
 */
import { env } from '../lib/env.js';

/** Hyperliquid signature chain id (Arbitrum One / Arbitrum Sepolia). */
export const HL_SIGNATURE_CHAIN_ID = env.HL_MAINNET ? 42161 : 421614;
/** Hyperliquid logical chain string in the signed payload. */
export const HL_CHAIN = env.HL_MAINNET ? 'Mainnet' : 'Testnet';

interface Eip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: `0x${string}`;
}

interface Eip712TypedData<TMessage extends Record<string, unknown>> {
  domain: Eip712Domain;
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: TMessage;
}

const DOMAIN: Eip712Domain = {
  name: 'HyperliquidSignTransaction',
  version: '1',
  chainId: HL_SIGNATURE_CHAIN_ID,
  verifyingContract: '0x0000000000000000000000000000000000000000',
};

export interface ApproveAgentMessage extends Record<string, unknown> {
  hyperliquidChain: typeof HL_CHAIN;
  signatureChainId: string; // hex chain id, e.g. '0xa4b1' for arb
  agentAddress: `0x${string}`;
  agentName: string;
  nonce: number; // unix ms
}

export interface ApproveBuilderFeeMessage extends Record<string, unknown> {
  hyperliquidChain: typeof HL_CHAIN;
  signatureChainId: string;
  maxFeeRate: string; // e.g. '0.1%' (perp upper bound)
  builder: `0x${string}`;
  nonce: number;
}

/** Hyperliquid API wallets expire after 90 days by default; a `valid_until <ts>`
 *  suffix in the approveAgent name extends that to at most 180 days. */
export const AGENT_MAX_VALIDITY_MS = 180 * 24 * 60 * 60 * 1000;

export function agentNameWithMaxValidity(base = 'hypercoco-v1', nowMs = Date.now()): string {
  return `${base} valid_until ${nowMs + AGENT_MAX_VALIDITY_MS}`;
}

export function buildApproveAgentTypedData(input: {
  agentAddress: `0x${string}`;
  agentName: string;
  nonce?: number;
}): Eip712TypedData<ApproveAgentMessage> {
  return {
    domain: DOMAIN,
    types: {
      'HyperliquidTransaction:ApproveAgent': [
        { name: 'hyperliquidChain', type: 'string' },
        { name: 'agentAddress', type: 'address' },
        { name: 'agentName', type: 'string' },
        { name: 'nonce', type: 'uint64' },
      ],
    },
    primaryType: 'HyperliquidTransaction:ApproveAgent',
    message: {
      hyperliquidChain: HL_CHAIN,
      signatureChainId: `0x${HL_SIGNATURE_CHAIN_ID.toString(16)}`,
      agentAddress: input.agentAddress,
      agentName: input.agentName,
      nonce: input.nonce ?? Date.now(),
    },
  };
}

export function buildApproveBuilderFeeTypedData(input: {
  builderAddress: `0x${string}`;
  /** e.g. "0.1%" for perp max */
  maxFeeRate: string;
  nonce?: number;
}): Eip712TypedData<ApproveBuilderFeeMessage> {
  return {
    domain: DOMAIN,
    types: {
      'HyperliquidTransaction:ApproveBuilderFee': [
        { name: 'hyperliquidChain', type: 'string' },
        { name: 'maxFeeRate', type: 'string' },
        { name: 'builder', type: 'address' },
        { name: 'nonce', type: 'uint64' },
      ],
    },
    primaryType: 'HyperliquidTransaction:ApproveBuilderFee',
    message: {
      hyperliquidChain: HL_CHAIN,
      signatureChainId: `0x${HL_SIGNATURE_CHAIN_ID.toString(16)}`,
      maxFeeRate: input.maxFeeRate,
      builder: input.builderAddress,
      nonce: input.nonce ?? Date.now(),
    },
  };
}
