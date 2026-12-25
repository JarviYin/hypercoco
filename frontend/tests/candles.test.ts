import assert from 'node:assert/strict'
import test from 'node:test'
import {
  initialCandleStartTime,
  isCandleInterval,
  normalizeCandle,
  normalizeCandles,
  upsertCandle,
  type HyperliquidCandleLike,
} from '../src/utils/candles.ts'

const base: HyperliquidCandleLike = {
  t: 1_700_000_000_000,
  T: 1_700_000_059_999,
  s: 'BTC',
  i: '1m',
  o: '100',
  h: '110',
  l: '90',
  c: '105',
  v: '12.5',
  n: 42,
}

test('normalizes provider milliseconds and numeric strings', () => {
  assert.deepEqual(normalizeCandle(base), {
    time: 1_700_000_000,
    open: 100,
    high: 110,
    low: 90,
    close: 105,
    volume: 12.5,
    trades: 42,
    closeTimeMs: 1_700_000_059_999,
  })
})

test('rejects malformed OHLC instead of drawing misleading bars', () => {
  assert.equal(normalizeCandle({ ...base, h: '99' }), null)
  assert.equal(normalizeCandle({ ...base, v: '-1' }), null)
  assert.equal(normalizeCandle({ ...base, c: 'NaN' }), null)
})

test('sorts candles and keeps the newest duplicate', () => {
  const values = [
    { ...base, t: base.t + 60_000, T: base.T + 60_000, c: '106' },
    base,
    { ...base, c: '107' },
  ]
  const result = normalizeCandles(values)
  assert.equal(result.length, 2)
  assert.equal(result[0]?.close, 107)
  assert.equal(result[1]?.close, 106)
})

test('updates only the current bar or appends a new bar', () => {
  const first = normalizeCandle(base)
  const same = normalizeCandle({ ...base, c: '108' })
  const next = normalizeCandle({ ...base, t: base.t + 60_000, T: base.T + 60_000 })
  assert.ok(first && same && next)
  assert.equal(upsertCandle([first], same)[0]?.close, 108)
  assert.equal(upsertCandle([first], next).length, 2)
  assert.deepEqual(upsertCandle([next], first), [next])
})

test('supports only the P1 intervals and caps requested history', () => {
  assert.equal(isCandleInterval('4h'), true)
  assert.equal(isCandleInterval('3m'), false)
  assert.equal(initialCandleStartTime('1m', 1_000_000, 10), 400_000)
  assert.equal(initialCandleStartTime('1m', 400_000_000, 9_000), 100_000_000)
})
