import { SiweMessage } from 'siwe';
import { privateKeyToAccount } from 'viem/accounts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ nonces: new Set<string>() }));

vi.mock('../src/lib/env.js', () => ({
  env: {
    FRONTEND_ORIGIN: 'https://hypercoco.com, http://localhost:3006',
    NODE_ENV: 'production',
  },
}));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    set: async (key: string) => {
      store.nonces.add(key);
      return 'OK';
    },
    del: async (key: string) => (store.nonces.delete(key) ? 1 : 0),
  },
}));

import {
  SIWE_MAX_AGE_MS,
  SiweVerifyError,
  assertSiweMessageShape,
  issueNonce,
  verifySiwe,
} from '../src/auth/siwe.js';

const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const other = privateKeyToAccount(`0x${'22'.repeat(32)}`);

async function signed(
  overrides: Partial<ConstructorParameters<typeof SiweMessage>[0]> = {},
  signer = account,
  nonceOverride?: string,
) {
  const nonce = nonceOverride ?? (await issueNonce());
  const message = new SiweMessage({
    domain: 'hypercoco.com',
    address: account.address,
    statement: 'Sign in to HyperCoco',
    uri: 'https://hypercoco.com',
    version: '1',
    chainId: 42161,
    nonce,
    issuedAt: new Date().toISOString(),
    expirationTime: new Date(Date.now() + 10 * 60_000).toISOString(),
    ...overrides,
  }).prepareMessage();
  const signature = await signer.signMessage({ message });
  return { message, signature };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (err) {
    if (err instanceof SiweVerifyError) return err.code;
    throw err;
  }
}

describe('verifySiwe', () => {
  beforeEach(() => store.nonces.clear());

  it('accepts a valid signature and lowercases the address', async () => {
    const { message, signature } = await signed();
    await expect(verifySiwe(message, signature)).resolves.toEqual({
      address: account.address.toLowerCase(),
      chainId: 42161,
    });
  });

  it('rejects a replayed nonce', async () => {
    const { message, signature } = await signed();
    await verifySiwe(message, signature);
    expect(await code(verifySiwe(message, signature))).toBe('NonceConsumed');
  });

  it('maps a wrong-signer signature to SignatureInvalid instead of throwing a raw object', async () => {
    const { message, signature } = await signed({}, other);
    expect(await code(verifySiwe(message, signature))).toBe('SignatureInvalid');
  });

  it('maps a garbage signature to SignatureInvalid', async () => {
    const { message } = await signed();
    expect(await code(verifySiwe(message, `0x${'ab'.repeat(65)}`))).toBe('SignatureInvalid');
  });

  it('maps an expired message to Expired', async () => {
    const issued = new Date(Date.now() - 5 * 60_000);
    const { message, signature } = await signed({
      issuedAt: issued.toISOString(),
      expirationTime: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(await code(verifySiwe(message, signature))).toBe('Expired');
  });

  it('rejects a phishing domain before spending the nonce', async () => {
    const nonce = await issueNonce();
    const { message, signature } = await signed({ domain: 'evil.com' }, account, nonce);
    expect(await code(verifySiwe(message, signature))).toBe('DomainMismatch');
    expect(store.nonces.size).toBe(1);
  });

  it('rejects a message whose uri points at a foreign origin', async () => {
    const { message, signature } = await signed({ uri: 'https://evil.com' });
    expect(await code(verifySiwe(message, signature))).toBe('DomainMismatch');
  });

  it('rejects a challenge issued more than 10 minutes ago', async () => {
    const old = new Date(Date.now() - SIWE_MAX_AGE_MS - 60_000).toISOString();
    const { message, signature } = await signed({
      issuedAt: old,
      expirationTime: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(await code(verifySiwe(message, signature))).toBe('Expired');
  });

  it('rejects an unknown nonce', async () => {
    const { message, signature } = await signed({}, account, 'deadbeefdeadbeef');
    expect(await code(verifySiwe(message, signature))).toBe('NonceConsumed');
  });
});

describe('assertSiweMessageShape', () => {
  const allowed = new Set(['hypercoco.com']);
  const now = Date.UTC(2026, 11, 3, 12);
  const ok = {
    domain: 'hypercoco.com',
    uri: 'https://hypercoco.com',
    scheme: undefined,
    chainId: 42161,
    issuedAt: new Date(now).toISOString(),
  };
  const run = (patch: Partial<typeof ok>, production = true) =>
    assertSiweMessageShape({ ...ok, ...patch }, { allowedDomains: allowed, now, production });

  it('accepts a well-formed message', () => {
    expect(() => run({})).not.toThrow();
  });

  it('rejects non-https schemes in production only', () => {
    expect(() => run({ scheme: 'http' })).toThrow(/https/);
    expect(() => run({ scheme: 'http' }, false)).not.toThrow();
  });

  it('requires an HTTPS URI in production even when the optional SIWE scheme is absent', () => {
    expect(() => run({ uri: 'http://hypercoco.com' })).toThrow(/uri/);
    expect(() => run({ uri: 'http://hypercoco.com' }, false)).not.toThrow();
  });

  it('rejects bad chain ids and unparsable uris', () => {
    expect(() => run({ chainId: 0 })).toThrow(/chainId/);
    expect(() => run({ chainId: 1.5 })).toThrow(/chainId/);
    expect(() => run({ uri: 'not a url' })).toThrow(/uri/);
  });

  it('rejects far-future and missing issuedAt', () => {
    expect(() => run({ issuedAt: new Date(now + 10 * 60_000).toISOString() })).toThrow(/future/);
    expect(() => run({ issuedAt: '' })).toThrow(/issuedAt/);
  });
});
