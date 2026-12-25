import type { Eip1193ProviderLike } from './wallet-auth'

export async function verifyProviderAccountAndArbitrum(provider: Eip1193ProviderLike, expectedAddress: string): Promise<void> {
  const [accounts, chainId] = await Promise.all([
    provider.request({ method: 'eth_accounts' }) as Promise<unknown>,
    provider.request({ method: 'eth_chainId' }) as Promise<unknown>,
  ])
  const address = Array.isArray(accounts) ? String(accounts[0] ?? '').toLowerCase() : ''
  if (!address || address !== expectedAddress.toLowerCase()) throw new Error('Wallet account changed before signing')
  if (Number.parseInt(String(chainId), 16) !== 42161) throw new Error('Arbitrum One is required before signing')
}
