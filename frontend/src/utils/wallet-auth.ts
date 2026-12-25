/**
 * EIP-1193 wallet authorization helpers for signing flows.
 *
 * A persisted wallet address survives page refresh even when the wallet
 * (MetaMask / OKX / Phantom …) has revoked this origin's connection — in that
 * state `eth_signTypedData_v4` fails with "The requested method and/or account
 * has not been authorized by the user" (code 4100). Every signing flow must
 * therefore re-authorize via `eth_requestAccounts` first, and must refuse to
 * sign when the wallet's live account differs from the signed-in account
 * (otherwise approveAgent registers the agent under the WRONG Hyperliquid
 * master while the backend marks the signed-in user as approved).
 *
 * Kept free of Vue/app imports so node --test can drive it with a fake provider.
 */

export interface Eip1193ProviderLike {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

/** The wallet has not granted (or has revoked) permission for this origin. */
export class WalletAuthorizationError extends Error {
  readonly code = 4100;
  constructor(message = 'wallet not authorized for this site') {
    super(message);
    this.name = 'WalletAuthorizationError';
  }
}

/** The wallet's selected account differs from the signed-in account. */
export class WalletAccountMismatchError extends Error {
  readonly expected: string;
  readonly actual: string;
  constructor(expected: string, actual: string) {
    super(`wallet account ${actual} does not match signed-in account ${expected}`);
    this.name = 'WalletAccountMismatchError';
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * Ask the wallet to (re-)authorize this origin and return the live account
 * (lowercased). Throws `WalletAccountMismatchError` when `expectedAccount` is
 * given and the wallet is on a different account; rethrows the provider error
 * unchanged when the user rejects the connection prompt (code 4001) so callers
 * can keep their existing "signature cancelled" copy.
 */
export async function ensureWalletAuthorization(
  provider: Eip1193ProviderLike,
  expectedAccount?: string,
): Promise<string> {
  let accounts: unknown;
  try {
    accounts = await provider.request({ method: 'eth_requestAccounts' });
  } catch (err) {
    if ((err as { code?: number })?.code === 4001) throw err;
    throw new WalletAuthorizationError((err as Error)?.message);
  }
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new WalletAuthorizationError('wallet returned no account');
  }
  const live = String(accounts[0]).toLowerCase();
  if (expectedAccount && live !== expectedAccount.toLowerCase()) {
    throw new WalletAccountMismatchError(expectedAccount, live);
  }
  return live;
}

// ───────── v2.0 session / SIWE hardening (pure, node-testable) ─────────

/** Stable EIP-6963 wallet id: reverse-DNS survives reloads; `uuid` is regenerated per page load. */
export function stableWalletId(info: { rdns?: string; name?: string; uuid?: string }): string {
  if (info.rdns) return info.rdns;
  if (info.name) return `name:${info.name.toLowerCase()}`;
  return info.uuid ?? 'unknown';
}

/** Decode `sub`/`address` (lowercased) from a JWT without verifying it; '' when malformed. */
export function jwtSubjectAddress(token: string | null | undefined): string {
  if (!token) return '';
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(part)) as { sub?: unknown; address?: unknown };
    const v = typeof payload.sub === 'string' ? payload.sub : typeof payload.address === 'string' ? payload.address : '';
    return v.toLowerCase();
  } catch {
    return '';
  }
}

/** True when the live wallet account differs from the session's address (both known). */
export function isSessionAccountMismatch(token: string | null | undefined, liveAccount: string | null | undefined): boolean {
  const sub = jwtSubjectAddress(token);
  if (!sub || !liveAccount) return false;
  return sub !== liveAccount.toLowerCase();
}

export const SIWE_STATEMENT =
  'Sign in to HyperCoco. This signature only proves wallet ownership: it cannot move funds, trade, or withdraw.';

/** EIP-4361 message built by hand (siwe@3 constructor crashes in some browser wallets). */
export function buildSiweMessage(args: {
  domain: string;
  address: string; // EIP-55 checksummed by the caller
  statement?: string;
  uri: string;
  chainId: number;
  nonce: string;
  issuedAt: string;
  expirationTime?: string;
}): string {
  const lines = [
    `${args.domain} wants you to sign in with your Ethereum account:`,
    args.address,
    '',
    args.statement ?? SIWE_STATEMENT,
    '',
    `URI: ${args.uri}`,
    'Version: 1',
    `Chain ID: ${args.chainId}`,
    `Nonce: ${args.nonce}`,
    `Issued At: ${args.issuedAt}`,
  ];
  if (args.expirationTime) lines.push(`Expiration Time: ${args.expirationTime}`);
  return lines.join('\n');
}

/** EIP-1193 user-rejected-request (also -32603 wrappers some wallets use). */
export function isUserRejection(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  return err?.code === 4001 || err?.code === 'ACTION_REJECTED' || /user (rejected|denied)/i.test(String(err?.message ?? ''));
}
