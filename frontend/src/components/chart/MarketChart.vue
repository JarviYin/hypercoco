<template>
  <section
    :class="['market-chart', { 'is-dark': theme === ThemeEnum.Dark }]"
    :aria-label="chartAriaLabel"
  >
    <!-- Top-left Hyperliquid-style OHLCV HUD -->
    <div v-if="hudCandle" class="chart-hud mono tnum">
      <span class="hud-pair">{{ coin }}-USD · {{ interval }}</span>
      <span class="hud-item"><i>O</i> {{ fmtHudPx(hudCandle.open) }}</span>
      <span class="hud-item"><i>H</i> {{ fmtHudPx(hudCandle.high) }}</span>
      <span class="hud-item"><i>L</i> {{ fmtHudPx(hudCandle.low) }}</span>
      <span class="hud-item"><i>C</i> {{ fmtHudPx(hudCandle.close) }}</span>
      <span class="hud-item" :class="hudChangePct >= 0 ? 'is-up' : 'is-down'">
        {{ hudChangePct >= 0 ? '+' : '' }}{{ hudChangePct.toFixed(2) }}%
      </span>
      <span class="hud-item hud-vol"><i>V</i> {{ fmtHudVol(hudCandle.volume) }}</span>
    </div>

    <div ref="container" class="market-chart__canvas" role="img" :aria-label="chartAriaLabel" />

    <div v-if="loading" class="market-chart__state" aria-live="polite">
      <span class="market-chart__spinner" aria-hidden="true" />
      <span>{{ t('chartLoading') }}</span>
    </div>

    <div v-else-if="candles.length === 0" class="market-chart__state" aria-live="polite">
      <span>{{ t('chartNoData') }}</span>
    </div>

    <p class="sr-only">{{ chartSummary }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type UTCTimestamp,
} from 'lightweight-charts'
import useI18n from '@/hooks/useI18n'
import { useTheme } from '@/hooks/useTheme'
import type { CandleInterval, MarketCandle } from '@/utils/candles'

const props = defineProps<{
  coin: string
  interval: CandleInterval
  candles: MarketCandle[]
  loading: boolean
}>()

const container = ref<HTMLElement | null>(null)
const { t, locale } = useI18n()
const { theme, ThemeEnum } = useTheme()

let chart: IChartApi | null = null
let candleSeries: ISeriesApi<'Candlestick'> | null = null
let volumeSeries: ISeriesApi<'Histogram'> | null = null
let renderedLength = 0
let renderedFirstTime: number | null = null
let renderedLastTime: number | null = null

const hoveredCandle = ref<MarketCandle | null>(null)

const palette = computed(() => {
  if (theme.value === ThemeEnum.Dark) {
    return {
      background: '#0b1215',
      text: '#8ea3ad',
      grid: 'rgba(142, 163, 173, 0.055)',
      border: '#1b272c',
      up: '#00d4aa',
      down: '#f6465d',
      volumeUp: 'rgba(0, 212, 170, 0.22)',
      volumeDown: 'rgba(246, 70, 93, 0.22)',
      crosshairLabel: '#00d4aa',
      crosshairLine: 'rgba(142, 163, 173, 0.35)',
    }
  }
  return {
    background: '#ffffff',
    text: '#475569',
    grid: 'rgba(15, 23, 42, 0.055)',
    border: '#e2e8f0',
    up: '#059669',
    down: '#dc2626',
    volumeUp: 'rgba(5, 150, 105, 0.20)',
    volumeDown: 'rgba(220, 38, 38, 0.18)',
    crosshairLabel: '#0b8a79',
    crosshairLine: 'rgba(71, 85, 105, 0.35)',
  }
})

const latest = computed(() => props.candles[props.candles.length - 1] ?? null)
const hudCandle = computed(() => hoveredCandle.value ?? latest.value)
const hudChangePct = computed(() => {
  const c = hudCandle.value
  if (!c || !c.open) return 0
  return ((c.close - c.open) / c.open) * 100
})

const chartAriaLabel = computed(() =>
  t('chartAriaLabel', { coin: props.coin, interval: props.interval }),
)
const chartSummary = computed(() => {
  if (!latest.value) return t('chartNoData')
  return t('chartSummary', {
    coin: props.coin,
    interval: props.interval,
    open: latest.value.open,
    high: latest.value.high,
    low: latest.value.low,
    close: latest.value.close,
  })
})

function fmtHudPx(n: number): string {
  if (!Number.isFinite(n)) return '—'
  if (n >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (n >= 1) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  return n.toPrecision(5)
}

function fmtHudVol(n: number): string {
  if (!Number.isFinite(n)) return '—'
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return n.toFixed(1)
}

function toCandle(value: MarketCandle): CandlestickData<UTCTimestamp> {
  return {
    time: value.time as UTCTimestamp,
    open: value.open,
    high: value.high,
    low: value.low,
    close: value.close,
  }
}

function toVolume(value: MarketCandle): HistogramData<UTCTimestamp> {
  return {
    time: value.time as UTCTimestamp,
    value: value.volume,
    color: value.close >= value.open ? palette.value.volumeUp : palette.value.volumeDown,
  }
}

function applyTheme(): void {
  if (!chart || !candleSeries) return
  const colors = palette.value
  chart.applyOptions({
    layout: {
      background: { type: ColorType.Solid, color: colors.background },
      textColor: colors.text,
      fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      attributionLogo: true,
    },
    grid: {
      vertLines: { color: colors.grid },
      horzLines: { color: colors.grid },
    },
    rightPriceScale: { borderColor: colors.border },
    timeScale: { borderColor: colors.border },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: colors.crosshairLine,
        style: LineStyle.Dashed,
        labelBackgroundColor: colors.crosshairLabel,
      },
      horzLine: {
        color: colors.crosshairLine,
        style: LineStyle.Dashed,
        labelBackgroundColor: colors.crosshairLabel,
      },
    },
    localization: { locale: locale.value },
  })
  candleSeries.applyOptions({
    upColor: colors.up,
    downColor: colors.down,
    wickUpColor: colors.up,
    wickDownColor: colors.down,
  })
  renderData(true)
}

