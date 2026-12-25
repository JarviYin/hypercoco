<template>
  <component
    :is="embedded ? 'div' : ElDialog"
    v-bind="embedded ? { class: 'hl-order-panel' } : { modelValue: true, title: `${displayCoin(coin.universe.name)} · ${t('placeOrder')}`, width: dialogWidth, center: true }"
    @close="!embedded && emit('close')"
  >
    <div class="hl-ticket" :class="{ 'is-embedded': embedded }">
      <div class="ticket-top">
        <button type="button" class="lev-btn mono" @click="showChangeLeverageMode = true">{{ assetData?.leverage.type ? t(assetData.leverage.type) : t('cross') }}</button>
        <button type="button" class="lev-btn mono tnum" @click="showChangeLeverageSlider = true">{{ assetData?.leverage.value ?? coin.universe.maxLeverage }}x</button>
        <span class="ticket-coin mono">{{ displayCoin(coin.universe.name) }}-USD</span>
      </div>

      <div class="type-tabs" role="tablist">
        <button type="button" role="tab" class="type-tab" :class="{ active: orderForm.type === 'market' }" :aria-selected="orderForm.type === 'market'" @click="orderForm.type = 'market'">{{ t('orderMarket') }}</button>
        <button type="button" role="tab" class="type-tab" :class="{ active: orderForm.type === 'limit' }" :aria-selected="orderForm.type === 'limit'" @click="orderForm.type = 'limit'">{{ t('orderLimit') }}</button>
      </div>

      <div class="side-split">
        <button type="button" class="side-btn side-btn--buy" :class="{ active: orderForm.side === 'buy' }" @click="orderForm.side = 'buy'">{{ t('orderBuy') }}</button>
        <button type="button" class="side-btn side-btn--sell" :class="{ active: orderForm.side === 'sell' }" @click="orderForm.side = 'sell'">{{ t('orderSell') }}</button>
      </div>

      <div class="ticket-kv"><span>{{ isZh ? '可用余额' : 'Available to Trade' }}</span><b class="mono tnum">${{ availableToTradeUsd.toFixed(2) }}</b></div>
      <div class="ticket-kv">
        <span>{{ isZh ? '当前持仓' : 'Current Position' }}</span>
        <b class="mono tnum" :class="currentPosSzi > 0 ? 'is-up' : currentPosSzi < 0 ? 'is-down' : ''">
          {{ currentPosSzi !== 0 ? `${currentPosSzi > 0 ? '+' : ''}${currentPosSzi} ${displayCoin(coin.universe.name)}` : `0 ${displayCoin(coin.universe.name)}` }}
        </b>
      </div>

      <div v-if="orderForm.type === 'limit'" class="field-block">
        <div class="field-label"><span>{{ t('orderPrice') }}</span><span class="mono is-faint">USDC</span></div>
        <div class="input-wire">
          <input v-model="orderForm.price" type="number" step="any" class="wire-input mono tnum" :placeholder="t('orderPricePlaceholder')" />
          <button type="button" class="mid-btn mono" @click="orderForm.price = activeMarkPx">{{ t('orderMid') }}</button>
        </div>
      </div>

      <div class="field-block">
        <div class="field-label">
          <span>{{ t('orderOrderSize') }}</span>
          <button type="button" class="unit-toggle mono" @click="sizeUnit = sizeUnit === 'coin' ? 'usd' : 'coin'">{{ sizeUnit === 'coin' ? displayCoin(coin.universe.name) : 'USDC' }} ⇄</button>
        </div>
        <div class="input-wire">
          <input v-model="sizeInputDisplay" type="number" step="any" min="0" class="wire-input mono tnum" placeholder="0.00" @input="onSizeManualInput" />
          <span class="unit-tag mono">{{ sizeUnit === 'coin' ? displayCoin(coin.universe.name) : 'USDC' }}</span>
        </div>
      </div>

      <div class="slider-row">
        <div class="slider-wrap"><el-slider v-model="sizePercent" :marks="marks" @input="manualSize = null" /></div>
        <div class="pct-box mono tnum"><input v-model.number="sizePercent" type="number" min="0" max="100" class="pct-input mono tnum" @input="manualSize = null" /><span>%</span></div>
      </div>

      <div class="checks-row">
        <el-checkbox v-model="reduceOnly">{{ t('reduceOnly') }}</el-checkbox>
        <el-checkbox v-model="showTpsl" :disabled="reduceOnly">{{ t('takeProfitStopLoss') }}</el-checkbox>
      </div>

      <div v-if="showTpsl && !reduceOnly" class="tpsl-wrap">
        <TpSl
          :tpPrice="tpPrice" :slPrice="slPrice" :markPx="activeMarkPx > 0 ? String(activeMarkPx) : undefined"
          :leverage="assetData?.leverage.value" :isLong="orderForm.side === 'buy'" :isLimit="orderForm.type === 'limit'"
          :limitPrice="orderForm.price" :tpGainPercent="tpGainPercent" :slLossPercent="slLossPercent"
          @update:tpPrice="tpPrice = $event" @update:slPrice="slPrice = $event"
          @update:tpGainPercent="tpGainPercent = $event" @update:slLossPercent="slLossPercent = $event"
        />
      </div>

      <button type="button" class="submit-cta" :class="orderForm.side === 'buy' ? 'is-buy' : 'is-sell'" @click="handleReview">
        {{ orderForm.side === 'buy' ? t('orderBuy') : t('orderSell') }} {{ displayCoin(coin.universe.name) }}
      </button>

      <div class="preview-box">
        <div class="preview-line"><span>{{ t('reviewEstLiq') }}</span><b class="mono tnum">{{ previewLiq ? `$${previewLiq}` : '—' }}</b></div>
        <div class="preview-line"><span>{{ isZh ? '委托价值' : 'Order Value' }}</span><b class="mono tnum">${{ amountUsd.toFixed(2) }}</b></div>
        <div class="preview-line"><span>{{ isZh ? '所需保证金' : 'Margin Required' }}</span><b class="mono tnum">${{ marginRequiredUsd.toFixed(2) }}</b></div>
        <div class="preview-line"><span>{{ isZh ? '预估滑点' : 'Est. Slippage' }}</span><b class="mono tnum">{{ orderForm.type === 'market' ? '≤ 2.00%' : '0.00%' }}</b></div>
        <div v-if="tradingReadiness" class="preview-line"><span>{{ t('reviewEstFee') }} ({{ Number((effectiveBuilderFeeBps / 100).toFixed(3)) }}% / {{ effectiveBuilderFeeBps }}bps)</span><b class="mono tnum">≈ ${{ previewFee.toFixed(2) }}</b></div>
      </div>

      <div v-if="embedded" class="acct-overview">
        <div class="acct-head">{{ isZh ? '账户概览' : 'Account Overview' }}</div>
        <div class="preview-line"><span>{{ t('accountValue') }}</span><b class="mono tnum">${{ summaryInfo.accountValue.toFixed(2) }}</b></div>
        <div class="preview-line"><span>{{ t('availableMargin') }}</span><b class="mono tnum">${{ summaryInfo.availableMargin.toFixed(2) }}</b></div>
        <div class="preview-line"><span>{{ t('unrealizedPnl') }}</span><b class="mono tnum" :class="unrealizedPnl >= 0 ? 'is-up' : 'is-down'">{{ unrealizedPnl > 0 ? '+' : unrealizedPnl < 0 ? '-' : '' }}${{ Math.abs(unrealizedPnl).toFixed(2) }}</b></div>
      </div>
    </div>

    <el-dialog v-model="showConfirm" :title="t('reviewTitle')" :width="dialogWidth" center append-to-body>
      <div class="review">
        <div class="review-row"><span>{{ t('orderDirection') }}</span><strong :class="orderForm.side === 'buy' ? 'long' : 'short'">{{ orderForm.side === 'buy' ? t('orderBuy') : t('orderSell') }}</strong></div>
        <div class="review-row"><span>{{ t('orderType') }}</span><strong>{{ orderForm.type === 'market' ? t('orderMarket') : t('orderLimit') }}</strong></div>
        <div class="review-row"><span>{{ t('size') }}</span><strong>{{ amount }} {{ displayCoin(coin.universe.name) }} <span class="muted">(≈ ${{ amountUsd.toFixed(2) }})</span></strong></div>
        <div class="review-row"><span>{{ orderForm.type === 'market' ? t('orderMarkPrice') : t('orderPrice') }}</span><strong>${{ previewEntry }}</strong></div>
        <div class="review-row"><span>{{ t('leverage') }}</span><strong>{{ previewLeverage }}x <span class="muted">{{ assetData?.leverage.type ? t(assetData.leverage.type) : '' }}</span></strong></div>
        <div class="review-row"><span>{{ t('reviewEstFee') }}</span><strong :title="`${effectiveBuilderFeeBps} bps`">≈ ${{ previewFee.toFixed(2) }}</strong></div>
        <div v-if="previewLiq" class="review-row"><span>{{ t('reviewEstLiq') }}</span><strong class="short">≈ ${{ previewLiq }}</strong></div>
        <div v-if="showTpsl && tpPrice" class="review-row"><span>{{ t('tp') }}</span><strong class="long">${{ tpPrice }}</strong></div>
        <div v-if="showTpsl && slPrice" class="review-row"><span>{{ t('sl') }}</span><strong class="short">${{ slPrice }}</strong></div>
        <p v-if="orderForm.type === 'market'" class="review-note">{{ t('reviewMarketNote') }}</p>
      </div>
      <template #footer>
        <div class="g-flex-center" style="gap: 12px">
          <el-button :disabled="placing" style="flex: 1" @click="showConfirm = false">{{ t('cancel') }}</el-button>
          <el-button type="primary" :loading="placing" style="flex: 1" @click="confirmAndPlace">{{ t('reviewPlace') }}</el-button>
        </div>
      </template>
    </el-dialog>

    <UpdateLeverageMode v-if="showChangeLeverageMode && assetData" :showChangeLeverageMode="showChangeLeverageMode" :coin="coin" :assetData="assetData" @close="showChangeLeverageMode = false" @success="showChangeLeverageMode = false; updateAssetData(); ElMessage.success(t('leverageChanged'))" />
    <UpdateLeverageSlider v-if="showChangeLeverageSlider && assetData" :showChangeLeverageSlider="showChangeLeverageSlider" :coin="coin" :assetData="assetData" @close="showChangeLeverageSlider = false" @success="showChangeLeverageSlider = false; updateAssetData(); ElMessage.success(t('leverageChanged'))" />
  </component>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import type { PerpItem } from '@/types'
