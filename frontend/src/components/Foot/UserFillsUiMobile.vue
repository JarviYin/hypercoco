<template>
  <div>
    <div class="list-item" v-for="row in paginatedUserFills" :key="row.time">
      <show-more>
        <template #default>
          <div class="g-flex default-item">
            <div style="font-weight: 800; flex: 1;" :class="row.side === 'B' ? 'g-price-up-color' : 'g-danger-color-light'
              ">
              {{ displayCoin(row.coin) }}
            </div>
            <LabelValue :label="t('time')" style="flex: 1;">
              {{
                formatTimeShort((row as Fill).time)
              }}
            </LabelValue>
            <LabelValue :label="t('size')" style="flex: 1;">
              <div>{{ (row as Fill).sz }} {{ displayCoin((row as Fill).coin) }}</div>
            </LabelValue>
          </div>
        </template>
        <template #more>
          <MobileGrid>
            <LabelValue :label="t('time')">
              {{ formatTime((row as Fill).time) }}
            </LabelValue>
            <LabelValue :label="t('direction')">
              <span :class="((row as Fill).side === 'B' ? 'g-price-up-color' : 'g-danger-color-light')">{{ (row as
                Fill).dir }}</span>
            </LabelValue>
            <LabelValue :label="t('price')">
              {{ (row as Fill).px }}
            </LabelValue>
            <LabelValue :label="t('tradeValue')">
              {{
                Number(Number((row as Fill).px) * Number((row as Fill).sz)).toFixed(
                  2
                )
              }}
              USDC
            </LabelValue>
            <LabelValue :label="t('fee')">
              {{ Number((row as Fill).fee).toFixed(3) }} USDC
            </LabelValue>
            <LabelValue :label="t('closedPnl')">
              <span class="mono tnum" :class="Number((row as Fill).closedPnl) > 0 ? 'g-price-up-color' : Number((row as Fill).closedPnl) < 0 ? 'g-danger-color-light' : ''">
                {{ Number((row as Fill).closedPnl) > 0 ? '+' : Number((row as Fill).closedPnl) < 0 ? '-' : '' }}${{ Math.abs(Number((row as Fill).closedPnl)).toFixed(3) }}
              </span>
            </LabelValue>
          </MobileGrid>
        </template>
      </show-more>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { displayCoin } from '@/hooks/usePerpList'
import type { Fill } from "@nktkas/hyperliquid";
import useI18n from '@/hooks/useI18n';
import ShowMore from "../ShowMore.vue";
import MobileGrid from "../MobileGrid.vue";
import LabelValue from "../LabelValue.vue";
import { formatTime, formatTimeShort } from "@/utils/formatTime";

defineProps<{
  paginatedUserFills: Fill[];
}>();

const { t } = useI18n();

</script>

<style lang="scss" scoped>
.pagination-container {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  margin-top: 20px;
}

.filter-container {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 15px;
  margin-bottom: 10px;
  flex-wrap: wrap;

  @include mobile {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }

  .filter-item {
    display: flex;
    align-items: center;
    gap: 5px;
  }
}

.list-item {
  margin-bottom: 12px;
  border-bottom: 1px solid var(--hc-line);
  padding-bottom: 12px;
}
</style>
