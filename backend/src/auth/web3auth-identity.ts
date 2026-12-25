import { ECDH, createPublicKey, verify as verifySignature } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import type { Address, Hex } from 'viem';
import { publicKeyToAddress } from 'viem/accounts';

// Web3Auth v11 moved AUTH sessions to Citadel while legacy social-login
// sessions continue to be signed by api-auth. Keep an exact issuer -> JWKS
// allowlist: an untrusted token must never choose its own verification URL.
const SOCIAL_ISSUER_JWKS = new Map<string, string>([
  ['https://api-auth.web3auth.io', 'https://api-auth.web3auth.io/jwks'],
  ['web3auth.io', 'https://api.web3auth.io/citadel-service/.well-known/jwks.json'],
]);
const CLOCK_SKEW_SECONDS = 60;
const JWKS_CACHE_MS = 5 * 60_000;

interface Web3AuthWalletClaim {
  public_key?: unknown;
  type?: unknown;
  curve?: unknown;
}

interface Web3AuthIdentityPayload {
  aud?: unknown;
  iss?: unknown;
  iat?: unknown;
  exp?: unknown;
  userId?: unknown;
  email?: unknown;
  name?: unknown;
  authConnection?: unknown;
  wallets?: unknown;
}

export interface Web3AuthJwk {
  kid?: string;
  alg?: string;
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  use?: string;
}

interface JwksResponse {
  keys?: Web3AuthJwk[];
}

export type EmbeddedIdentityErrorCode =
  | 'IdentityTokenMalformed'
  | 'IdentityTokenInvalid'
  | 'IdentityTokenExpired'
  | 'IdentityAudienceMismatch'
  | 'IdentityIssuerMismatch'
  | 'IdentityWalletBindingMismatch'
  | 'IdentityKeyUnavailable';

export class EmbeddedIdentityVerifyError extends Error {
  constructor(
    readonly code: EmbeddedIdentityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'EmbeddedIdentityVerifyError';
  }
}

export interface VerifiedEmbeddedIdentity {
  address: Address;
  userId: string | null;
  email: string | null;
  name: string | null;
  authConnection: string | null;
}

export interface VerifyEmbeddedIdentityOptions {
  clientId: string;
  nowMs?: number;
  jwks?: Web3AuthJwk[];
  fetchImpl?: typeof fetch;
}

const cachedJwks = new Map<string, { expiresAt: number; keys: Web3AuthJwk[] }>();

function decodeJsonPart<T>(value: string): T {
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T;
  } catch {
    throw new EmbeddedIdentityVerifyError('IdentityTokenMalformed', 'Malformed identity token');
  }
}

function stringClaim(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function audienceMatches(value: unknown, clientId: string): boolean {
  if (typeof value === 'string') return value === clientId;
  return Array.isArray(value) && value.some((entry) => entry === clientId);
}

function jwksUrlForIssuer(value: unknown): string {
  const url = typeof value === 'string' ? SOCIAL_ISSUER_JWKS.get(value) : undefined;
  if (!url) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityIssuerMismatch',
      'Identity token issuer does not match MetaMask Embedded Wallets',
    );
  }
  return url;
}

function publicKeyBytes(value: string): Buffer {
  const clean = value.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[a-f0-9]+$/.test(clean)) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityWalletBindingMismatch',
      'Embedded wallet public key is malformed',
    );
  }
  const normalized = clean.length === 128 ? `04${clean}` : clean;
  if (![66, 130].includes(normalized.length)) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityWalletBindingMismatch',
      'Embedded wallet public key has an unsupported length',
    );
  }
  try {
    return ECDH.convertKey(
      Buffer.from(normalized, 'hex'),
      'secp256k1',
      undefined,
      undefined,
      'uncompressed',
    ) as Buffer;
  } catch {
    throw new EmbeddedIdentityVerifyError(
      'IdentityWalletBindingMismatch',
      'Embedded wallet public key is invalid',
    );
  }
}

function compressedPublicKey(value: string): string {
  const uncompressed = publicKeyBytes(value);
  return ECDH.convertKey(uncompressed, 'secp256k1', undefined, undefined, 'compressed').toString(
    'hex',
  );
}

function addressFromPublicKey(value: string): Address {
  const uncompressed = publicKeyBytes(value);
  return publicKeyToAddress(`0x${uncompressed.toString('hex')}` as Hex);
}