import { useAccount, useOrder, useMobile } from '@/hooks'
import useWallet from '@/hooks/useWallet'
import { isValidEvmAddress } from '@/utils/hlRetry'
import { displayCoin } from '@/hooks/usePerpList'
import { checkAmount } from '@/utils/check'
import { ElDialog, ElMessage } from 'element-plus'
import type { ActiveAssetData, TIF, OrderParameters } from '@nktkas/hyperliquid'
import { buildTriggerMarketPrices, quantizePxSz } from '@/utils/order'
import UpdateLeverageMode from './UpdateLeverageMode.vue'
import UpdateLeverageSlider from './UpdateLeverageSlider.vue'
import TpSl from './TpSl.vue'
import useTpSl from '@/hooks/useTpSl'
import useI18n from '@/hooks/useI18n'
import useTradingReadiness, { type TradingReadiness } from '@/hooks/useTradingReadiness'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const props = defineProps<{ coin: PerpItem; embedded?: boolean; externalPrice?: number | null }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const { dialogWidth } = useMobile()
const { walletAddress } = useWallet()
const { assetPositions, summaryInfo, unrealizedPnl } = useAccount()
const { placeOrder, getActiveAssetData } = useOrder()
const { load: loadReadiness, assertSessionAccount } = useTradingReadiness()
const { checkTpSl } = useTpSl()

