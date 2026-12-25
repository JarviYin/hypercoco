import { ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { createGlobalState } from '@vueuse/core'
import use6963 from './use6963'
import useProvider from './useProvider'
import { usePersistentStorage } from './useStorage'
import i18n from '@/i18n'

const NETWORK_MAP: Record<string, string> = {
  '1': 'Ethereum Mainnet', '137': 'Polygon Mainnet', '56': 'BSC Mainnet',
  '43114': 'Avalanche C-Chain', '42161': 'Arbitrum One', '42170': 'Arbitrum Nova',
}

const useWallet = () => {
  const { selectedWalletId } = use6963()
  const walletAddress = usePersistentStorage('wallet-address', '')
  const balance = ref('0.0')
  const chainId = ref('')
  const networkName = ref('')
  const isConnecting = ref(false)

  const isConnected = computed(() => !!walletAddress.value)
  const shortAddress = computed(() => walletAddress.value ? `${walletAddress.value.slice(0, 6)}...${walletAddress.value.slice(-4)}` : '')

  let liveBound: { removeListener?: (e: string, h: (...a: any[]) => void) => void } | null = null
  const onLiveAccounts = (accs: string[]) => { walletAddress.value = accs?.[0] ?? '' }
  const onLiveChain = (cid: string) => { chainId.value = parseInt(cid, 16).toString(); networkName.value = NETWORK_MAP[chainId.value] || 'Unknown Network' }
  function bindLiveEvents(p: any) {
    if (liveBound === p) return
    liveBound?.removeListener?.('accountsChanged', onLiveAccounts)
    liveBound?.removeListener?.('chainChanged', onLiveChain)
    liveBound = p
    p?.on?.('accountsChanged', onLiveAccounts)
    p?.on?.('chainChanged', onLiveChain)
  }

  const connectWallet = async (walletId = '') => {
    const { getProvider } = useProvider()
    let provider: ReturnType<typeof getProvider>
    try { provider = getProvider(walletId) } catch { ElMessage.error(i18n.global.t('errNoProvider')); return false }
    if (!provider) { ElMessage.error(i18n.global.t('errNoProvider')); return false }
    try {
      isConnecting.value = true
      const accounts = await provider.request({ method: 'eth_requestAccounts' })
      if (accounts?.length) {
        walletAddress.value = accounts[0]
        bindLiveEvents(provider)
        selectedWalletId.value = walletId
        return true
      }
      ElMessage.warning(i18n.global.t('errNoWalletAddress'))
      return false
    } catch (error: any) {
      if (error.code === 4001) ElMessage.warning(i18n.global.t('errUserRejected'))
      else ElMessage.error(i18n.global.t('errConnectWalletFailed'))
      return false
    } finally {
      isConnecting.value = false
    }
  }

  const disconnectWallet = () => {
    bindLiveEvents(null)
    walletAddress.value = ''
    balance.value = '0.0'
    chainId.value = ''
    networkName.value = ''
    selectedWalletId.value = null
  }

  const copyAddress = async () => {
    try { await navigator.clipboard.writeText(walletAddress.value); ElMessage.success(i18n.global.t('msgAddressCopied')); return true }
    catch { ElMessage.error(i18n.global.t('errCopyAddressFailed')); return false }
  }

  const getNetworkInfo = async () => {
    try {
      const provider = useProvider().getProvider()
      if (!provider) { ElMessage.error(i18n.global.t('errNoProvider')); return false }
      const chainIdHex = await provider.request({ method: 'eth_chainId' })
      chainId.value = parseInt(chainIdHex, 16).toString()
      networkName.value = NETWORK_MAP[chainId.value] || 'Unknown Network'
      return true
    } catch { return false }
  }

  const switchToArbitrum = async () => {
    const provider = useProvider().getProvider()
    if (!provider) { ElMessage.error(i18n.global.t('errNoProvider')); return false }
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xa4b1' }] })
      await getNetworkInfo()
      ElMessage.success(i18n.global.t('msgSwitchedArbitrum'))
      return true
    } catch (error: any) {
      if (error.code === 4902) {
        try {
          await provider.request({
            method: 'wallet_addEthereumChain',
            params: [{ chainId: '0xa4b1', chainName: 'Arbitrum One', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://arbitrum.drpc.org'], blockExplorerUrls: ['https://arbiscan.io'] }],
          })
          await getNetworkInfo()
          ElMessage.success(i18n.global.t('msgAddedArbitrum'))
          return true
        } catch { ElMessage.error(i18n.global.t('errAddArbitrumFailed')); return false }
      }
      ElMessage.error(i18n.global.t('errSwitchNetworkFailed'))
      return false
    }
  }

  const checkIsArbitrum = async () => {
    await getNetworkInfo()
    if (Number(chainId.value) === 42161) return true
    await switchToArbitrum()
    await getNetworkInfo()
    return Number(chainId.value) === 42161
  }

  const checkProvider = async () => { try { return !!useProvider().getProvider() } catch { return false } }

  return { walletAddress, balance, chainId, networkName, isConnected, isConnecting, shortAddress, connectWallet, disconnectWallet, copyAddress, getNetworkInfo, switchToArbitrum, checkIsArbitrum, checkProvider }
}

export default createGlobalState(useWallet)