async function loadJwks(
  url: string,
  fetchImpl: typeof fetch,
  nowMs: number,
): Promise<Web3AuthJwk[]> {
  const cached = cachedJwks.get(url);
  if (cached && cached.expiresAt > nowMs) return cached.keys;
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(8_000) });
  } catch {
    throw new EmbeddedIdentityVerifyError(
      'IdentityKeyUnavailable',
      'Identity verification keys are temporarily unavailable',
    );
  }
  if (!response.ok) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityKeyUnavailable',
      `Identity verification key endpoint returned HTTP ${response.status}`,
    );
  }
  const body = (await response.json()) as JwksResponse;
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (keys.length === 0) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityKeyUnavailable',
      'Identity verification key set is empty',
    );
  }
  cachedJwks.set(url, { expiresAt: nowMs + JWKS_CACHE_MS, keys });
  return keys;
}

/**
 * Verify an Embedded Wallets identity token without asking the user to sign a
 * SIWE message. The ES256 token proves the social identity and app-scoped key;
 * the key is then bound to the EVM address returned by the embedded provider.
 */
export async function verifyEmbeddedIdentity(
  input: { idToken: string; appPubKey: string; address: string },
  options: VerifyEmbeddedIdentityOptions,
): Promise<VerifiedEmbeddedIdentity> {
  const parts = input.idToken.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new EmbeddedIdentityVerifyError('IdentityTokenMalformed', 'Malformed identity token');
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const header = decodeJsonPart<Record<string, unknown>>(encodedHeader);
  const payload = decodeJsonPart<Web3AuthIdentityPayload>(encodedPayload);
  if (header.alg !== 'ES256' || typeof header.kid !== 'string') {
    throw new EmbeddedIdentityVerifyError(
      'IdentityTokenInvalid',
      'Identity token must use ES256 with a known key id',
    );
  }
  const issuerJwksUrl = jwksUrlForIssuer(payload.iss);
  if (!audienceMatches(payload.aud, options.clientId)) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityAudienceMismatch',
      'Identity token was issued for another application',
    );
  }
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSeconds) {
    throw new EmbeddedIdentityVerifyError('IdentityTokenExpired', 'Identity token has expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSeconds + CLOCK_SKEW_SECONDS) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityTokenInvalid',
      'Identity token issue time is invalid',
    );
  }

  const jwks =
    options.jwks ??
    (await loadJwks(issuerJwksUrl, options.fetchImpl ?? fetch, options.nowMs ?? Date.now()));
  const jwk = jwks.find(
    (candidate) =>
      candidate.kid === header.kid &&
      candidate.alg === 'ES256' &&
      candidate.kty === 'EC' &&
      candidate.crv === 'P-256' &&
      candidate.use === 'sig',
  );
  if (!jwk) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityKeyUnavailable',
      'No matching identity verification key was found',
    );
  }
  const signature = Buffer.from(encodedSignature, 'base64url');
  if (signature.length !== 64) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityTokenInvalid',
      'Identity token signature is malformed',
    );
  }
  let validSignature = false;
  try {
    const key = createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' });
    validSignature = verifySignature(
      'sha256',
      Buffer.from(`${encodedHeader}.${encodedPayload}`),
      { key, dsaEncoding: 'ieee-p1363' },
      signature,
    );
  } catch {
    validSignature = false;
  }
  if (!validSignature) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityTokenInvalid',
      'Identity token signature is invalid',
    );
  }

  const appCompressed = compressedPublicKey(input.appPubKey);
  const wallets = Array.isArray(payload.wallets) ? (payload.wallets as Web3AuthWalletClaim[]) : [];
  const ownsAppKey = wallets.some((wallet) => {
    if (
      wallet.type !== 'web3auth_app_key' ||
      wallet.curve !== 'secp256k1' ||
      typeof wallet.public_key !== 'string'
    )
      return false;
    try {
      return compressedPublicKey(wallet.public_key) === appCompressed;
    } catch {
      return false;
    }
  });
  if (!ownsAppKey) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityWalletBindingMismatch',
      'Identity token is not bound to this embedded wallet',
    );
  }

  const derivedAddress = addressFromPublicKey(input.appPubKey);
  if (derivedAddress.toLowerCase() !== input.address.toLowerCase()) {
    throw new EmbeddedIdentityVerifyError(
      'IdentityWalletBindingMismatch',
      'Embedded wallet address does not match the verified app key',
    );
  }
  return {
    address: derivedAddress.toLowerCase() as Address,
    userId: stringClaim(payload.userId),
    email: stringClaim(payload.email),
    name: stringClaim(payload.name),
    authConnection: stringClaim(payload.authConnection),
  };
}
