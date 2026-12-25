<template>
  <el-table :data="openOrders" style="width: 100%">
    <el-table-column prop="timestamp" :label="t('time')" width="155">
      <template #default="scope">
        <span class="mono tnum is-muted">{{ formatTime(scope.row.timestamp) }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="orderType" :label="t('type')" min-width="120">
      <template #default="scope">
        <span>{{ scope.row.orderType }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="coin" :label="t('coin')" min-width="90">
      <template #default="scope">
        <span class="mono coin-sym" :class="scope.row.side === 'B' ? 'is-up' : 'is-down'">
          {{ displayCoin(scope.row.coin) }}
        </span>
      </template>
    </el-table-column>

    <el-table-column prop="side" :label="t('direction')" min-width="100">
      <template #default="scope">
        <span :class="scope.row.side === 'B' ? 'is-up' : 'is-down'">
          {{ getDirectionText(scope.row) }}
        </span>
      </template>
    </el-table-column>

    <el-table-column prop="sz" :label="t('size')" align="right" header-align="right" min-width="95">
      <template #default="scope">
        <span class="mono tnum">{{ Number(scope.row.sz) == 0 ? '--' : scope.row.sz }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="limitPx" :label="t('price')" align="right" header-align="right" min-width="105">
      <template #default="{ row }">
        <span class="mono tnum">
          {{
            ((row as FrontendOrder).orderType ?? '').includes('Market')
              ? t('market')
              : ((row as FrontendOrder).limitPx || '—')
          }}
        </span>
      </template>
    </el-table-column>

    <el-table-column prop="reduceOnly" :label="t('reduceOnly')" width="96" align="right" header-align="right">
      <template #default="scope">
        <span class="is-muted">{{ scope.row.reduceOnly ? t('yes') : t('no') }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="triggerConditions" :label="t('triggerConditions')" min-width="140">
      <template #default="{ row }">
        <span class="mono tnum is-muted">{{ (row as FrontendOrder).triggerCondition || '—' }}</span>
      </template>
    </el-table-column>

    <el-table-column :label="t('cancel')" :fixed="isMobile ? false : 'right'" width="96" align="right" header-align="right">
      <template #default="scope">
        <el-button
          size="small"
          link
          @click="emitCancelOrder(scope.row)"
          :loading="cancelOrderId === scope.row.oid"
        >
          {{ t('cancel') }}
        </el-button>
      </template>
    </el-table-column>
  </el-table>
</template>

<script lang="ts" setup>
import { displayCoin } from '@/hooks/usePerpList'
import { ElTable, ElTableColumn } from 'element-plus'
import { formatTime } from '@/utils/formatTime'
import type { FrontendOrder } from '@nktkas/hyperliquid'
import { useMobile } from '@/hooks'
import useI18n from '@/hooks/useI18n'

const { t } = useI18n()

defineProps<{
  openOrders: FrontendOrder[]
  cancelOrderId: number | null
}>()

const emit = defineEmits<{
  (e: 'cancelOrder', order: FrontendOrder): void
}>()

const { isMobile } = useMobile()

const getDirectionText = (row: unknown) => {
  const order = row as FrontendOrder
  if (order.reduceOnly) {
    return order.side === 'B' ? t('closeShort') : t('closeLong')
  }
  return order.side === 'B' ? t('long') : t('short')
}

const emitCancelOrder = (row: unknown) => {
  emit('cancelOrder', row as FrontendOrder)
}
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
