<template>
  <div class="perp-table-wrap">
    <el-table :data="visibleList" style="width: 100%" row-class-name="market-row" @row-click="openMarketWorkspace">
      <el-table-column prop="symbol" :label="t('coin')" :min-width="isMobile ? 124 : 180">
        <template #default="{ row }">
          <div class="coin-info">
            <span class="coin-name mono">{{ displayCoin((row as PerpItem).universe.name) }}</span>
            <span v-if="!isMobile" class="coin-quote mono">-USD</span>
            <span class="lev-pill mono tnum">{{ (row as PerpItem).universe.maxLeverage }}x</span>
          </div>
        </template>
      </el-table-column>

      <el-table-column prop="price" :label="t('price')" align="right" header-align="right" :min-width="isMobile ? 96 : 130">
        <template #default="{ row }">
          <TickNumber class="num-val" :value="(row as PerpItem).assetCtx.midPx" :formatted="fmtPrice((row as PerpItem).assetCtx.midPx)" prefix="$" />
        </template>
      </el-table-column>

      <el-table-column prop="change24h" :label="isMobile ? t('change') : t('change') + ' (%)'" align="right" header-align="right" :min-width="isMobile ? 76 : 120">
        <template #default="{ row }">
          <TickNumber :class="['change', getChangeClass(Number((row as PerpItem).change24hPercent))]" :value="(row as PerpItem).change24hPercent" :formatted="formatChange(Number((row as PerpItem).change24hPercent))" />
        </template>
      </el-table-column>

      <el-table-column v-if="!isMobile" prop="volume24h" :label="t('24hVolume')" align="right" header-align="right" min-width="130">
        <template #default="{ row }"><span class="num-muted mono tnum">${{ formatVolume(Number((row as PerpItem).assetCtx.dayNtlVlm)) }}</span></template>
      </el-table-column>

      <el-table-column v-if="!isMobile" prop="openInterest" :label="t('openInterest')" align="right" header-align="right" min-width="130">
        <template #default="{ row }"><span class="num-muted mono tnum">${{ formatVolume(Number((row as PerpItem).assetCtx.openInterest) * Number((row as PerpItem).assetCtx.midPx)) }}</span></template>
      </el-table-column>

      <el-table-column v-if="!isMobile" :label="t('action')" width="176" align="right" header-align="right" fixed="right">
        <template #default="{ row }">
          <div class="row-actions">
            <button type="button" class="wire-action" @click.stop="openMarketWorkspace(row)">{{ t('chartViewChart') }}</button>
            <button type="button" class="exec-action" @click.stop="openOrderDialog(row)">{{ t('placeOrder') }}</button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <div v-if="fullList.length > VISIBLE_LIMIT" class="list-toggle">
      <button type="button" class="expand-btn" @click="expanded = !expanded">
        {{ expanded ? t('collapseList') : t('expandList', { n: fullList.length - VISIBLE_LIMIT }) }}
      </button>
    </div>

    <PlaceOrder v-if="selectedCoin" :coin="selectedCoin" @close="closeOrderDialog" />
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { PerpItem } from '@/types'
import { formatChange, formatVolume, fmtPrice } from '@/utils/format'
import { usePerpList, displayCoin, useMobile } from '@/hooks'
import PlaceOrder from './PlaceOrder.vue'
import TickNumber from '@/components/Terminal/TickNumber.vue'
import { sectorOf, type StockSector } from '@/utils/stockSectors'
import useI18n from '@/hooks/useI18n'
import useOrderDialog from '@/hooks/useOrderDialog'

const { t } = useI18n()
const props = defineProps<{ search: string; market?: 'crypto' | 'stocks'; sector?: StockSector | 'all' }>()
const router = useRouter()
const { isMobile } = useMobile()
const { selectedCoin, openOrderDialog, closeOrderDialog } = useOrderDialog()
const { perpList, stockList } = usePerpList()

const VISIBLE_LIMIT = 20
const expanded = ref(false)
watch(() => [props.market, props.sector], () => { expanded.value = false })

const fullList = computed(() => {
  const list = props.market === 'stocks' ? stockList.value : perpList.value
  return list.filter((item) => {
    if (props.market === 'stocks' && props.sector && props.sector !== 'all' && sectorOf(item.universe.name) !== props.sector) return false
    return displayCoin(item.universe.name).toLowerCase().includes(props.search.toLowerCase())
  })
})
const visibleList = computed(() => (expanded.value ? fullList.value : fullList.value.slice(0, VISIBLE_LIMIT)))
const getChangeClass = (change: number) => (change > 0 ? 'change-up' : change < 0 ? 'change-down' : 'change-neutral')
const openMarketWorkspace = (row: PerpItem) =>
  void router.push({ name: 'MarketWorkspace', params: { venue: row.universe.name.startsWith('xyz:') ? 'xyz' : 'core', symbol: displayCoin(row.universe.name) } })
</script>

<style lang="scss" scoped>
.perp-table-wrap { width: 100%; }
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.coin-info { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.coin-name { font-size: 13.5px; font-weight: 600; color: var(--hc-ink); }
.coin-quote { font-size: 11.5px; color: var(--hc-faint); margin-left: -4px; }
.lev-pill { padding: 1px 5px; border-radius: 2px; border: 1px solid var(--hc-line); background: var(--hc-surface-2); color: var(--hc-muted); font-size: 11px; font-weight: 500; }
.num-val { font-size: 13px; font-weight: 600; color: var(--hc-ink); white-space: nowrap; }
.num-muted { font-size: 12.5px; color: var(--hc-muted); white-space: nowrap; }
.change { font-size: 12.5px; font-weight: 600; white-space: nowrap; }
.change-up { color: var(--hc-up); } .change-down { color: var(--hc-down); } .change-neutral { color: var(--hc-muted); }
.row-actions { display: inline-flex; align-items: center; justify-content: flex-end; gap: 8px; }
.wire-action { height: 26px; padding: 0 9px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-muted); font-size: 12px; font-weight: 500; cursor: pointer; &:hover { color: var(--hc-ink); border-color: var(--hc-line-strong); } }
.exec-action { height: 26px; padding: 0 10px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-accent); font-size: 12px; font-weight: 600; cursor: pointer; &:hover { background: var(--hc-accent); border-color: var(--hc-accent); color: var(--hc-accent-ink); } }
.list-toggle { display: flex; justify-content: center; padding: 12px 0 4px; border-top: 1px solid var(--hc-line); }
.expand-btn { height: 30px; padding: 0 14px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-muted); font-size: 12px; cursor: pointer; &:hover { color: var(--hc-accent); border-color: var(--hc-line-strong); } }
:deep(.market-row) { cursor: pointer; &:hover > td.el-table__cell { background-color: var(--hc-hover) !important; } }
@include mobile { .coin-info { gap: 4px; } .num-val, .change { font-size: 12.5px; } :deep(.el-table__cell > .cell) { padding-left: 6px !important; padding-right: 6px !important; } }
</style>
