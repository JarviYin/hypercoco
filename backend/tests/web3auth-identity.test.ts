import { createECDH, generateKeyPairSync, sign } from 'node:crypto';
import type { Hex } from 'viem';
import { publicKeyToAddress } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import {
  type EmbeddedIdentityVerifyError,
  type Web3AuthJwk,
  verifyEmbeddedIdentity,
} from '../src/auth/web3auth-identity.js';

const CLIENT_ID = 'hypercoco-web3auth-client';
const NOW_MS = Date.parse('2026-07-21T08:00:00.000Z');
const LEGACY_ISSUER = 'https://api-auth.web3auth.io';
const CURRENT_ISSUER = 'web3auth.io';
const LEGACY_JWKS_URL = 'https://api-auth.web3auth.io/jwks';
const CURRENT_JWKS_URL = 'https://api.web3auth.io/citadel-service/.well-known/jwks.json';

function fixture() {
  const jwtPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicJwk = jwtPair.publicKey.export({ format: 'jwk' }) as Web3AuthJwk;
  publicJwk.kid = 'test-key';
  publicJwk.alg = 'ES256';
  publicJwk.use = 'sig';

  const wallet = createECDH('secp256k1');
  wallet.generateKeys();
  const uncompressed = wallet.getPublicKey(undefined, 'uncompressed');
  const compressed = wallet.getPublicKey(undefined, 'compressed').toString('hex');
  const appPubKey = uncompressed.subarray(1).toString('hex');
  const address = publicKeyToAddress(`0x${uncompressed.toString('hex')}` as Hex).toLowerCase();

  function token(overrides: Record<string, unknown> = {}): string {
    const header = Buffer.from(
      JSON.stringify({ alg: 'ES256', kid: 'test-key', typ: 'JWT' }),
    ).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: LEGACY_ISSUER,
        aud: CLIENT_ID,
        iat: Math.floor(NOW_MS / 1000) - 30,
        exp: Math.floor(NOW_MS / 1000) + 3600,
        userId: 'researcher@example.com',
        authConnection: 'web3auth',
        wallets: [
          {
            type: 'web3auth_app_key',
            curve: 'secp256k1',
            public_key: compressed,
          },
        ],
        ...overrides,
      }),
    ).toString('base64url');
    const signature = sign('sha256', Buffer.from(`${header}.${payload}`), {
      key: jwtPair.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    return `${header}.${payload}.${signature}`;
  }

  return { publicJwk, appPubKey, address, token };
}

describe('Embedded Wallets identity verification', () => {
  it('verifies issuer, audience, ES256 signature, app key and EVM address without SIWE', async () => {
    const value = fixture();
    const identity = await verifyEmbeddedIdentity(
      {
        idToken: value.token(),
        appPubKey: value.appPubKey,
        address: value.address,
      },
      {
        clientId: CLIENT_ID,
        nowMs: NOW_MS,
        jwks: [value.publicJwk],
      },
    );

    expect(identity.address).toBe(value.address);
    expect(identity.userId).toBe('researcher@example.com');
    expect(identity.authConnection).toBe('web3auth');
  });

  it('accepts the current Web3Auth v11 Citadel issuer with the same strict wallet binding', async () => {
    const value = fixture();
    const identity = await verifyEmbeddedIdentity(
      {
        idToken: value.token({ iss: CURRENT_ISSUER }),
        appPubKey: value.appPubKey,
        address: value.address,
      },
      {
        clientId: CLIENT_ID,
        nowMs: NOW_MS,
        jwks: [value.publicJwk],
      },
    );

    expect(identity.address).toBe(value.address);
    expect(identity.userId).toBe('researcher@example.com');
  });

  it('rejects an issuer outside the exact legacy and v11 allowlist', async () => {
    const value = fixture();
    await expect(
      verifyEmbeddedIdentity(
        {
          idToken: value.token({ iss: 'https://attacker.example' }),
          appPubKey: value.appPubKey,
          address: value.address,
        },
        {
          clientId: CLIENT_ID,
          nowMs: NOW_MS,
          jwks: [value.publicJwk],
        },
      ),
    ).rejects.toMatchObject<Partial<EmbeddedIdentityVerifyError>>({
      code: 'IdentityIssuerMismatch',
    });
  });

  it('selects the fixed JWKS URL associated with each supported issuer', async () => {
    const value = fixture();
    const requestedUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      return new Response(JSON.stringify({ keys: [value.publicJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    for (const issuer of [LEGACY_ISSUER, CURRENT_ISSUER]) {
      await verifyEmbeddedIdentity(
        {
          idToken: value.token({ iss: issuer }),
          appPubKey: value.appPubKey,
          address: value.address,
        },
        { clientId: CLIENT_ID, nowMs: NOW_MS, fetchImpl },
      );
    }

    expect(requestedUrls).toEqual([LEGACY_JWKS_URL, CURRENT_JWKS_URL]);
  });

  it('rejects a token issued for another Web3Auth project', async () => {
    const value = fixture();
    await expect(
      verifyEmbeddedIdentity(
        {
          idToken: value.token({ aud: 'attacker-project' }),
          appPubKey: value.appPubKey,
          address: value.address,
        },
        {
          clientId: CLIENT_ID,
          nowMs: NOW_MS,
          jwks: [value.publicJwk],
        },
      ),
    ).rejects.toMatchObject<Partial<EmbeddedIdentityVerifyError>>({
      code: 'IdentityAudienceMismatch',
    });
  });

  it('rejects expired tokens and address substitution', async () => {
    const value = fixture();
    await expect(
      verifyEmbeddedIdentity(
        {
          idToken: value.token({ exp: Math.floor(NOW_MS / 1000) - 1 }),
          appPubKey: value.appPubKey,
          address: value.address,
        },
        {
          clientId: CLIENT_ID,
          nowMs: NOW_MS,
          jwks: [value.publicJwk],
        },
      ),
    ).rejects.toMatchObject<Partial<EmbeddedIdentityVerifyError>>({
      code: 'IdentityTokenExpired',
    });

    await expect(
      verifyEmbeddedIdentity(
        {
          idToken: value.token(),
          appPubKey: value.appPubKey,
          address: `0x${'11'.repeat(20)}`,
        },
        {
          clientId: CLIENT_ID,
          nowMs: NOW_MS,
          jwks: [value.publicJwk],
        },
      ),
    ).rejects.toMatchObject<Partial<EmbeddedIdentityVerifyError>>({
      code: 'IdentityWalletBindingMismatch',
    });
  });
});
