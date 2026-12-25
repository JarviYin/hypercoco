import { verifyProviderAccountAndArbitrum } from '@/utils/wallet-provider'
import { ref } from 'vue'
import { createGlobalState } from '@vueuse/core'
import useApi from './useApi'
import useAuth from './useAuth'
import useProvider from './useProvider'
import useWallet from './useWallet'
import useTradingReadiness from './useTradingReadiness'
import { ensureWalletAuthorization } from '@/utils/wallet-auth'

interface AgentWalletResponse {
  agentAddress: string
  typedData: {
    domain: Record<string, unknown>
    types: Record<string, Array<{ name: string; type: string }>>
    primaryType: string
    message: Record<string, unknown>
  }
}

interface BuilderFeeResponse {
  builderAddress: string
  feeBps?: number
  maxFeeRate?: string
  typedData: AgentWalletResponse['typedData']
}


const EIP712_DOMAIN_TYPE = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
]

async function signHlTypedData(expected: string, typedData: AgentWalletResponse['typedData']): Promise<string> {
  const { getProvider } = useProvider()
  const { walletAddress, checkIsArbitrum } = useWallet()
  const { me } = useAuth()
  const provider = getProvider()
  const liveAccount = await ensureWalletAuthorization(provider, me.value?.address ?? undefined)
  walletAddress.value = liveAccount
  if (!(await checkIsArbitrum())) {
    throw new Error('Please switch to Arbitrum network')
  }
  if (liveAccount.toLowerCase() !== expected || getProvider() !== provider ||
      typedData.domain.chainId !== 42161 || typedData.message.hyperliquidChain !== 'Mainnet') {
    throw new Error('Wallet account or network changed')
  }
  await verifyProviderAccountAndArbitrum(provider, expected)
  const payload = JSON.stringify({
    domain: typedData.domain,
    types: { EIP712Domain: EIP712_DOMAIN_TYPE, ...typedData.types },
    primaryType: typedData.primaryType,
    message: typedData.message,
  })
  return (await provider.request({ method: 'eth_signTypedData_v4', params: [liveAccount, payload] })) as string
}

export const useOnboardState = createGlobalState(() => ({
  step: ref<'idle' | 'agent' | 'agent_signing' | 'builder' | 'builder_signing' | 'done'>('idle'),
  agentAddress: ref<string | null>(null),
  error: ref<string | null>(null),
}))

export default function useOnboard() {
  const { api } = useApi()
  const { refreshMe } = useAuth()
  const { assertSessionAccount, assertWalletActionsReady } = useTradingReadiness()
  const { step, agentAddress, error } = useOnboardState()

  async function activateAgentWallet(): Promise<void> {
    error.value = null
    step.value = 'agent'
    try {
      await assertWalletActionsReady()
      const account = assertSessionAccount()
      const opts = { headers: { 'X-HyperCoco-Account': account } }
      const res = await api.post<AgentWalletResponse>('/api/onboarding/agent-wallet', {}, opts)
      agentAddress.value = res.agentAddress
      step.value = 'agent_signing'
      const signature = await signHlTypedData(account, res.typedData)
      await api.post('/api/onboarding/agent-wallet/confirm', { action: res.typedData.message, signature }, opts)
      await refreshMe()
    } catch (e) {
      error.value = (e as Error).message
      step.value = 'idle'
      throw e
    }
  }

  async function approveBuilderFee(maxFeeBps: number): Promise<void> {
    error.value = null
    step.value = 'builder'
    try {
      await assertWalletActionsReady()
      const account = assertSessionAccount()
      const opts = { headers: { 'X-HyperCoco-Account': account } }
      const res = await api.post<BuilderFeeResponse>('/api/onboarding/builder-fee', {}, opts)
      if (res.feeBps !== maxFeeBps || res.typedData.message.maxFeeRate !== `${maxFeeBps / 100}%`) {
        throw new Error('Builder fee cap changed. Refresh and review the new cap.')
      }
      step.value = 'builder_signing'
      const signature = await signHlTypedData(account, res.typedData)
      await api.post('/api/onboarding/builder-fee/confirm', {
        action: res.typedData.message,
        signature,
        maxFeeBps,
      }, opts)
      await refreshMe()
      step.value = 'done'
    } catch (e) {
      error.value = (e as Error).message
      step.value = 'idle'
      throw e
    }
  }

  return { step, agentAddress, error, activateAgentWallet, approveBuilderFee }
}
