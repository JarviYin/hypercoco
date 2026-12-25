import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';

/**
 * Broadcast a user-signed action (e.g. approveAgent / approveBuilderFee) to
 * the Hyperliquid exchange endpoint.
 *
 * The frontend obtains a signature from the user's MAIN wallet via
 * `signTypedData`, but that signature alone does nothing — Hyperliquid
 * never sees it unless we POST {action, nonce, signature} to
 * /exchange. This module is that missing step.
 */

export class HlBroadcastError extends Error {
  constructor(
    public readonly hlResponse: unknown,
    message?: string,
  ) {
    super(message ?? `HL rejected: ${JSON.stringify(hlResponse).slice(0, 200)}`);
    this.name = 'HlBroadcastError';
  }
}

export interface HlSignature {
  /** 0x-prefixed 32-byte hex */
  r: string;
  /** 0x-prefixed 32-byte hex */
  s: string;
  /** 27 or 28 */
  v: number;
}

/**
 * Split an EIP-191 / EIP-712 ECDSA signature (0x-prefixed concatenated
 * 65-byte hex string returned by viem / ethers signMessage / signTypedData)
 * into HL's {r, s, v} object format.
 *
 *   sig[ 0..32] = r
 *   sig[32..64] = s
 *   sig[64..65] = v   (0 / 1 → +27 normalization)
 */
export function signatureFromHex(hex: string): HlSignature {
  if (!hex.startsWith('0x') || hex.length !== 132) {
    throw new Error(
      `Invalid signature hex (expected 0x-prefixed 65-byte/130-char string, got length ${hex.length})`,
    );
  }
  const r = `0x${hex.slice(2, 66)}`;
  const s = `0x${hex.slice(66, 130)}`;
  let v = Number.parseInt(hex.slice(130, 132), 16);
  if (v === 0 || v === 1) v += 27;
  if (v !== 27 && v !== 28) {
    throw new Error(`Invalid v (expected 27 or 28, got ${v})`);
  }
  return { r, s, v };
}

export async function broadcastUserSignedAction(
  action: Record<string, unknown>,
  signature: HlSignature,
): Promise<unknown> {
  const url = `${env.HL_HTTP_URL}/exchange`;
  const body = JSON.stringify({
    action,
    nonce: action.nonce,
    signature,
  });

  // Retry ONLY on network-level failures (fetch throws → no HTTP response → the action
  // never reached HL, so re-POSTing the same nonce is safe). Once HL has responded we do
  // NOT retry (the action may have been processed; the nonce is single-use). A dropped
  // connection here used to leave the user's approveBuilderFee unregistered with no
  // recourse — the source of "I signed but nothing happened" (2026-06-07).
  let res: Response | null = null;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      break;
    } catch (err) {
      lastErr = err;
      logger.warn(
        { attempt, actionType: action.type, err: (err as Error).message },
        'hl-broadcast: network error, retrying',
      );
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  if (!res) {
    throw new HlBroadcastError(
      String(lastErr),
      `HL unreachable after retries: ${(lastErr as Error)?.message ?? String(lastErr)}`,
    );
  }

  if (!res.ok) {
    const txt = await safeText(res);
    throw new HlBroadcastError(txt, `HL HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  const data = (await res.json()) as { status?: string; response?: unknown };
  if (data.status !== 'ok') {
    throw new HlBroadcastError(
      data,
      `HL status="${data.status}": ${JSON.stringify(data.response).slice(0, 200)}`,
    );
  }
  logger.info(
    {
      actionType: action.type,
      signatureChainId: action.signatureChainId,
    },
    'hl-broadcast: user-signed action accepted',
  );
  return data.response;
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}
