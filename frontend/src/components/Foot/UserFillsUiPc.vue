<template>
  <el-table :data="paginatedUserFills" style="width: 100%">
    <el-table-column prop="id" :label="t('time')" width="170" :fixed="isMobile ? false : 'left'">
      <template #default="{ row }">
        <span class="mono tnum is-muted">{{ formatTime((row as Fill).time) }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="user" :label="t('coin')" min-width="96">
      <template #default="{ row }">
        <span class="mono coin-sym" :class="(row as Fill).side === 'B' ? 'is-up' : 'is-down'">
          {{ displayCoin((row as Fill).coin) }}
        </span>
      </template>
    </el-table-column>

    <el-table-column prop="fill" :label="t('direction')" min-width="110">
      <template #default="{ row }">
        <span :class="(row as Fill).side === 'B' ? 'is-up' : 'is-down'">
          {{ (row as Fill).dir }}
        </span>
      </template>
    </el-table-column>

    <el-table-column prop="fill" :label="t('price')" align="right" header-align="right" min-width="105">
      <template #default="{ row }">
        <span class="mono tnum">{{ (row as Fill).px }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="fill" :label="t('size')" align="right" header-align="right" min-width="115">
      <template #default="{ row }">
        <span class="mono tnum">{{ (row as Fill).sz }} {{ displayCoin((row as Fill).coin) }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="fill" :label="t('tradeValue')" align="right" header-align="right" min-width="115">
      <template #default="{ row }">
        <span class="mono tnum">
          {{ Number(Number((row as Fill).px) * Number((row as Fill).sz)).toFixed(2) }} USDC
        </span>
      </template>
    </el-table-column>

    <el-table-column prop="fill" :label="t('fee')" align="right" header-align="right" min-width="105">
      <template #default="{ row }">
        <span class="mono tnum is-muted">{{ Number((row as Fill).fee).toFixed(3) }} USDC</span>
      </template>
    </el-table-column>

    <el-table-column prop="fill" :label="t('closedPnl')" align="right" header-align="right" min-width="115">
      <template #default="{ row }">
        <span
          class="mono tnum"
          :class="
            Number((row as Fill).closedPnl) > 0
              ? 'is-up'
              : Number((row as Fill).closedPnl) < 0
                ? 'is-down'
                : 'is-muted'
          "
        >
          {{ Number((row as Fill).closedPnl) > 0 ? '+' : Number((row as Fill).closedPnl) < 0 ? '-' : '' }}${{ Math.abs(Number((row as Fill).closedPnl)).toFixed(3) }}
        </span>
      </template>
    </el-table-column>
  </el-table>
</template>

<script lang="ts" setup>
import { displayCoin } from '@/hooks/usePerpList'
import { ElTable, ElTableColumn } from 'element-plus'
import { formatTime } from '@/utils/formatTime'
import type { Fill } from '@nktkas/hyperliquid'
import { useMobile } from '@/hooks'
import useI18n from '@/hooks/useI18n'

defineProps<{
  paginatedUserFills: Fill[]
}>()

const { t } = useI18n()
const { isMobile } = useMobile()
</script>

<style lang="scss" scoped>
.mono {
  font-family: var(--hc-font-mono);
}

.tnum {
  font-variant-numeric: tabular-nums;
}

.coin-sym {
  font-weight: 700;
}

.is-up {
  color: var(--hc-up);
}

.is-down {
  color: var(--hc-down);
}

.is-muted {
  color: var(--hc-muted);
}
</style>
