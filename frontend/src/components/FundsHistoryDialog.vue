<template>
  <ElDialog v-model="visible" :title="t('fundsHistory')" :width="dialogWidth" center>
    <div v-loading="loading" class="fh-list">
      <div v-if="!loading && loadError" class="fh-error">
        <span>{{ t('fundsHistoryError') }}</span>
        <button type="button" class="fh-retry" @click="load">{{ t('fundsHistoryRetry') }}</button>
      </div>
      <div v-else-if="!loading && rows.length === 0" class="fh-empty">{{ t('fundsHistoryEmpty') }}</div>
      <div v-for="r in rows" :key="r.key" class="fh-row">
        <div class="fh-main">
          <span class="fh-type"><span class="fh-dot" :class="r.cls" aria-hidden="true" /><span>{{ r.label }}</span></span>
          <span class="fh-amount mono tnum" :class="r.cls">{{ r.amountText }}</span>
        </div>
        <div class="fh-sub">
          <span class="mono tnum">{{ r.timeText }}</span>
          <span v-if="r.counterparty" class="mono">{{ r.cpLabel }} {{ r.counterparty }}</span>
          <a v-if="r.hash" class="fh-tx mono" :href="`https://app.hyperliquid.xyz/explorer/tx/${r.hash}`" target="_blank" rel="noopener noreferrer">tx ↗</a>
        </div>
      </div>
    </div>
  </ElDialog>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { ElDialog } from 'element-plus'
import useClient from '@/hooks/useClient'
import useWallet from '@/hooks/useWallet'
import { useMobile } from '@/hooks'
import useI18n from '@/hooks/useI18n'
import { isValidEvmAddress, withHlRetry } from '@/utils/hlRetry'

const visible = defineModel<boolean>({ default: false })
const { t, locale } = useI18n()
const { dialogWidth } = useMobile()
const { infoClient } = useClient()
const { walletAddress } = useWallet()

const loading = ref(false)
const loadError = ref(false)

interface LedgerUpdate {
  time: number; hash: string
  delta: { type: string; usdc?: string; amount?: string; token?: string; user?: string; destination?: string; toPerp?: boolean; netWithdrawnUsd?: string }
}
interface Row { key: string; label: string; amountText: string; cls: 'pos' | 'neg' | 'neutral'; timeText: string; counterparty: string; cpLabel: string; hash: string }

const updates = ref<LedgerUpdate[]>([])
const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '')
const fmtTime = (ms: number) => new Intl.DateTimeFormat(locale.value || 'en', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))
const fmtAmt = (n: number) => Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 })

const rows = computed<Row[]>(() => {
  const me = (walletAddress.value || '').toLowerCase()
  const out: Row[] = []
  for (const u of [...updates.value].sort((a, b) => b.time - a.time)) {
    const d = u.delta
    if (d.type === 'liquidation') continue
    const amt = Number(d.usdc ?? d.amount ?? d.netWithdrawnUsd ?? 0) || 0
    const token = d.usdc != null || d.netWithdrawnUsd != null ? 'USDC' : (d.token ?? 'USDC').split(':')[0]
    const incoming = (d.destination ?? '').toLowerCase() === me
    let label = t('fhOther'), cls: Row['cls'] = 'neutral', sign = '', counterparty = '', cpLabel = ''
    if (d.type === 'deposit') { label = t('fhDeposit'); cls = 'pos'; sign = '+' }
    else if (d.type === 'withdraw') { label = t('fhWithdraw'); cls = 'neg'; sign = '−' }
    else if (['send', 'spotTransfer', 'internalTransfer'].includes(d.type)) {
      label = incoming ? t('fhTransferIn') : t('fhTransferOut'); cls = incoming ? 'pos' : 'neg'; sign = incoming ? '+' : '−'
      counterparty = incoming ? short(d.user) : short(d.destination); cpLabel = incoming ? t('fhFrom') : t('fhTo')
    } else if (d.type === 'accountClassTransfer') label = `${t('fhInternal')} ${d.toPerp ? t('fhSpotToPerp') : t('fhPerpToSpot')}`
    else if (d.type === 'subAccountTransfer') label = t('fhSubAcct')
    else if (d.type === 'cStakingTransfer') label = t('fhStaking')
    else if (d.type === 'vaultDeposit') { label = t('fhVaultDeposit'); cls = 'neg'; sign = '−' }
    else if (d.type === 'vaultWithdraw') { label = t('fhVaultWithdraw'); cls = 'pos'; sign = '+' }
    else if (d.type === 'rewardsClaim') { label = t('fhRewards'); cls = 'pos'; sign = '+' }
    out.push({ key: `${u.hash}-${u.time}-${d.type}`, label, amountText: `${sign}${fmtAmt(amt)} ${token}`, cls, timeText: fmtTime(u.time), counterparty, cpLabel, hash: u.hash })
  }
  return out
})

const load = async () => {
  const user = walletAddress.value
  if (!isValidEvmAddress(user)) { updates.value = []; return }
  loading.value = true; loadError.value = false
  try {
    const res = await withHlRetry(() => infoClient.userNonFundingLedgerUpdates({ user, startTime: Date.now() - 90 * 86_400_000 }))
    if (walletAddress.value !== user) return
    updates.value = res as unknown as LedgerUpdate[]
  } catch {
    if (walletAddress.value !== user) return
    updates.value = []; loadError.value = true
  } finally { loading.value = false }
}
watch(visible, (v) => { if (v) void load() })
</script>

<style lang="scss" scoped>
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.fh-list { max-height: 420px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; font-family: var(--hc-font-ui); }
.fh-row { background: var(--hc-surface-2); color: var(--hc-ink); border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); padding: 10px 12px; }
.fh-main { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 13px; font-weight: 600; }
.fh-type { display: inline-flex; align-items: center; gap: 7px; }
.fh-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; &.pos { background: var(--hc-up); } &.neg { background: var(--hc-down); } &.neutral { background: var(--hc-faint); } }
.fh-amount.pos { color: var(--hc-up); } .fh-amount.neg { color: var(--hc-down); } .fh-amount.neutral { color: var(--hc-muted); }
.fh-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 5px; font-size: 11.5px; color: var(--hc-muted); }
.fh-tx { color: var(--hc-accent); text-decoration: none; &:hover { text-decoration: underline; } }
.fh-empty, .fh-error { text-align: center; color: var(--hc-muted); font-size: 13px; padding: 20px 12px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); }
.fh-retry { margin-left: 8px; padding: 0; border: 0; background: transparent; color: var(--hc-accent); font-size: 13px; cursor: pointer; &:hover { text-decoration: underline; } }
</style>