const assetData = ref<ActiveAssetData | null>(null)
const sizePercent = ref(25)
const sizeUnit = ref<'coin' | 'usd'>('coin')
const manualSize = ref<number | null>(null)
const reduceOnly = ref(false)
const marks = ref({ 0: '0%', 25: '25%', 50: '50%', 75: '75%', 100: '100%' })
const showTpsl = ref(false)
const tpPrice = ref<number | string>('')
const slPrice = ref<number | string>('')
const tpGainPercent = ref<number | string>('')
const slLossPercent = ref<number | string>('')
const showChangeLeverageMode = ref(false)
const showChangeLeverageSlider = ref(false)
const showConfirm = ref(false)
const builtOrders = ref<OrderParameters['orders']>([])
const orderIdempotencyKey = ref('')
const previewAccount = ref('')
const previewRate = ref<number>()
const placing = ref(false)
const tradingReadiness = ref<TradingReadiness | null>(null)

function fallbackCoinPx(coin: PerpItem): number {
  const px = Number(coin.assetCtx.midPx || coin.assetCtx.markPx || coin.assetCtx.oraclePx)
  return Number.isFinite(px) && px > 0 ? px : 0
}

const orderForm = ref({ side: 'buy' as 'buy' | 'sell', price: fallbackCoinPx(props.coin), type: 'market' as 'market' | 'limit' })
const availableToTradeUsd = computed(() => Number(assetData.value?.availableToTrade?.[orderForm.value.side === 'buy' ? 0 : 1] ?? 0))
const currentPosSzi = computed(() => Number(assetPositions.value.find((p) => p.position.coin === props.coin.universe.name)?.position.szi) || 0)
const maxNtlValue = computed(() => assetData.value ? Number(assetData.value.maxTradeSzs[orderForm.value.side === 'buy' ? 0 : 1]) : 0)
const activeMarkPx = computed(() => { const v = Number(assetData.value?.markPx); return Number.isFinite(v) && v > 0 ? v : fallbackCoinPx(props.coin) })
const sliderMaxSize = computed(() => (reduceOnly.value ? Math.abs(currentPosSzi.value) : maxNtlValue.value))

