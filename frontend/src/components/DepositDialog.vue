<template>
  <ElDialog :model-value="modelValue" :title="t('depositTitle')" :width="dialogWidth" center @close="emit('update:modelValue', false)">
    <div class="deposit-body">
      <div class="balance-row">
        <span class="balance-label">{{ t('depositArbitrumBalance') }}</span>
        <span class="balance-value mono tnum">{{ arbitrumUSDCBalance }} USDC</span>
      </div>
      <div v-if="showGasRow" class="balance-row">
        <span class="balance-label">{{ t('depositGasBalance') }}</span>
        <span class="balance-value mono tnum">{{ arbitrumEthBalance.toFixed(5) }} ETH</span>
      </div>
      <p v-if="gasBlocked" class="deposit-gas-warn">
        <span class="warn-dot" aria-hidden="true" />
        <span>{{ t('depositGasWarn') }}</span>
      </p>

      <button type="button" class="please-deposit" @click="showDepositAddress = !showDepositAddress">
        {{ t('depositPleaseDeposit') }}
      </button>

      <div v-if="showDepositAddress" class="deposit-address-container">
        <div v-if="qrCodeUrl" class="qr-code-container">
          <img :src="qrCodeUrl" alt="Deposit Address QR Code" class="qr-code-image" />
        </div>
        <div class="deposit-address-info">
          <div class="deposit-address-label">
            <span>{{ t('depositDepositAddress') }}</span>
            <el-icon class="copy-icon" @click="copyAddress"><CopyDocument /></el-icon>
          </div>
          <div class="deposit-address-value mono">{{ walletAddress || t('depositNotConnected') }}</div>
        </div>
        <p class="deposit-gas-hint">{{ t('depositGasHint') }}</p>
      </div>

      <div class="deposit-amount-container">
        <div class="deposit-amount-info">
          <span>{{ t('depositDepositAmount') }}</span>
          <span class="deposit-min"> ({{ t('depositMinAmount') }})</span>
        </div>
        <ElInput v-model="depositAmount" :placeholder="t('enterAmount')" class="deposit-amount-input" />
      </div>

      <p class="deposit-safety-note">{{ t('depositSafetyNote') }}</p>

      <ElButton type="primary" :loading="isDepositLoading" :disabled="gasBlocked" class="deposit-amount-button" @click="handleDeposit">
        {{ t('depositDeposit') }}
      </ElButton>
    </div>
  </ElDialog>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { ElButton, ElDialog, ElInput, ElMessage } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import QRCode from 'qrcode'
import { useDeposit, useMobile } from '@/hooks'
import { checkAmount, checkIsRejected } from '@/utils/check'
import useArbitrumUsdc from '@/hooks/useArbitrumUsdc'
import useWallet from '@/hooks/useWallet'
import useI18n from '@/hooks/useI18n'

const { t } = useI18n()
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>()

const { deposit } = useDeposit()
const { dialogWidth } = useMobile()
const { arbitrumUSDCBalance, arbitrumEthBalance, getArbitrumUsdcBalance } = useArbitrumUsdc()
const { walletAddress } = useWallet()

const depositAmount = ref(5)
const isDepositLoading = ref(false)
const showDepositAddress = ref(false)
const qrCodeUrl = ref('')

const gasInsufficient = computed(() => arbitrumEthBalance.value < 0.0001)
const gasBlocked = computed(() => arbitrumUSDCBalance.value > 0 && gasInsufficient.value)
const showGasRow = computed(() => showDepositAddress.value || gasBlocked.value)

const copyAddress = () => {
  navigator.clipboard.writeText(walletAddress.value)
  ElMessage.success(t('depositCopied'))
}

watch(() => props.modelValue, (v) => { if (v) getArbitrumUsdcBalance() }, { immediate: true })
watch(() => walletAddress.value, async (address) => {
  if (!address) { qrCodeUrl.value = ''; return }
  try {
    qrCodeUrl.value = await QRCode.toDataURL(address, { width: 200, margin: 2, color: { dark: '#000000', light: '#FFFFFF' } })
  } catch {
    qrCodeUrl.value = ''
  }
}, { immediate: true })

let balanceTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => { balanceTimer = setInterval(() => { if (props.modelValue) getArbitrumUsdcBalance() }, 5000) })
onUnmounted(() => { if (balanceTimer) clearInterval(balanceTimer) })

const handleDeposit = async () => {
  try {
    checkAmount(depositAmount.value)
    if (depositAmount.value < 5) return void ElMessage.error(t('depositMinError'))
    if (depositAmount.value > arbitrumUSDCBalance.value) return void ElMessage.error(t('depositToArbitrumFirst'))
    if (gasInsufficient.value) return void ElMessage.error(t('depositNeedGasError'))
    isDepositLoading.value = true
    await deposit(depositAmount.value)
    ElMessage.success(t('depositSuccess'))
    emit('update:modelValue', false)
  } catch (error) {
    if (checkIsRejected(error)) ElMessage.error(t('userRejected'))
    else {
      const raw = (error as any)?.message ?? (typeof error === 'string' ? error : '')
      if (typeof raw === 'string' && raw.includes('transfer amount exceeds balance')) ElMessage.error(t('depositExceedsBalance'))
      else if (typeof raw === 'string' && /insufficient funds/i.test(raw)) ElMessage.error(t('depositNeedGasError'))
      else ElMessage.error((error as any)?.data?.message || (error as Error).message || t('depositFailed'))
    }
  } finally {
    isDepositLoading.value = false
  }
}
</script>

<style lang="scss" scoped>
.deposit-body { font-family: var(--hc-font-ui); color: var(--hc-ink); }
.mono { font-family: var(--hc-font-mono); }
.tnum { font-variant-numeric: tabular-nums; }
.balance-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--hc-line); font-size: 13px; }
.balance-label { color: var(--hc-muted); }
.balance-value { color: var(--hc-ink); font-weight: 600; }
.deposit-gas-warn { display: flex; align-items: flex-start; gap: 8px; margin: 10px 0 0; padding: 8px 10px; border: 1px solid var(--hc-warn); border-radius: var(--hc-radius, 3px); background: var(--hc-warn-soft); font-size: 12.5px; font-weight: 500; line-height: 1.5; color: var(--hc-warn); }
.warn-dot { width: 6px; height: 6px; margin-top: 6px; border-radius: 50%; background: var(--hc-warn); flex-shrink: 0; }
.please-deposit { display: inline-block; margin-top: 12px; padding: 0; border: 0; background: transparent; color: var(--hc-accent); font-family: var(--hc-font-ui); font-size: 12.5px; font-weight: 500; text-align: left; cursor: pointer; &:hover { text-decoration: underline; } }
.deposit-address-container { margin-top: 12px; padding: 14px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); display: flex; flex-direction: column; align-items: center; gap: 12px; }
.deposit-address-info { display: flex; flex-direction: column; gap: 6px; align-items: center; font-size: 13px; }
.deposit-address-label { display: flex; align-items: center; gap: 6px; color: var(--hc-muted); }
.copy-icon { cursor: pointer; color: var(--hc-accent); }
.deposit-address-value { font-size: 12px; word-break: break-all; text-align: center; color: var(--hc-ink); }
.deposit-gas-hint { margin: 0; font-size: 12px; line-height: 1.5; text-align: center; color: var(--hc-muted); }
.qr-code-container { display: flex; justify-content: center; padding: 6px; background: #fff; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); }
.qr-code-image { width: 148px; height: 148px; display: block; }
.deposit-amount-container { margin: 18px 0 14px; font-size: 13px; display: flex; flex-direction: column; gap: 8px; }
.deposit-amount-info { color: var(--hc-muted); }
.deposit-min { color: var(--hc-accent); }
.deposit-safety-note { margin: 0 0 16px; font-size: 12px; line-height: 1.5; color: var(--hc-muted); }
.deposit-amount-button { width: 100%; }
</style>
