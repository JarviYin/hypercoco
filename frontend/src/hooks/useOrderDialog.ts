import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useRouter } from 'vue-router'
import type { PerpItem } from '@/types'
import useAccount from './useAccount'
import useAuth from './useAuth'
import useI18n from './useI18n'
import useWallet from './useWallet'
import useTradingReadiness from './useTradingReadiness'

/**
 * One trading-entry gate for the market list and chart workspace. Keeping this
 * in one place prevents chart UI changes from bypassing funding, onboarding,
 * builder approval, or wallet checks.
 */
export default function useOrderDialog() {
  const selectedCoin = ref<PerpItem | null>(null)
  const { walletAddress } = useWallet()
  const { me, isAuthenticated } = useAuth()
  const { load: loadReadiness } = useTradingReadiness()
  const { summaryInfo } = useAccount()
  const { t } = useI18n()
  const router = useRouter()

  async function openOrderDialog(coin: PerpItem): Promise<void> {
    try {
      if (!isAuthenticated.value || !me.value || !walletAddress.value) {
        await router.push({
          path: '/login',
          query: { redirect: router.currentRoute.value.fullPath },
        })
        return
      }
      const readiness = await loadReadiness()
      if (readiness.address?.toLowerCase() !== walletAddress.value?.toLowerCase() ||
        !readiness.walletActionsEnabled || !readiness.canConfirm ||
        !readiness.permissions.agentApproved || !readiness.permissions.builderApproved) {
        await router.push('/onboard')
        return
      }
      if (summaryInfo.value.accountValue <= 0) {
        ElMessage.error(t('orderDepositFirst'))
        return
      }
      selectedCoin.value = coin
    } catch (cause) {
      ElMessage.error(cause instanceof Error ? cause.message : t('requestFailed'))
    }
  }

  function closeOrderDialog(): void {
    selectedCoin.value = null
  }

  return { selectedCoin, openOrderDialog, closeOrderDialog }
}
