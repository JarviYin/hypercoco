import test from 'node:test'
import assert from 'node:assert/strict'
import type { AssetPosition, FrontendOrder } from '@nktkas/hyperliquid'
import { extractPositionTpSl } from '../src/utils/positionTpSl.ts'

function mkPos(coin: string, szi: string): AssetPosition {
  return {
    type: 'oneWay',
    position: {
      coin,
      szi,
      entryPx: '100',
      positionValue: '100',
      unrealizedPnl: '0',
      returnOnEquity: '0',
      liquidationPx: null,
      marginUsed: '20',
      maxLeverage: 10,
      leverage: { type: 'cross', value: 5 },
      cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
    },
  } as unknown as AssetPosition
}

function mkTrigger(partial: Partial<FrontendOrder>): FrontendOrder {
  return {
    coin: 'xyz:NVDA',
    side: 'A',
    limitPx: '115.08',
    sz: '0.826',
    oid: 1,
    timestamp: 1,
    triggerCondition: 'Price below 121.14',
    isTrigger: true,
    triggerPx: '121.14',
    children: [],
    isPositionTpsl: false,
    reduceOnly: true,
    orderType: 'Stop Market',
    origSz: '0.826',
    tif: null,
    cloid: null,
    ...partial,
  } as unknown as FrontendOrder
}

test('extractPositionTpSl matches Hyperliquid Stop Market standalone reduceOnly SL orders', () => {
  const pos = mkPos('xyz:NVDA', '0.826')
  const sl = mkTrigger({ coin: 'xyz:NVDA', side: 'A', orderType: 'Stop Market', triggerPx: '121.14' })
  const res = extractPositionTpSl(pos, [sl])
  assert.equal(res.slCount, 1)
  assert.equal(res.slPrice, '121.14')
  assert.equal(res.tpCount, 0)
  assert.equal(res.tpPrice, null)
  assert.equal(res.allOrders.length, 1)
})

test('extractPositionTpSl picks nearest trigger price when multiple scale-in SL orders exist on a short', () => {
  const pos = mkPos('xyz:ANT', '-7.81')
  const orders = [
    mkTrigger({ coin: 'xyz:ANT', side: 'B', orderType: 'Stop Market', triggerPx: '134.55', triggerCondition: 'Price above 134.55' }),
    mkTrigger({ coin: 'xyz:ANT', side: 'B', orderType: 'Stop Market', triggerPx: '134.53', triggerCondition: 'Price above 134.53' }),
    mkTrigger({ coin: 'xyz:ANT', side: 'B', orderType: 'Stop Market', triggerPx: '134.54', triggerCondition: 'Price above 134.54' }),
    mkTrigger({ coin: 'xyz:ANT', side: 'B', orderType: 'Take Profit Market', triggerPx: '95.0', triggerCondition: 'Price below 95.0' }),
  ]
  const res = extractPositionTpSl(pos, orders)
  assert.equal(res.slCount, 3)
  assert.equal(res.slPrice, '134.53')
  assert.equal(res.tpCount, 1)
  assert.equal(res.tpPrice, '95')
  assert.equal(res.allOrders.length, 4)
})

test('extractPositionTpSl ignores non-trigger or non-reduceOnly orders and wrong-side triggers', () => {
  const pos = mkPos('BTC', '0.01')
  const orders = [
    mkTrigger({ coin: 'BTC', side: 'A', isTrigger: false, orderType: 'Limit', triggerPx: '50000' }),
    mkTrigger({ coin: 'BTC', side: 'A', reduceOnly: false, isPositionTpsl: false }),
    mkTrigger({ coin: 'BTC', side: 'B', orderType: 'Stop Market', triggerPx: '45000' }), // wrong side for long
  ]
  const res = extractPositionTpSl(pos, orders)
  assert.equal(res.allOrders.length, 0)
})
