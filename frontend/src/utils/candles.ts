export const CANDLE_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const

export type CandleInterval = (typeof CANDLE_INTERVALS)[number]

export interface HyperliquidCandleLike {
  t: number
  T: number
  s: string
  i: string
  o: string | number
  h: string | number
  l: string | number
  c: string | number
  v: string | number
  n?: number
}

export interface MarketCandle {
  /** Lightweight Charts expects Unix time in seconds. */
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  trades: number
  closeTimeMs: number
}

const INTERVAL_MS: Record<CandleInterval, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
}

export function isCandleInterval(value: unknown): value is CandleInterval {
  return typeof value === 'string' && CANDLE_INTERVALS.includes(value as CandleInterval)
}

export function initialCandleStartTime(
  interval: CandleInterval,
  endTimeMs = Date.now(),
  bars = 600,
): number {
  const safeBars = Math.min(5_000, Math.max(1, Math.floor(bars)))
  return endTimeMs - INTERVAL_MS[interval] * safeBars
}

export function normalizeCandle(value: HyperliquidCandleLike): MarketCandle | null {
  const open = Number(value.o)
  const high = Number(value.h)
  const low = Number(value.l)
  const close = Number(value.c)
  const volume = Number(value.v)
  const time = Math.floor(Number(value.t) / 1_000)
  const closeTimeMs = Number(value.T)
  const trades = Number(value.n ?? 0)

  if (
    !Number.isSafeInteger(time) ||
    time <= 0 ||
    !Number.isFinite(closeTimeMs) ||
    ![open, high, low, close, volume, trades].every(Number.isFinite) ||
    open <= 0 ||
    high <= 0 ||
    low <= 0 ||
    close <= 0 ||
    volume < 0 ||
    trades < 0 ||
    high < Math.max(open, close) ||
    low > Math.min(open, close) ||
    high < low
  ) {
    return null
  }

  return { time, open, high, low, close, volume, trades, closeTimeMs }
}

/**
 * Normalize provider data at the boundary, keep the newest duplicate, and
 * guarantee ascending timestamps before the chart receives it.
 */
export function normalizeCandles(values: readonly HyperliquidCandleLike[]): MarketCandle[] {
  const byTime = new Map<number, MarketCandle>()
  for (const value of values) {
    const candle = normalizeCandle(value)
    if (candle) byTime.set(candle.time, candle)
  }
  return [...byTime.values()].sort((left, right) => left.time - right.time)
}

export function upsertCandle(
  current: readonly MarketCandle[],
  incoming: MarketCandle,
): MarketCandle[] {
  const last = current[current.length - 1]
  if (!last) return [incoming]
  if (incoming.time < last.time) return [...current]
  if (incoming.time === last.time) return [...current.slice(0, -1), incoming]
  return [...current, incoming]
}
