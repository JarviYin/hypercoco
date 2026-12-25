import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  buildTriggerMarketPrices,
  extractCancelStatusError,
  fillIdentityKey,
  TRIGGER_MARKET_SLIPPAGE,
} from '../src/utils/order.ts'
import useTpSl from '../src/hooks/useTpSl.ts'

test('buildTriggerMarketPrices adds 5% slippage room in the closing direction', () => {
  assert.equal(TRIGGER_MARKET_SLIPPAGE, 0.05)

  // Closing a long -> sell trigger (isBuy = false): limit must sit ~5% BELOW triggerPx
  const closeLong = buildTriggerMarketPrices({
    triggerPrice: 100,
    isBuy: false,
    szDecimals: 2,
  })
  assert.equal(Number(closeLong.triggerPx), 100)
  assert.equal(Number(closeLong.limitPx), 95)

  // Closing a short -> buy trigger (isBuy = true): limit must sit ~5% ABOVE triggerPx
  const closeShort = buildTriggerMarketPrices({
    triggerPrice: 100,
    isBuy: true,
    szDecimals: 2,
  })
  assert.equal(Number(closeShort.triggerPx), 100)
  assert.equal(Number(closeShort.limitPx), 105)

  // High-price asset quantization (BTC szDecimals = 5 -> max 1 decimal place, 5 sig figs)
  const btcSl = buildTriggerMarketPrices({
    triggerPrice: 95000,
    isBuy: false,
    szDecimals: 5,
  })
  assert.equal(btcSl.triggerPx, '95000.0')
  assert.equal(btcSl.limitPx, '90250.0')

  // Sub-tick micro-price asset must NEVER quantize limitPx down to "0.000000"
  const microSl = buildTriggerMarketPrices({
    triggerPrice: 0.000001,
    isBuy: false,
    szDecimals: 0,
  })
  assert.ok(Number(microSl.limitPx) > 0, `expected positive limitPx, got ${microSl.limitPx}`)
})

test('checkTpSl validates against live mark price so profitable longs can set break-even stops', () => {
  const { checkTpSl } = useTpSl()
  // Long entered at $100, current live mark is $120 -> break-even SL at $105 is valid!
  assert.equal(checkTpSl(140, 105, 120, true, true), true)
  // SL above live mark ($125 >= $120) must be rejected with Mark price error
  assert.throws(
    () => checkTpSl(140, 125, 120, true, true),
    /SL price should be less than Mark price/,
  )
  // Short entered at $100, current live mark is $80 -> profit-locking SL at $95 is valid!
  assert.equal(checkTpSl(65, 95, 80, false, true), true)
})

test('extractCancelStatusError flags per-order HL errors while accepting success envelopes', () => {
  assert.equal(
    extractCancelStatusError({ status: 'ok', response: { data: { statuses: ['success'] } } }),
    null,
  )
  assert.equal(
    extractCancelStatusError({
      status: 'ok',
      response: {
        data: {
          statuses: ['success', { error: 'Order was never placed, already canceled, or filled.' }],
        },
      },
    }),
    'Order was never placed, already canceled, or filled.',
  )
  assert.equal(extractCancelStatusError(null), null)
})

test('fillIdentityKey keeps distinct partial fills sharing one tx hash and deduplicates identical tid', () => {
  const fillA = { hash: '0xabc', tid: 1001, oid: 50, time: 1700000000000, coin: 'BTC', sz: '0.1', px: '95000', dir: 'Open Long' }
  const fillB = { hash: '0xabc', tid: 1002, oid: 50, time: 1700000000000, coin: 'BTC', sz: '0.2', px: '95001', dir: 'Open Long' }
  const fillADup = { ...fillA }
  assert.notEqual(fillIdentityKey(fillA), fillIdentityKey(fillB))
  assert.equal(fillIdentityKey(fillA), fillIdentityKey(fillADup))

  // Fallback without tid distinguishes partial fills by size/px
  const noTid1 = { hash: '0xdef', oid: 51, time: 1700000000000, coin: 'ETH', sz: '1', px: '3000', dir: 'Close Long' }
  const noTid2 = { hash: '0xdef', oid: 51, time: 1700000000000, coin: 'ETH', sz: '2', px: '3001', dir: 'Close Long' }
  assert.notEqual(fillIdentityKey(noTid1), fillIdentityKey(noTid2))

  const src = readFileSync(new URL('../src/hooks/useUserFills.ts', import.meta.url), 'utf8')
  assert.ok(!src.includes('checkAndReSubscribeUserFills'), '30s no-fill resubscribe loop must be removed')
  assert.ok(!src.includes('f.hash === fill.hash'), 'must not deduplicate fills by tx hash alone')
})