function renderData(force = false): void {
  if (!candleSeries || !volumeSeries) return
  const values = props.candles
  const firstTime = values[0]?.time ?? null
  const lastTime = values[values.length - 1]?.time ?? null
  const canUpdateLast =
    !force &&
    values.length > 0 &&
    firstTime === renderedFirstTime &&
    lastTime !== null &&
    (values.length === renderedLength || values.length === renderedLength + 1) &&
    lastTime >= (renderedLastTime ?? 0)

  if (canUpdateLast) {
    const value = values[values.length - 1]
    if (value) {
      candleSeries.update(toCandle(value))
      volumeSeries.update(toVolume(value))
    }
  } else {
    candleSeries.setData(values.map(toCandle))
    volumeSeries.setData(values.map(toVolume))
  }

  renderedLength = values.length
  renderedFirstTime = firstTime
  renderedLastTime = lastTime
}

function handleCrosshairMove(param: MouseEventParams): void {
  if (!param.time || !candleSeries) {
    hoveredCandle.value = null
    return
  }
  const tSec = Number(param.time)
  const found = props.candles.find((c) => c.time === tSec) ?? null
  hoveredCandle.value = found
}

onMounted(() => {
  if (!container.value) return
  const colors = palette.value
  chart = createChart(container.value, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: colors.background },
      textColor: colors.text,
      fontSize: 11.5,
      fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      attributionLogo: true,
    },
    grid: {
      vertLines: { color: colors.grid },
      horzLines: { color: colors.grid },
    },
    rightPriceScale: {
      borderColor: colors.border,
      scaleMargins: { top: 0.1, bottom: 0.22 },
    },
    timeScale: {
      borderColor: colors.border,
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 6,
      barSpacing: 8,
      minBarSpacing: 2,
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: colors.crosshairLine,
        style: LineStyle.Dashed,
        labelBackgroundColor: colors.crosshairLabel,
      },
      horzLine: {
        color: colors.crosshairLine,
        style: LineStyle.Dashed,
        labelBackgroundColor: colors.crosshairLabel,
      },
    },
    localization: { locale: locale.value },
  })

  candleSeries = chart.addSeries(CandlestickSeries, {
    upColor: colors.up,
    downColor: colors.down,
    borderVisible: false,
    wickUpColor: colors.up,
    wickDownColor: colors.down,
    priceLineVisible: true,
    priceLineStyle: LineStyle.Dashed,
    priceLineWidth: 1,
    lastValueVisible: true,
  })
  volumeSeries = chart.addSeries(HistogramSeries, {
    priceFormat: { type: 'volume' },
    priceScaleId: '',
    lastValueVisible: false,
    priceLineVisible: false,
  })
  volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })
  chart.subscribeCrosshairMove(handleCrosshairMove)
  renderData(true)
  nextTick(() => chart?.timeScale().fitContent())
})

watch(() => props.candles, () => renderData())
watch([palette, locale], applyTheme)
watch(
  () => [props.coin, props.interval],
  () => {
    renderedLength = 0
    renderedFirstTime = null
    renderedLastTime = null
    hoveredCandle.value = null
    nextTick(() => chart?.timeScale().fitContent())
  },
)

onBeforeUnmount(() => {
  chart?.unsubscribeCrosshairMove(handleCrosshairMove)
  chart?.remove()
  chart = null
  candleSeries = null
  volumeSeries = null
})
</script>

<style scoped>
.market-chart {
  position: relative;
  min-height: 480px;
  height: clamp(480px, 56vh, 620px);
  overflow: hidden;
  background: #ffffff;
}

.market-chart.is-dark {
  background: #0b1215;
}

.mono {
  font-family: var(--hc-font-mono);
}

.tnum {
  font-variant-numeric: tabular-nums;
}

.chart-hud {
  position: absolute;
  top: 8px;
  left: 10px;
  z-index: 3;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 4px 8px;
  border-radius: var(--hc-radius, 3px);
  background: color-mix(in srgb, var(--hc-bg) 78%, transparent);
  backdrop-filter: blur(4px);
  font-size: 11px;
  color: var(--hc-ink);
  pointer-events: none;
}

.hud-pair {
  font-weight: 700;
  color: var(--hc-accent);
}

.hud-item {
  color: var(--hc-ink);

  i {
    font-style: normal;
    color: var(--hc-faint);
    margin-right: 2px;
  }

  &.is-up {
    color: #00d4aa;
  }

  &.is-down {
    color: #f6465d;
  }
}

.hud-vol {
  color: var(--hc-muted);
}

.market-chart__canvas {
  width: 100%;
  height: 100%;
}

.market-chart__state {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--hc-muted);
  font-family: var(--hc-font-ui);
  font-size: 13px;
  background: color-mix(in srgb, var(--hc-bg) 88%, transparent);
  backdrop-filter: blur(4px);
}

.market-chart__spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--hc-line-strong);
  border-top-color: var(--hc-accent);
  border-radius: 50%;
  animation: chart-spin 0.8s linear infinite;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@keyframes chart-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 768px) {
  .market-chart {
    min-height: 340px;
    height: 44vh;
    max-height: 430px;
  }

  .chart-hud {
    gap: 6px;
    font-size: 10px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .market-chart__spinner {
    animation: none;
  }
}
</style>