const amount = computed(() => {
  if (manualSize.value !== null && Number.isFinite(manualSize.value)) return Number(manualSize.value.toFixed(props.coin.universe.szDecimals))
  if (reduceOnly.value || assetData.value) return Number(((Number(sliderMaxSize.value) * sizePercent.value) / 100).toFixed(props.coin.universe.szDecimals))
  return 0
})
const amountUsd = computed(() => {
  const px = orderForm.value.type === 'limit' && Number(orderForm.value.price) > 0 ? Number(orderForm.value.price) : activeMarkPx.value
  return Number((Number(amount.value) * px).toFixed(2)) || 0
})

const sizeInputDisplay = computed({
  get: () => (sizeUnit.value === 'coin' ? amount.value || '' : amountUsd.value || ''),
  set(val: string | number) {
    const n = Number(val)
    if (!Number.isFinite(n) || n < 0) { manualSize.value = 0; return }
    if (sizeUnit.value === 'coin') manualSize.value = n
    else {
      const px = orderForm.value.type === 'limit' && Number(orderForm.value.price) > 0 ? Number(orderForm.value.price) : activeMarkPx.value
      manualSize.value = px > 0 ? n / px : 0
    }
  },
})

function onSizeManualInput() {
  if (sliderMaxSize.value > 0 && manualSize.value !== null) sizePercent.value = Math.max(0, Math.min(100, Math.round((manualSize.value / sliderMaxSize.value) * 100)))
}

let interval: ReturnType<typeof setInterval> | null = null
const updateAssetData = async () => {
  if (!isValidEvmAddress(walletAddress.value)) { assetData.value = null; return }
  assetData.value = await getActiveAssetData(props.coin.universe.name)
}

watch([walletAddress, () => props.coin.universe.name], () => {
  builtOrders.value = []
  showConfirm.value = false
  previewAccount.value = ''
  previewRate.value = undefined
  tradingReadiness.value = null
}, { flush: 'sync' })
watch(walletAddress, (addr) => { if (isValidEvmAddress(addr)) void updateAssetData().catch(() => {}); else assetData.value = null })
watch(reduceOnly, (v) => { if (v) showTpsl.value = false })
watch(() => props.coin.universe.name, async () => {
  manualSize.value = null; sizePercent.value = 25; reduceOnly.value = false
  orderForm.value.price = fallbackCoinPx(props.coin)
  tpPrice.value = ''; slPrice.value = ''; tpGainPercent.value = ''; slLossPercent.value = ''
  try { await updateAssetData() } catch { /* ignore */ }
})
watch(() => props.externalPrice, (px) => { if (px != null && Number.isFinite(px) && px > 0) { orderForm.value.type = 'limit'; orderForm.value.price = px } })

onMounted(async () => {
  interval = setInterval(() => { if (isValidEvmAddress(walletAddress.value) && (typeof document === 'undefined' || !document.hidden)) updateAssetData().catch(() => {}) }, 10_000)
  if (!isValidEvmAddress(walletAddress.value)) { assetData.value = null; return }
  try { await updateAssetData() } catch { return }
  void loadReadiness().then((value) => { tradingReadiness.value = value }).catch(() => { tradingReadiness.value = null })
  // Opening a market must be read-only. Collateral moves only happen after
  // the user reviews and explicitly confirms an opening order in placeOrder.
})
onUnmounted(() => { if (interval) clearInterval(interval) })

