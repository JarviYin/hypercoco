<script setup lang="ts">
import { formatCompactUsd, type DeskTelemetry } from '@/utils/smartMoneyAgent'

defineProps<{ telemetry: DeskTelemetry; syncAgoLabel: string; isZh: boolean }>()
</script>

<template>
  <div class="tel-matrix" aria-label="Smart Money Telemetry">
    <div class="tel-cell">
      <span class="tel-k">{{ isZh ? 'AI 达标交易员' : 'AI Qualified' }}</span>
      <span class="tel-v mono tnum">
        <b class="is-accent">{{ telemetry.aiQualifiedCount }}</b>
        <span class="is-faint">/ {{ telemetry.totalCount }}</span>
        <span class="tel-sync">{{ syncAgoLabel }}</span>
      </span>
    </div>
    <div class="tel-cell">
      <span class="tel-k">{{ isZh ? '追踪净值 TVL' : 'Tracked TVL' }}</span>
      <span class="tel-v mono tnum">{{ formatCompactUsd(telemetry.totalEquityUsd) }}</span>
    </div>
    <div class="tel-cell">
      <span class="tel-k">{{ isZh ? '24H 净盈亏' : '24H Net PnL' }}</span>
      <span class="tel-v mono tnum" :class="telemetry.combinedPnlDayUsd >= 0 ? 'is-up' : 'is-down'">
        {{ formatCompactUsd(telemetry.combinedPnlDayUsd, true) }}
      </span>
    </div>
    <div class="tel-cell">
      <span class="tel-k">{{ isZh ? '30D 净盈亏' : '30D Net PnL' }}</span>
      <span class="tel-v mono tnum" :class="telemetry.combinedPnlMonthUsd >= 0 ? 'is-up' : 'is-down'">
        {{ formatCompactUsd(telemetry.combinedPnlMonthUsd, true) }}
      </span>
    </div>
    <div class="tel-cell tel-cell--bias">
      <span class="tel-k">
        <span>{{ isZh ? '多空偏向' : 'Long / Short' }}</span>
        <span class="bias-split mono tnum">
          <i class="is-up">{{ telemetry.longBiasSharePct }}%</i>/<i class="is-down">{{ telemetry.shortBiasSharePct }}%</i>
        </span>
      </span>
      <div class="razor-bar">
        <span class="razor-up" :style="{ width: `${telemetry.longBiasSharePct}%` }" />
        <span class="razor-down" :style="{ width: `${telemetry.shortBiasSharePct}%` }" />
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use './shared.scss';
</style>
