<template>
  <div class="account-strip">
    <div class="account-info">
      <div class="account-metrics">
        <div class="metric metric--primary">
          <span class="metric-label">{{ t('accountValue') }}</span>
          <TickNumber class="metric-value metric-value--lg" :value="summaryInfo.accountValue" :formatted="`$${summaryInfo.accountValue.toFixed(2)}`" />
        </div>
        <div class="metric"><span class="metric-label">{{ t('availableMargin') }}</span><span class="metric-value mono tnum">${{ summaryInfo.availableMargin.toFixed(2) }}</span></div>
        <div class="metric"><span class="metric-label">{{ t('withdrawable') }}</span><span class="metric-value mono tnum">${{ summaryInfo.withdrawable.toFixed(2) }}</span></div>
        <div v-if="positionCount > 0" class="metric">
          <span class="metric-label">{{ t('openPositions') }}</span>
          <span class="metric-value mono tnum">{{ positionCount }} <TickNumber class="metric-pnl" :class="unrealizedPnl >= 0 ? 'up' : 'down'" :value="unrealizedPnl" :formatted="fmtCompactUsd(unrealizedPnl, { signed: true })" /></span>
        </div>
        <div v-if="stockAccountValue > 0" class="metric"><span class="metric-label">{{ t('stockAccount') }}</span><span class="metric-value mono tnum">${{ stockAccountValue.toFixed(2) }}</span></div>
        <div v-if="vaultTotalEquity > 0" class="metric"><span class="metric-label">{{ t('vaultAccount') }}</span><span class="metric-value mono tnum">${{ vaultTotalEquity.toFixed(2) }}</span></div>
      </div>
      <div class="account-actions">
        <button type="button" class="btn-primary" @click="depositModalVisible = true">{{ t('deposit') }}</button>
        <button type="button" class="btn-outline" @click="withdrawAmount = 0; withdrawModalVisible = true">{{ t('withdraw') }}</button>
        <button type="button" class="btn-ghost" @click="fundsHistoryVisible = true">{{ t('fundsHistory') }}</button>
      </div>
    </div>

    <ElDialog v-model="withdrawModalVisible" :title="t('withdraw')" :width="dialogWidth" center>
      <div class="withdraw-amount-container">
        <div class="withdraw-amount-info-container g-flex-between">
          <div class="withdraw-amount-info"><span>{{ t('withdrawable') }}:</span><span class="withdraw-amount-info-value mono tnum">{{ withdrawableDisplay }} USDC</span></div>
          <ElButton link @click="withdrawAmount = Math.floor(summaryInfo.withdrawable * 100) / 100">{{ t('max') }}</ElButton>
        </div>
        <ElInput v-model="withdrawAmount" :placeholder="t('enterAmount')" />
        <p v-if="needsBridge" class="withdraw-bridge-hint">{{ t('withdrawBridgeHint') }}</p>
      </div>
      <ElButton type="primary" :loading="isWithdrawLoading" class="withdraw-amount-button" @click="handleWithdraw">{{ t('withdraw') }}</ElButton>
    </ElDialog>

    <DepositDialog v-model="depositModalVisible" />
    <FundsHistoryDialog v-model="fundsHistoryVisible" />
  </div>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElButton, ElDialog, ElInput, ElMessage } from 'element-plus'
import { useAccount, useWithdraw, useMobile } from '@/hooks'
import { checkAmount, checkIsRejected } from '@/utils/check'
import useWallet from '@/hooks/useWallet'
import DepositDialog from './DepositDialog.vue'
import FundsHistoryDialog from './FundsHistoryDialog.vue'
import useI18n from '../hooks/useI18n'
import TickNumber from '@/components/Terminal/TickNumber.vue'
import { fmtCompactUsd } from '@/utils/format'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { walletAddress } = useWallet()
const { summaryInfo, getClearinghouseState, perpWithdrawable, positionCount, unrealizedPnl, stockAccountValue, vaultTotalEquity } = useAccount()
const { withdraw } = useWithdraw()
const { dialogWidth } = useMobile()

const depositModalVisible = ref(false)
const fundsHistoryVisible = ref(false)
const withdrawModalVisible = ref(false)
const withdrawAmount = ref(0)
const isWithdrawLoading = ref(false)