const previewEntry = computed(() => (orderForm.value.type === 'market' ? activeMarkPx.value : Number(orderForm.value.price)))
const previewLeverage = computed(() => Number(assetData.value?.leverage.value) || props.coin.universe.maxLeverage || 1)
const marginRequiredUsd = computed(() => Number((amountUsd.value / Math.max(1, previewLeverage.value)).toFixed(2)) || 0)
const effectiveBuilderFeeBps = computed(() => tradingReadiness.value?.effectiveBuilderFeeBps ?? tradingReadiness.value?.builderFeeBps ?? 0)
const previewFee = computed(() => Number((Number(amountUsd.value) * effectiveBuilderFeeBps.value / 10_000).toFixed(2)))
const previewLiq = computed(() => {
  const lev = previewLeverage.value, entry = previewEntry.value
  if (!lev || !entry || !Number.isFinite(entry)) return null
  const px = orderForm.value.side === 'buy' ? entry * (1 - 1 / lev) : entry * (1 + 1 / lev)
  return px > 0 ? Number(px.toFixed(6)) : null
})

function buildOrders(): OrderParameters['orders'] {
  const a = props.coin.assetId, b = orderForm.value.side === 'buy'
  const orders: OrderParameters['orders'] = []
  const isMkt = orderForm.value.type === 'market'
  const refPx = isMkt ? activeMarkPx.value * (b ? 1.02 : 0.98) : orderForm.value.price
  const { sz, px } = quantizePxSz(amount.value, refPx, props.coin.universe.szDecimals, false)
  orders.push({ a, b, p: px, s: sz, r: reduceOnly.value, t: { limit: { tif: (isMkt ? 'Ioc' : 'Gtc') as TIF } } })
  if (showTpsl.value && !reduceOnly.value) {
    for (const [val, kind] of [[tpPrice.value, 'tp'], [slPrice.value, 'sl']] as const) {
      if (!val) continue
      const { triggerPx, limitPx } = buildTriggerMarketPrices({ triggerPrice: Number(val), isBuy: !b, szDecimals: props.coin.universe.szDecimals })
      orders.push({ a, b: !b, p: limitPx, s: sz, r: true, t: { trigger: { isMarket: true, triggerPx, tpsl: kind } } })
    }
  }
  return orders
}

const handleReview = async () => {
  try {
    checkAmount(amount.value)
    if (!reduceOnly.value) {
      if (Number(amountUsd.value) < 10) throw new Error(t('errOrderMin'))
      if (Number(amount.value) > Number(maxNtlValue.value) && maxNtlValue.value > 0) throw new Error(t('errOrderMax', { max: maxNtlValue.value, coin: displayCoin(props.coin.universe.name) }))
    }
    if (orderForm.value.type === 'limit') checkAmount(Number(orderForm.value.price))
    else if (activeMarkPx.value <= 0) throw new Error(t('orderFailedRetry'))
    if (showTpsl.value && !reduceOnly.value && !checkTpSl(Number(tpPrice.value), Number(slPrice.value), previewEntry.value, orderForm.value.side === 'buy', false)) throw new Error(t('errTpSlInvalid'))
    const account = assertSessionAccount()
    const market = props.coin.universe.name
    if (!reduceOnly.value) {
      tradingReadiness.value = await loadReadiness()
      if (tradingReadiness.value.address?.toLowerCase() !== account || !tradingReadiness.value.walletActionsEnabled) throw new Error(t('orderFailedRetry'))
      if (!tradingReadiness.value.canConfirm) throw new Error(isZh.value ? '真实交易当前未就绪。' : 'Live trading is not ready yet.')
    }
    if (account !== assertSessionAccount() || market !== props.coin.universe.name) throw new Error(t('orderFailedRetry'))
    previewAccount.value = account
    previewRate.value = reduceOnly.value ? undefined : tradingReadiness.value?.effectiveBuilderFeeBps
    builtOrders.value = buildOrders()
    orderIdempotencyKey.value = crypto.randomUUID()
    showConfirm.value = true
  } catch (error) { ElMessage.error((error as Error).message) }
}

const confirmAndPlace = async () => {
  try {
    if (!previewAccount.value || previewAccount.value !== assertSessionAccount() || !builtOrders.value.length) {
      showConfirm.value = false
      throw new Error(t('orderFailedRetry'))
    }
    placing.value = true
    await placeOrder(
      { orders: builtOrders.value, grouping: builtOrders.value.length > 1 ? 'normalTpsl' : 'na' },
      { marginNeededUsd: Number(amountUsd.value) / Math.max(1, Number(assetData.value?.leverage.value) || 1), coin: props.coin.universe.name, idempotencyKey: orderIdempotencyKey.value, expectedFeeBps: previewRate.value },
    )
    ElMessage.success(t('orderPlacedOk'))
    showConfirm.value = false
    if (!props.embedded) emit('close')
  } catch (error) { ElMessage.error((error as Error).message || t('orderFailedRetry')) } finally { placing.value = false }
}
</script>

