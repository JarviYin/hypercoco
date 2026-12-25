<template>
  <div class="list-item" v-for="row in openOrders" :key="row.oid">
    <show-more>
      <template #default>
        <div class="g-flex default-item">
          <div
            style="font-weight: 800; flex: 1;"
            :class="
              row.side === 'B' ? 'g-price-up-color' : 'g-danger-color-light'
            "
          >
            {{ displayCoin(row.coin) }}
          </div>
          <LabelValue :label="t('price')" style="flex: 1;">
            {{
              ((row as FrontendOrder).orderType ?? "").includes("Market")
                ? t('market')
                : ((row as FrontendOrder).limitPx || "—")
            }}
          </LabelValue>
          <LabelValue :label="t('type')" style="flex: 1;">
            <div>{{ row.orderType }}</div>
          </LabelValue>
        </div>
      </template>
      <template #more>
        <MobileGrid>
          <LabelValue :label="t('time')">
            {{ formatTime(row.timestamp) }}
          </LabelValue>
          <LabelValue :label="t('direction')">
            <span
              :class="
                row.side === 'B' ? 'g-price-up-color' : 'g-danger-color-light'
              "
            >
              {{ getDirectionText(row) }}
            </span>
          </LabelValue>
          <LabelValue :label="t('size')">
            {{ Number(row.sz) == 0 ? "--" : row.sz }}
          </LabelValue>
          <LabelValue :label="t('reduceOnly')">
            <span>
              {{ row.reduceOnly ? t('yes') : t('no') }}
            </span>
          </LabelValue>
          <LabelValue :label="t('triggerConditions')">
            <span>
              {{ (row as FrontendOrder).triggerCondition || "—" }}
            </span>
          </LabelValue>
          <LabelValue :label="t('cancel')">
            <el-button
              style="padding-left: 0"
              size="small"
              link
              @click="emit('cancelOrder', row)"
              :loading="cancelOrderId === row.oid"
              >{{ t('cancel') }}</el-button
            >
          </LabelValue>
        </MobileGrid>
      </template>
    </show-more>
  </div>
</template>

<script lang="ts" setup>
import { displayCoin } from '@/hooks/usePerpList'
import { formatTime } from "@/utils/formatTime";
import type { FrontendOrder } from "@nktkas/hyperliquid";
import ShowMore from "../ShowMore.vue";
import MobileGrid from "../MobileGrid.vue";
import LabelValue from "../LabelValue.vue";
import useI18n from '@/hooks/useI18n';

const { t } = useI18n();

defineProps<{
  openOrders: FrontendOrder[];
  cancelOrderId: number | null;
}>();

const emit = defineEmits<{
  (e: "cancelOrder", order: FrontendOrder): void;
}>();

const getDirectionText = (order: FrontendOrder) => {
  if (order.reduceOnly) {
    return order.side === "B" ? t("closeShort") : t("closeLong");
  }
  return order.side === "B" ? t("long") : t("short");
};
</script>

<style lang="scss" scoped>
.open-orders {
  :deep(thead th) {
    font-size: 12px;
  }

  :deep(.cell) {
    font-size: 12px;
  }
}

.list-item {
  margin-bottom: 12px;
  border-bottom: 1px solid var(--hc-line);
  padding-bottom: 12px;
}

.default-item {
  justify-content: space-between;
}
</style>
