import { randomBytes } from 'node:crypto';
import { SiweErrorType, SiweMessage } from 'siwe';
import { env } from '../lib/env.js';
import { redis } from '../lib/redis.js';

// Domains we accept a SIWE message from — the host of every allowed frontend
// origin. Derived from the SAME FRONTEND_ORIGIN list that gates CORS, so any
// origin that can reach this API is bindable and nothing else is: a phishing
// site (evil.com) can never satisfy this, killing signature-replay account
// takeover. The frontend sets the message domain to window.location.host
// (useAuth.ts), which equals one of these hosts for a legitimately-served page.
const ALLOWED_DOMAINS = new Set(
  env.FRONTEND_ORIGIN.split(',')
    .map((o) => {
      try {
        return new URL(o.trim()).host;
      } catch {
        return null;
      }
    })
    .filter((h): h is string => h != null),
);

/**
 * SIWE (EIP-4361) nonce store + verify flow.
 *
 *   1. Frontend: GET /api/auth/nonce → backend stores nonce in Redis 5 min
 *   2. Frontend: build SIWE message with that nonce, prompt wallet signature
 *   3. Frontend: POST /api/auth/verify { message, signature }
 *   4. Backend: verify signature, consume nonce, issue JWT
 *
 * Nonce key prefix: `siwe:nonce:<nonce>` value = "issued"
 */

const NONCE_PREFIX = 'siwe:nonce:';
const NONCE_TTL_MS = 5 * 60_000;

/** Generate a fresh nonce and store it in Redis. Returns nonce. */
export async function issueNonce(): Promise<string> {
  // SIWE requires at least 8 alphanumeric chars; we use 16 hex chars.
  const nonce = randomBytes(8).toString('hex');
  await redis.set(`${NONCE_PREFIX}${nonce}`, 'issued', 'PX', NONCE_TTL_MS);
  return nonce;
}

/** Atomically consume a nonce. Returns true if it existed and was consumed. */
export async function consumeNonce(nonce: string): Promise<boolean> {
  const key = `${NONCE_PREFIX}${nonce}`;
  // Use DEL return value to detect if it was present.
  const removed = await redis.del(key);
  return removed > 0;
}

export interface VerifySiweResult {
  address: string; // lower-case 0x...
  chainId: number;
}

/** A challenge is only honoured for this long after the wallet stamped it. */
export const SIWE_MAX_AGE_MS = 10 * 60_000;
const SIWE_MAX_FUTURE_SKEW_MS = 5 * 60_000;

/**
 * Structural checks that need no secret and no I/O. They run BEFORE the nonce is
 * spent so a malformed or phishing-origin message cannot burn a victim's nonce.
 */
export function assertSiweMessageShape(
  msg: Pick<SiweMessage, 'domain' | 'uri' | 'scheme' | 'chainId' | 'issuedAt'>,
  opts: { allowedDomains?: ReadonlySet<string>; now?: number; production?: boolean } = {},
): void {
  const allowed = opts.allowedDomains ?? ALLOWED_DOMAINS;
  const now = opts.now ?? Date.now();
  const production = opts.production ?? env.NODE_ENV === 'production';
  if (!allowed.has(msg.domain)) {
    throw new SiweVerifyError('DomainMismatch', `SIWE domain ${msg.domain} not allowed`);
  }
  let uriHost: string | null = null;
  try {
    const uri = new URL(msg.uri);
    uriHost = production && uri.protocol !== 'https:' ? null : uri.host;
  } catch {
    uriHost = null;
  }
  if (!uriHost || uriHost !== msg.domain || !allowed.has(uriHost)) {
    throw new SiweVerifyError('DomainMismatch', 'SIWE uri is not an allowed origin');
  }
  if (production && msg.scheme && msg.scheme.toLowerCase() !== 'https') {
    throw new SiweVerifyError('DomainMismatch', 'SIWE scheme must be https');
  }
  if (!Number.isInteger(msg.chainId) || msg.chainId <= 0) {
    throw new SiweVerifyError('Malformed', 'SIWE chainId must be a positive integer');
  }
  const issuedAt = msg.issuedAt ? Date.parse(msg.issuedAt) : Number.NaN;
  if (!Number.isFinite(issuedAt)) {
    throw new SiweVerifyError('Malformed', 'SIWE issuedAt is missing or invalid');
  }
  if (issuedAt - now > SIWE_MAX_FUTURE_SKEW_MS) {
    throw new SiweVerifyError('Malformed', 'SIWE issuedAt is in the future');
  }
  if (now - issuedAt > SIWE_MAX_AGE_MS) {
    throw new SiweVerifyError('Expired', 'SIWE challenge is older than 10 minutes');
  }
}

export class SiweVerifyError extends Error {
  constructor(
    public readonly code:
      | 'NonceConsumed'
      | 'SignatureInvalid'
      | 'NonceMismatch'
      | 'DomainMismatch'
      | 'Expired'
      | 'Malformed',
    message: string,
  ) {
    super(message);
    this.name = 'SiweVerifyError';
  }
}

/**
 * Verify a SIWE message + signature. Consumes the nonce on success.
 * Throws SiweVerifyError on any failure.
 */
export async function verifySiwe(rawMessage: string, signature: string): Promise<VerifySiweResult> {
  let msg: SiweMessage;
  try {
    msg = new SiweMessage(rawMessage);
  } catch (err) {
    throw new SiweVerifyError(
      'Malformed',
      `Failed to parse SIWE message: ${(err as Error).message}`,
    );
  }

  // Bind the message to a domain we serve, BEFORE spending the nonce — a message
  // the victim was tricked into signing on a phishing origin carries that origin's
  // domain and is rejected here, so it can't be replayed to mint a JWT. The same
  // pass bounds uri/scheme/chainId/issuedAt so stale or odd challenges never reach
  // the signature check.
  assertSiweMessageShape(msg);

  // Consume nonce BEFORE verifying signature so a successful replay attempt
  // (same nonce + same signature) still fails the second time.
  const consumed = await consumeNonce(msg.nonce);
  if (!consumed) {
    throw new SiweVerifyError('NonceConsumed', `Nonce ${msg.nonce} already used or expired`);
  }

  // siwe@3 REJECTS with a plain { success:false } object unless exceptions are
  // suppressed; that used to surface as HTTP 500 for every bad signature. With
  // suppression every failure resolves and maps to a 401-class SiweVerifyError.
  const verifyResult = await msg.verify(
    { signature, domain: msg.domain, nonce: msg.nonce, time: new Date().toISOString() },
    { suppressExceptions: true },
  );
  if (!verifyResult.success) {
    const type = verifyResult.error?.type;
    if (type === SiweErrorType.EXPIRED_MESSAGE) {
      throw new SiweVerifyError('Expired', 'SIWE message has expired');
    }
    if (type === SiweErrorType.NOT_YET_VALID_MESSAGE) {
      throw new SiweVerifyError('Malformed', 'SIWE message is not yet valid');
    }
    throw new SiweVerifyError('SignatureInvalid', `SIWE verify failed: ${type ?? 'unknown'}`);
  }

  return {
    address: verifyResult.data.address.toLowerCase(),
    chainId: verifyResult.data.chainId,
  };
}
