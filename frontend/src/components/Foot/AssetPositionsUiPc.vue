<template>
  <el-table :data="assetPositionsWithTpLsOpenOrders" style="width: 100%">
    <el-table-column prop="Coin" :label="t('coin')" :fixed="isMobile ? false : 'left'" :min-width="136">
      <template #default="{ row }">
        <div class="coin-cell">
          <span
            class="coin-sym mono"
            :class="Number((row as AssetPosition).position.szi) > 0 ? 'is-up' : 'is-down'"
          >
            {{ displayCoin((row as AssetPosition).position.coin) }}
          </span>
          <span class="lev-pill mono tnum">
            {{ (row as AssetPosition).position.leverage.value }}x
          </span>
          <span
            class="side-lbl"
            :class="Number((row as AssetPosition).position.szi) > 0 ? 'is-up' : 'is-down'"
          >
            {{ Number((row as AssetPosition).position.szi) > 0 ? t('long') : t('short') }}
          </span>
        </div>
      </template>
    </el-table-column>

    <el-table-column prop="Size" :label="t('size')" align="right" header-align="right" :min-width="96">
      <template #default="{ row }">
        <span
          class="mono tnum"
          :class="Number((row as AssetPosition).position.szi) > 0 ? 'is-up' : 'is-down'"
        >
          {{ Math.abs(Number((row as AssetPosition).position.szi)) }}
          {{ displayCoin((row as AssetPosition).position.coin) }}
        </span>
      </template>
    </el-table-column>

    <el-table-column prop="Position Value" :label="t('positionValue')" align="right" header-align="right" :min-width="88">
      <template #default="{ row }">
        <span class="mono tnum">${{ Number((row as AssetPosition).position.positionValue).toFixed(2) }}</span>
      </template>
    </el-table-column>

    <el-table-column prop="Entry Price" :label="t('entryPrice')" align="right" header-align="right" :min-width="84">
      <template #default="{ row }">
        <span class="mono tnum">{{ (row as AssetPosition).position.entryPx }}</span>
      </template>
    </el-table-column>

    <el-table-column :label="t('markPrice')" align="right" header-align="right" :min-width="84">
      <template #default="{ row }">
        <TickNumber :value="getMarkPrice(row)" :formatted="String(getMarkPrice(row) ?? '—')" />
      </template>
    </el-table-column>

    <el-table-column prop="Unrealized Pnl/ROE%" :label="t('pnlRoe')" align="right" header-align="right" :min-width="138">
      <template #default="{ row }">
        <TickNumber
          :class="Number((row as AssetPosition).position.unrealizedPnl) >= 0 ? 'is-up' : 'is-down'"
          :value="(row as AssetPosition).position.unrealizedPnl"
          :formatted="`${fmtSignedUsd(Number((row as AssetPosition).position.unrealizedPnl))} / ${fmtSignedPct(Number((row as AssetPosition).position.returnOnEquity) * 100)}`"
        />
      </template>
    </el-table-column>

    <el-table-column :label="isZh ? '资金费' : 'Funding'" align="right" header-align="right" :min-width="80">
      <template #default="{ row }">
        <span
          class="mono tnum"
          :class="netFunding(row) > 0 ? 'is-up' : netFunding(row) < 0 ? 'is-down' : 'is-muted'"
        >
          {{ fmtSignedUsd(netFunding(row)) }}
        </span>
      </template>
    </el-table-column>

    <el-table-column :label="t('liquidationPrice')" align="right" header-align="right" :min-width="88">
      <template #default="{ row }">
        <span
          class="mono tnum is-muted"
          :title="
            (row as AssetPosition).position.liquidationPx
              ? undefined
              : isZh
                ? '全仓净值大于持仓名义价值，当前无强平风险'
                : 'Cross-margin equity exceeds position value — no liquidation price'
          "
        >
          {{
            (row as AssetPosition).position.liquidationPx
              ? Number((row as AssetPosition).position.liquidationPx).toPrecision(7)
              : '—'
          }}
        </span>
      </template>
    </el-table-column>

    <el-table-column :label="t('marginUsed')" align="right" header-align="right" :min-width="112">
      <template #default="{ row }">
        <div class="inline-end">
          <span class="mono tnum">
            ${{ Number((row as AssetPosition).position.marginUsed).toFixed(2) }}
          </span>
          <span class="is-muted">({{ t((row as AssetPosition).position.leverage.type) }})</span>
          <el-icon
            v-if="(row as AssetPosition).position.leverage.type === 'isolated'"
            class="edit-icon"
            @click="emit('adjustMargin', row)"
          ><EditPen /></el-icon>
        </div>
      </template>
    </el-table-column>

    <el-table-column :label="t('close')" :width="100" align="right" header-align="right" :fixed="isMobile ? false : 'right'">
      <template #default="{ row }">
        <div class="inline-end">
          <el-button link size="small" @click="emit('closePosition', row, true)">{{ t('limit') }}</el-button>
          <el-button link size="small" @click="emit('closePosition', row, false)">{{ t('market') }}</el-button>
        </div>
      </template>
    </el-table-column>

    <el-table-column :label="t('tpSl')" :min-width="124" align="right" header-align="right" :fixed="isMobile ? false : 'right'">
      <template #default="{ row }">
        <div class="inline-end">
          <span v-if="(row as AssetPositionWithTpLsOpenOrder).tpLsOpenOrder.length === 0" class="mono is-muted">
            -- / --
          </span>
          <button
            v-else
            type="button"
            class="tpsl-trigger-btn mono tnum"
            :title="isZh ? '点击查看当前止盈止损委托' : 'Click to view open TP/SL orders'"
            @click="emit('viewTpLsOrders')"
          >
            <span :class="(row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.tpPrice ? 'is-up' : 'is-muted'">
              {{ (row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.tpPrice ?? '--' }}
            </span>
            <span class="is-muted"> / </span>
            <span :class="(row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slPrice ? 'is-down' : 'is-muted'">
              {{ (row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slPrice ?? '--' }}<template v-if="((row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slCount ?? 0) > 1"> ({{ (row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slCount }})</template>
            </span>
          </button>
          <el-icon class="edit-icon" @click="emit('adjustTpLs', row)"><EditPen /></el-icon>
        </div>
      </template>
    </el-table-column>

    <el-table-column :label="t('sharePnl')" :width="64" align="right" header-align="right" :fixed="isMobile ? false : 'right'">
      <template #default="{ row }">
        <el-button link size="small" type="primary" @click="openShare(row)">
          {{ t('sharePnl') }}
        </el-button>
      </template>
    </el-table-column>
  </el-table>
  <PositionShareDialog v-model="shareOpen" :pos="sharePos" />
</template>

<script lang="ts" setup>
import type { AssetPosition, FrontendOrder } from '@nktkas/hyperliquid'
import { EditPen } from '@element-plus/icons-vue'
import TickNumber from '@/components/Terminal/TickNumber.vue'
import { computed, ref } from 'vue'
import { useMobile } from '@/hooks'
import { usePerpList, displayCoin } from '@/hooks'
import useI18n from '@/hooks/useI18n'
import PositionShareDialog from '../PositionShareDialog.vue'
import type { SharePos } from '@/hooks/usePositionShare'
import type { PositionTpSlSummary } from '@/utils/positionTpSl'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))

const fmtSignedUsd = (val: number): string => {
  const n = Number(val)
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '$0.00'
  return `${n > 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`
}

const fmtSignedPct = (val: number): string => {
  const n = Number(val)
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '0.00%'
  return `${n > 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}%`
}

// HL cumFunding.sinceOpen is positive when paid and negative when received; negate for trader's net impact
const netFunding = (row: AssetPosition): number => {
  const paid = Number(row.position.cumFunding?.sinceOpen ?? 0)
  return Number.isFinite(paid) ? -paid : 0
}
const { isMobile } = useMobile()
const { findMarketMeta } = usePerpList()

interface AssetPositionWithTpLsOpenOrder extends AssetPosition {
  tpLsOpenOrder: FrontendOrder[]
  tpSlSummary?: PositionTpSlSummary
}

defineProps<{
  assetPositionsWithTpLsOpenOrders: AssetPositionWithTpLsOpenOrder[]
}>()

const emit = defineEmits<{
  (e: 'viewTpLsOrders'): void
  (e: 'adjustMargin', row: AssetPosition): void
  (e: 'closePosition', row: AssetPosition, limit: boolean): void
  (e: 'adjustTpLs', row: AssetPosition): void
}>()

const getMarkPrice = (coin: AssetPosition): string | undefined => {
  const meta = findMarketMeta(coin.position.coin)
  if (meta?.assetCtx.midPx && Number(meta.assetCtx.midPx) > 0) return meta.assetCtx.midPx
  if (meta?.assetCtx.markPx && Number(meta.assetCtx.markPx) > 0) return meta.assetCtx.markPx
  const szi = Math.abs(Number(coin.position.szi))
  const posVal = Math.abs(Number(coin.position.positionValue))
  if (szi > 0 && Number.isFinite(posVal) && posVal > 0) return String(posVal / szi)
  return coin.position.entryPx
}

const shareOpen = ref(false)
const sharePos = ref<SharePos | null>(null)

const openShare = (row: AssetPositionWithTpLsOpenOrder) => {
  const p = row.position
  sharePos.value = {
    displayCoin: displayCoin(p.coin),
    isLong: Number(p.szi) > 0,
    leverage: Number(p.leverage.value),
    pnlUsd: Number(p.unrealizedPnl),
    pnlPct: Number(p.returnOnEquity) * 100,
    entryPx: p.entryPx,
    markPx: getMarkPrice(row) ?? p.entryPx,
  }
  shareOpen.value = true
}
</script>

<style lang="scss" scoped>
.mono {
  font-family: var(--hc-font-mono);
}

.tnum {
  font-variant-numeric: tabular-nums;
}

.coin-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.coin-sym {
  font-weight: 700;
}

.lev-pill {
  padding: 1px 5px;
  border-radius: var(--hc-radius-sm, 2px);
  border: 1px solid var(--hc-line);
  background: var(--hc-surface-2);
  color: var(--hc-muted);
  font-size: 11px;
}

.side-lbl {
  font-size: 11.5px;
  font-weight: 600;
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

.inline-end {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.edit-icon {
  cursor: pointer;
  font-size: 13px;
  color: var(--hc-accent);
}

.tpsl-trigger-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 5px;
  border: 1px solid transparent;
  border-radius: var(--hc-radius-sm, 2px);
  background: transparent;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;

  &:hover {
    border-color: var(--hc-line-strong);
    background: var(--hc-surface-2);
  }
}
</style>
