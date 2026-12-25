import use6963 from './use6963'
import { createGlobalState } from '@vueuse/core'
import i18n from '@/i18n'

const useProvider = createGlobalState(() => {
  const { getProviderForWalletId, selectedWalletId } = use6963()

  // biome-ignore lint/suspicious/noExplicitAny: EIP-1193 provider
  const getProvider = (walletId?: string): any => {
    const chosen = walletId || selectedWalletId.value
    if (chosen) {
      const p = getProviderForWalletId(chosen)
      if (p) return p
      window.dispatchEvent(new Event('eip6963:requestProvider'))
      throw new Error(i18n.global.t('errNoProvider'))
    }
    // biome-ignore lint/suspicious/noExplicitAny: injected legacy wallet
    const legacy = (window as any).ethereum
    if (legacy) return legacy
    throw new Error('No provider found')
  }

  return { getProviderForWalletId, selectedWalletId, getProvider }
})

export default useProvider
