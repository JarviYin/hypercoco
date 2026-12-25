<template>
  <el-dialog :model-value="dialogVisible" :title="t('walletConnectWallet')" :width="dialogWidth" center @close="closeDialog">
    <div class="select-wallet">
      <template v-if="wallets.length > 0">
        <button v-for="wallet in wallets" :key="wallet.id" type="button" class="select-wallet-item" @click="selectWallet(wallet.id)">
          <span class="select-wallet-item-name">{{ wallet.name }}</span>
          <span class="select-wallet-item-icon"><img :src="wallet.icon" :alt="wallet.name" /></span>
        </button>
      </template>
      <div v-else class="select-wallet-empty">
        <p class="empty-title">{{ isZh ? '未检测到浏览器钱包扩展' : 'No browser wallet detected' }}</p>
        <p class="empty-desc">
          {{ isZh ? '请安装 MetaMask、Rabby、OKX 或其他支持 EIP-1193 / EIP-6963 的钱包扩展后重试。' : 'Please install MetaMask, Rabby, OKX, or any EIP-1193 / EIP-6963 browser wallet extension and reload.' }}
        </p>
      </div>
    </div>
  </el-dialog>
</template>

<script lang="ts" setup>
import { computed } from 'vue'
import { ElDialog } from 'element-plus'
import { use6963 } from '../hooks'
import { useMobile } from '../hooks/useMobile'
import useI18n from '../hooks/useI18n'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { dialogWidth } = useMobile()
const { wallets } = use6963()

defineProps<{ dialogVisible: boolean }>()
const emit = defineEmits<{ (e: 'update:dialogVisible', value: boolean): void; (e: 'selectWallet', walletId: string): void }>()

const closeDialog = () => emit('update:dialogVisible', false)
const selectWallet = (walletId: string) => {
  emit('selectWallet', walletId)
  closeDialog()
}
</script>

<style lang="scss" scoped>
.select-wallet { display: flex; flex-direction: column; gap: 8px; }
.select-wallet-item {
  width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px;
  background: var(--hc-surface-2); color: var(--hc-ink); border: 1px solid var(--hc-line); border-radius: var(--hc-radius);
  cursor: pointer; font-family: var(--hc-font-ui); transition: border-color 120ms ease, background-color 120ms ease;
  &:hover { border-color: var(--hc-accent); background: var(--hc-hover); }
}
.select-wallet-item-icon { width: 24px; height: 24px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; img { width: 22px; height: 22px; object-fit: contain; display: block; } }
.select-wallet-item-name { font-size: 14px; font-weight: 500; color: var(--hc-ink); }
.select-wallet-empty { display: flex; flex-direction: column; gap: 8px; padding: 16px; background: var(--hc-surface-2); border: 1px solid var(--hc-line); border-radius: var(--hc-radius); }
.empty-title { margin: 0; font-size: 14px; font-weight: 600; color: var(--hc-ink); }
.empty-desc { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--hc-muted); }
</style>