watch(() => [route.query.action, walletAddress.value] as const, ([action, addr]) => {
  if (action === 'deposit' && addr) {
    depositModalVisible.value = true
    const nextQuery = { ...route.query }
    delete nextQuery.action
    void router.replace({ query: nextQuery })
  }
}, { immediate: true })

const withdrawableDisplay = computed(() => (Math.floor(summaryInfo.value.withdrawable * 100) / 100).toFixed(2))
const needsBridge = computed(() => Number(withdrawAmount.value) > perpWithdrawable.value)

const handleWithdraw = async () => {
  try {
    checkAmount(withdrawAmount.value)
    if (withdrawAmount.value > summaryInfo.value.withdrawable) return void ElMessage.error(t('withdrawExceeds'))
    isWithdrawLoading.value = true
    await withdraw(withdrawAmount.value)
    withdrawModalVisible.value = false
    ElMessage.success(t('withdrawSuccess'))
    await getClearinghouseState()
    setTimeout(() => getClearinghouseState(), 1000)
  } catch (error) {
    ElMessage.error(checkIsRejected(error) ? t('withdrawRejected') : (error as Error).message || t('withdrawFailed'))
  } finally {
    isWithdrawLoading.value = false
  }
}
</script>

<style lang="scss" scoped>
.account-strip { width: 100%; font-family: var(--hc-font-ui); }
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.account-info { display: flex; align-items: stretch; justify-content: space-between; gap: 16px; flex-wrap: wrap; width: 100%; }
.account-metrics { display: flex; flex-wrap: wrap; align-items: stretch; flex: 1; min-width: 0; }
.metric { display: flex; flex-direction: column; justify-content: center; gap: 4px; padding: 12px 18px 12px 0; margin-right: 18px; border-right: 1px solid var(--hc-line); min-width: 120px; &:last-child { border-right: 0; margin-right: 0; } &--primary { min-width: 156px; } }
.metric-label { font-size: 11.5px; color: var(--hc-faint); font-weight: 500; }
.metric-value { font-size: 16px; font-weight: 600; color: var(--hc-ink); white-space: nowrap; &--lg { font-size: 18px; font-weight: 700; } }
.metric-pnl { font-size: 12.5px; margin-left: 5px; font-weight: 600; &.up { color: var(--hc-up); } &.down { color: var(--hc-down); } }
.account-actions { display: flex; align-items: center; gap: 8px; padding: 10px 0; flex-shrink: 0; flex-wrap: wrap; }
.btn-primary { height: 32px; padding: 0 14px; border: 0; border-radius: var(--hc-radius, 3px); background: var(--hc-accent); color: var(--hc-accent-ink); font-size: 12.5px; font-weight: 600; cursor: pointer; &:hover { background: var(--hc-accent-hover); } }
.btn-outline { height: 32px; padding: 0 13px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-accent); font-size: 12.5px; font-weight: 600; cursor: pointer; &:hover { background: var(--hc-accent); border-color: var(--hc-accent); color: var(--hc-accent-ink); } }
.btn-ghost { height: 32px; padding: 0 12px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-muted); font-size: 12.5px; font-weight: 500; cursor: pointer; &:hover { color: var(--hc-ink); border-color: var(--hc-line-strong); } }
.withdraw-amount-container { margin: 12px 0 20px; font-size: 13.5px; }
.withdraw-amount-info-container { margin-bottom: 10px; }
.withdraw-amount-info { display: flex; font-size: 13px; gap: 8px; align-items: center; color: var(--hc-muted); }
.withdraw-amount-info-value { color: var(--hc-accent); font-weight: 600; }
.withdraw-bridge-hint { margin-top: 10px; font-size: 12px; line-height: 1.5; color: var(--hc-warn); background: var(--hc-warn-soft); border: 1px solid var(--hc-warn); border-radius: var(--hc-radius, 3px); padding: 7px 10px; }
.withdraw-amount-button { width: 100%; }
@media (max-width: 900px) { .account-metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; } .metric { margin-right: 0; padding: 10px 12px 10px 0; border-right: 0; border-bottom: 1px solid var(--hc-line); min-width: 0; &:nth-child(even) { padding-left: 12px; padding-right: 0; border-left: 1px solid var(--hc-line); } } .account-actions { width: 100%; padding: 10px 0 12px; } }
</style>