test('xyz: trade links strip dex prefix and MarketDiscovery contains zero fabricated +240.0% fallback', () => {
  const kolSrc = readFileSync(
    new URL('../src/components/CopyWorkbench/KolPositionsBoard.vue', import.meta.url),
    'utf8',
  )
  const followSrc = readFileSync(
    new URL('../src/components/CopyWorkbench/LiveFollowTable.vue', import.meta.url),
    'utf8',
  )
  const marketSrc = readFileSync(
    new URL('../src/views/MarketDiscovery.vue', import.meta.url),
    'utf8',
  )
  const dockSrc = readFileSync(
    new URL('../src/components/Terminal/MyPositionsDock.vue', import.meta.url),
    'utf8',
  )
  assert.ok(kolSrc.includes('encodeURIComponent(displayCoin(coin))'))
  assert.ok(followSrc.includes('encodeURIComponent(displayCoin(coin))'))
  assert.ok(!marketSrc.includes('+240.0%'), 'fabricated +240.0% fallback must be removed')
  assert.ok(dockSrc.includes('@viewTpLsOrders='), 'MyPositionsDock must bind @viewTpLsOrders')
})

test('unfiltered market lookup covers MarketWorkspace and PC/Mobile positions, usePerpList deduplicates boot base resolution, and PlaceOrder reduceOnly scales off position size', () => {
  const workspaceSrc = readFileSync(
    new URL('../src/views/Trade/MarketWorkspace.vue', import.meta.url),
    'utf8',
  )
  const pcPosSrc = readFileSync(
    new URL('../src/components/Foot/AssetPositionsUiPc.vue', import.meta.url),
    'utf8',
  )
  const mobPosSrc = readFileSync(
    new URL('../src/components/Foot/AssetPositionsUiMobile.vue', import.meta.url),
    'utf8',
  )
  const perpListSrc = readFileSync(
    new URL('../src/hooks/usePerpList.ts', import.meta.url),
    'utf8',
  )
  const placeOrderSrc = readFileSync(
    new URL('../src/views/Home/PlaceOrder.vue', import.meta.url),
    'utf8',
  )
  assert.ok(workspaceSrc.includes('allStockList.value : allPerpList.value'))
  assert.ok(pcPosSrc.includes('findMarketMeta(coin.position.coin)'))
  assert.ok(mobPosSrc.includes('findMarketMeta(coin.position.coin)'))
  assert.ok(perpListSrc.includes('resolvingStockBase'))
  assert.ok(!perpListSrc.includes('Promise.all([resolveStockAssetIdBase(), getMetaAndAssetCtxs()])'))
  assert.ok(placeOrderSrc.includes('sliderMaxSize'))
  assert.ok(placeOrderSrc.includes('Math.abs(currentPosSzi.value)'))
})

test('wallet writes require explicit readiness and confirmed orders carry the bound account', () => {
  const depositSrc = readFileSync(new URL('../src/hooks/useDeposit.ts', import.meta.url), 'utf8')
  const withdrawSrc = readFileSync(new URL('../src/hooks/useWithdraw.ts', import.meta.url), 'utf8')
  const orderSrc = readFileSync(new URL('../src/hooks/useOrder.ts', import.meta.url), 'utf8')
  const onboardSrc = readFileSync(new URL('../src/hooks/useOnboard.ts', import.meta.url), 'utf8')
  const walletSrc = readFileSync(new URL('../src/hooks/useWallet.ts', import.meta.url), 'utf8')
  const confirmSrc = readFileSync(new URL('../src/utils/wallet-confirm.ts', import.meta.url), 'utf8')
  const orderFormSrc = readFileSync(new URL('../src/views/Home/PlaceOrder.vue', import.meta.url), 'utf8')

  assert.ok(depositSrc.includes('verifyProviderAccountAndArbitrum'))
  assert.ok(depositSrc.includes('await assertWalletActionsReady()'))
  assert.ok(withdrawSrc.includes('await assertWalletActionsReady()'))
  assert.ok(orderSrc.includes("'X-HyperCoco-Account': account"))
  assert.ok(onboardSrc.includes("'X-HyperCoco-Account': account"))
  assert.ok(orderSrc.includes('const hasOpeningOrder = order.orders.some((o) => !o.r);'))
  assert.ok(walletSrc.includes("new CustomEvent('hc:accounts-changed'"))
  assert.ok(walletSrc.includes('verifyActiveWallet'))
  assert.ok(confirmSrc.includes('来源：'))
  assert.ok(orderSrc.includes('await confirmWalletTransfer('))
  assert.ok(orderFormSrc.includes('if (!tradingReadiness.value.canConfirm)'))
  assert.ok(orderFormSrc.includes('effectiveBuilderFeeBps'))
  assert.ok(!orderFormSrc.includes('await consolidateSpotForTrading('))
  assert.ok(!orderFormSrc.includes('await consolidateForStockTrading('))
})
