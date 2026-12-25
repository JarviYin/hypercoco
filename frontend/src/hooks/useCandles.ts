import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Candle, Subscription } from '@nktkas/hyperliquid'
import useClient from './useClient'
import { withHlRetry } from '@/utils/hlRetry'
import {
  initialCandleStartTime,
  normalizeCandle,
  normalizeCandles,
  upsertCandle,
  type CandleInterval,
  type MarketCandle,
} from '@/utils/candles'

export type CandleConnectionState = 'idle' | 'connecting' | 'live' | 'degraded' | 'error'

export function useCandles(coin: Ref<string>, interval: Ref<CandleInterval>) {
  const { infoClient, getSubsClient } = useClient()
  const candles = ref<MarketCandle[]>([])
  const isLoading = ref(false)
  const error = ref<string | null>(null)
  const streamError = ref<string | null>(null)
  const connectionState = ref<CandleConnectionState>('idle')
  const lastUpdatedAt = ref<number | null>(null)

  let activeSubscription: Subscription | null = null
  let requestVersion = 0

  const hasData = computed(() => candles.value.length > 0)

  async function unsubscribe(): Promise<void> {
    const subscription = activeSubscription
    activeSubscription = null
    if (!subscription) return
    try {
      await subscription.unsubscribe()
    } catch {
      // The shared transport may already have dropped the subscription.
    }
  }

  async function activate(): Promise<void> {
    const version = ++requestVersion
    const currentCoin = coin.value
    const currentInterval = interval.value

    await unsubscribe()
    if (version !== requestVersion || !currentCoin) return

    isLoading.value = true
    error.value = null
    streamError.value = null
    connectionState.value = 'connecting'
    candles.value = []

    const endTime = Date.now()
    try {
      const history = await withHlRetry(() =>
        infoClient.candleSnapshot({
          coin: currentCoin,
          interval: currentInterval,
          startTime: initialCandleStartTime(currentInterval, endTime),
          endTime,
        }),
      )
      if (version !== requestVersion) return

      candles.value = normalizeCandles(history)
      if (candles.value.length === 0) {
        throw new Error('NO_CANDLE_DATA')
      }
      lastUpdatedAt.value = candles.value[candles.value.length - 1]?.closeTimeMs ?? Date.now()
    } catch (cause) {
      if (version !== requestVersion) return
      error.value = cause instanceof Error ? cause.message : 'CANDLE_HISTORY_FAILED'
      connectionState.value = 'error'
      isLoading.value = false
      return
    }

    isLoading.value = false

    try {
      const subscription = await getSubsClient().candle(
        { coin: currentCoin, interval: currentInterval },
        (value: Candle) => {
          if (version !== requestVersion) return
          const candle = normalizeCandle(value)
          if (!candle) return
          candles.value = upsertCandle(candles.value, candle)
          lastUpdatedAt.value = Date.now()
          streamError.value = null
          connectionState.value = 'live'
        },
      )
      if (version !== requestVersion) {
        await subscription.unsubscribe()
        return
      }
      activeSubscription = subscription
      connectionState.value = 'live'
    } catch (cause) {
      if (version !== requestVersion) return
      streamError.value = cause instanceof Error ? cause.message : 'CANDLE_STREAM_FAILED'
      connectionState.value = 'degraded'
    }
  }

  function reload(): void {
    void activate()
  }

  watch([coin, interval], () => void activate(), { immediate: true })

  onBeforeUnmount(() => {
    requestVersion += 1
    void unsubscribe()
  })

  return {
    candles,
    isLoading,
    hasData,
    error,
    streamError,
    connectionState,
    lastUpdatedAt,
    reload,
  }
}
