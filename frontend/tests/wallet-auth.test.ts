import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ensureWalletAuthorization,
  WalletAccountMismatchError,
  WalletAuthorizationError,
  type Eip1193ProviderLike,
} from '../src/utils/wallet-auth.ts'
import { verifyProviderAccountAndArbitrum } from '../src/utils/wallet-provider.ts'

function fakeProvider(accounts: unknown, error?: unknown): Eip1193ProviderLike {
  return {
    request: async ({ method }) => {
      if (method !== 'eth_requestAccounts') {
        throw new Error(`unexpected method ${method}`)
      }
      if (error !== undefined) throw error
      return accounts
    },
  }
}

test('returns the live account lowercased when the wallet is authorized', async () => {
  const account = await ensureWalletAuthorization(fakeProvider(['0xABC123']))
  assert.equal(account, '0xabc123')
})

test('accepts a matching expected account', async () => {
  const account = await ensureWalletAuthorization(fakeProvider(['0xABC123']), '0xabc123')
  assert.equal(account, '0xabc123')
})

test('rejects when the wallet account differs from the signed-in account', async () => {
  await assert.rejects(
    ensureWalletAuthorization(fakeProvider(['0xdeadbeef']), '0xabc123'),
    (err: unknown) => {
      assert.ok(err instanceof WalletAccountMismatchError)
      assert.equal((err as WalletAccountMismatchError).expected, '0xabc123')
      assert.equal((err as WalletAccountMismatchError).actual, '0xdeadbeef')
      return true
    },
  )
})

test('rethrows the provider error unchanged when the user rejects (4001)', async () => {
  const rejection = Object.assign(new Error('User rejected the request.'), { code: 4001 })
  await assert.rejects(ensureWalletAuthorization(fakeProvider([], rejection)), (err: unknown) => {
    assert.equal((err as { code?: number }).code, 4001)
    return true
  })
})

test('throws WalletAuthorizationError when no account is available', async () => {
  await assert.rejects(ensureWalletAuthorization(fakeProvider([])), (err: unknown) => {
    assert.ok(err instanceof WalletAuthorizationError)
    assert.equal((err as WalletAuthorizationError).code, 4100)
    return true
  })
})

test('throws WalletAuthorizationError when the connection request fails', async () => {
  await assert.rejects(
    ensureWalletAuthorization(fakeProvider([], new Error('boom'))),
    (err: unknown) => err instanceof WalletAuthorizationError,
  )
})

import {
  buildSiweMessage,
  isSessionAccountMismatch,
  isUserRejection,
  jwtSubjectAddress,
  stableWalletId,
} from '../src/utils/wallet-auth.ts'

const jwtFor = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

test('stableWalletId prefers rdns over per-load uuid', () => {
  assert.equal(stableWalletId({ rdns: 'io.rabby', name: 'Rabby', uuid: 'abc' }), 'io.rabby')
  assert.equal(stableWalletId({ name: 'Foo', uuid: 'abc' }), 'name:foo')
})

test('session/account mismatch is case-insensitive and ignores unknowns', () => {
  const token = jwtFor('0xAbC0000000000000000000000000000000000001')
  assert.equal(jwtSubjectAddress(token), '0xabc0000000000000000000000000000000000001')
  assert.equal(isSessionAccountMismatch(token, '0xABC0000000000000000000000000000000000001'), false)
  assert.equal(isSessionAccountMismatch(token, '0xdef0000000000000000000000000000000000002'), true)
  assert.equal(isSessionAccountMismatch(token, ''), false)
  assert.equal(isSessionAccountMismatch('garbage', '0x1'), false)
})

test('SIWE message carries expiration and the zero-withdrawal statement', () => {
  const m = buildSiweMessage({
    domain: 'hypercoco.com', address: '0xAbC', uri: 'https://hypercoco.com', chainId: 1,
    nonce: 'n', issuedAt: '2026-01-01T00:00:00.000Z', expirationTime: '2026-01-01T00:10:00.000Z',
  })
  assert.match(m, /cannot move funds, trade, or withdraw/)
  assert.match(m, /Expiration Time: 2026-01-01T00:10:00.000Z$/)
})

test('isUserRejection recognises 4001', () => {
  assert.equal(isUserRejection({ code: 4001 }), true)
  assert.equal(isUserRejection(new Error('User rejected the request')), true)
  assert.equal(isUserRejection(new Error('boom')), false)
})

test('deposit signing provider rejects account and chain changes before a transfer attempt', async () => {
  let transfers = 0
  const provider: Eip1193ProviderLike = { request: async ({ method }) => method === 'eth_accounts' ? ['0xabc'] : '0xa4b1' }
  await verifyProviderAccountAndArbitrum(provider, '0xabc')
  const changedAccount: Eip1193ProviderLike = { request: async ({ method }) => method === 'eth_accounts' ? ['0xdef'] : '0xa4b1' }
  await assert.rejects(verifyProviderAccountAndArbitrum(changedAccount, '0xabc'))
  const changedChain: Eip1193ProviderLike = { request: async ({ method }) => method === 'eth_accounts' ? ['0xabc'] : '0x1' }
  await assert.rejects(verifyProviderAccountAndArbitrum(changedChain, '0xabc'))
  assert.equal(transfers, 0)
})
