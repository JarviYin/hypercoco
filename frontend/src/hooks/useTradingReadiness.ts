import useApi from './useApi'
import useAuth from './useAuth'
import useWallet from './useWallet'

export interface TradingReadiness {
  address: string
  funded: boolean
  permissions: { agentApproved: boolean; builderApproved: boolean }
  agentAuthIssue?: 'EXPIRED' | 'MISSING'
  execution: { network: 'mainnet' | 'testnet'; executorEnabled: boolean }
  walletActionsEnabled: boolean
  builderFeeBps: number
  effectiveBuilderFeeBps: number
  canConfirm: boolean
}

/**
 * Guard browser-wallet writes independently from backend agent mutations.
 * A backend API must confirm a live mainnet executor before the UI asks a
 * wallet to deposit, withdraw, or move collateral between HL accounts.
 */
export default function useTradingReadiness() {
  const { api } = useApi()
  const { me } = useAuth()
  const { walletAddress, checkIsArbitrum, verifyActiveWallet } = useWallet()

  const assertSessionAccount = (): string => {
    const live = walletAddress.value?.toLowerCase()
    const signedIn = me.value?.address?.toLowerCase()
    if (!live || !signedIn || live !== signedIn) {
      throw new Error('钱包账户已切换，请重新登录后再操作。')
    }
    return live
  }

  const load = async (): Promise<TradingReadiness> =>
    api.get<TradingReadiness>('/api/onboarding/readiness')

  const assertWalletActionsReady = async (): Promise<TradingReadiness> => {
    const account = assertSessionAccount()
    const readiness = await load()
    if (!readiness.address || readiness.address.toLowerCase() !== account) {
      throw new Error('账户状态已过期，请重新登录后再操作。')
    }
    // A wallet switch can occur while the readiness request is in flight.
    if (assertSessionAccount() !== account) {
      throw new Error('钱包账户已切换，请重新登录后再操作。')
    }
    if (!readiness.walletActionsEnabled || !readiness.execution.executorEnabled || readiness.execution.network !== 'mainnet') {
      throw new Error('当前环境未启用真实钱包操作。')
    }
    if (!(await checkIsArbitrum())) {
      throw new Error('请切换到 Arbitrum One 后再操作。')
    }
    await verifyActiveWallet()
    return readiness
  }

  return { load, assertSessionAccount, assertWalletActionsReady }
}