<style lang="scss" scoped>
.hl-order-panel { display: flex; flex-direction: column; height: 100%; background: var(--hc-bg); }
.hl-ticket { display: flex; flex-direction: column; gap: 10px; font-family: var(--hc-font-ui); color: var(--hc-ink); &.is-embedded { padding: 10px 12px 14px; } }
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.is-faint { color: var(--hc-faint); } .is-up { color: #00d4aa; } .is-down { color: #f6465d; }
.ticket-top { display: flex; align-items: center; gap: 6px; }
.lev-btn { height: 26px; padding: 0 9px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); color: var(--hc-ink); font-size: 11.5px; font-weight: 600; cursor: pointer; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } }
.ticket-coin { margin-left: auto; font-size: 11.5px; color: var(--hc-muted); }
.type-tabs { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid var(--hc-line); }
.type-tab { position: relative; height: 32px; border: 0; background: transparent; color: var(--hc-muted); font-size: 12px; font-weight: 600; cursor: pointer; &:hover, &.active { color: var(--hc-ink); } &.active::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var(--hc-accent); } }
.side-split { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.side-btn { height: 34px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); color: var(--hc-muted); font-size: 12.5px; font-weight: 700; cursor: pointer; &--buy.active { background: #00d4aa; border-color: #00d4aa; color: #041311; } &--sell.active { background: #f6465d; border-color: #f6465d; color: #fff; } }
.ticket-kv { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; color: var(--hc-muted); b { color: var(--hc-ink); font-weight: 600; } }
.field-block { display: flex; flex-direction: column; gap: 4px; }
.field-label { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; color: var(--hc-muted); }
.unit-toggle { padding: 0; border: 0; background: transparent; color: var(--hc-accent); font-size: 11px; font-weight: 600; cursor: pointer; }
.input-wire { display: flex; align-items: center; height: 34px; padding: 0 8px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); &:focus-within { border-color: var(--hc-accent); } }
.wire-input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--hc-ink); font-size: 13px; font-weight: 600; }
.mid-btn { padding: 2px 6px; border: 1px solid var(--hc-line); border-radius: 2px; background: transparent; color: var(--hc-accent); font-size: 11px; font-weight: 600; cursor: pointer; }
.unit-tag { font-size: 11px; color: var(--hc-faint); margin-left: 6px; }
.slider-row { display: flex; align-items: center; gap: 10px; padding-bottom: 14px; }
.slider-wrap { flex: 1; min-width: 0; padding: 0 4px; :deep(.el-slider__marks-text) { font-size: 10px; margin-top: 8px; color: var(--hc-faint); } }
.pct-box { display: inline-flex; align-items: center; gap: 2px; height: 28px; padding: 0 6px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); font-size: 11.5px; color: var(--hc-muted); }
.pct-input { width: 34px; border: 0; outline: none; background: transparent; color: var(--hc-ink); font-size: 12px; font-weight: 600; text-align: right; }
.checks-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; :deep(.el-checkbox__label) { font-size: 11.5px; } }
.tpsl-wrap { padding-top: 2px; }
.submit-cta { width: 100%; height: 38px; border: 0; border-radius: var(--hc-radius, 3px); font-size: 13px; font-weight: 700; cursor: pointer; &:hover { opacity: 0.9; } &.is-buy { background: #00d4aa; color: #041311; } &.is-sell { background: #f6465d; color: #fff; } }
.preview-box { display: flex; flex-direction: column; gap: 5px; padding-top: 8px; border-top: 1px solid var(--hc-line); }
.preview-line { display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--hc-faint); b { color: var(--hc-muted); font-weight: 600; } }
.acct-overview { display: flex; flex-direction: column; gap: 5px; margin-top: 4px; padding: 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); }
.acct-head { font-size: 11.5px; font-weight: 600; margin-bottom: 2px; }
.review { font-size: 13.5px; }
.review-row { display: flex; justify-content: space-between; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--hc-line); span { color: var(--hc-muted); } strong { font-weight: 600; font-family: var(--hc-font-mono); font-variant-numeric: tabular-nums; } .muted { color: var(--hc-muted); font-weight: 400; font-size: 12px; } .long { color: var(--hc-up); } .short { color: var(--hc-down); } }
.review-note { margin: 14px 0 0; font-size: 12px; line-height: 1.5; color: var(--hc-muted); }
</style>
