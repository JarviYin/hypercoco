<template>
  <el-dialog
    :model-value="showTpLsDialog"
    :title="t('tpSlForPosition')"
    :width="dialogWidth"
    center
    @close="emit('close')"
  >
    <div class="label-value">
      <div class="label">{{ t('coin') }}:</div>
      <div class="value">{{ displayCoin(assetPosition.position.coin) }}</div>
    </div>
    <div class="label-value">
      <div class="label">{{ t('position') }}:</div>
      <div :class="{ 'g-price-up-color': isLong, 'g-danger-color-light': !isLong }">
        {{ Math.abs(Number(assetPosition.position.szi)) }} {{ displayCoin(assetPosition.position.coin) }}
      </div>
    </div>
    <div class="label-value">
      <div class="label">{{ t('entryPrice') }}:</div>
      <div class="value">{{ assetPosition.position.entryPx }}</div>
    </div>

    <div class="label-value">
      <div class="label">{{ t('markPrice') }}:</div>
      <div class="value">{{ liveMarkPx > 0 ? liveMarkPx : '—' }}</div>
    </div>

    <div>
      <div class="g-flex-center tpsl-row" style="gap: 10px; margin-top: 10px">
        <el-input
          :model-value="tpPriceRef"
          @update:model-value="tpPriceChange"
          :placeholder="t('tpPrice')"
          type="number"
          class="g-no-arrows"
        >
          <template #prepend>
            <div class="g-flex-center" style="gap: 5px">{{ t('tp') }}</div>
          </template>
        </el-input>
        <el-input
          :model-value="tpGainPercentRef"
          @update:model-value="tpGainPercentChange"
          :placeholder="t('gain')"
          type="number"
          class="g-no-arrows"
        >
          <template #append>
            <div class="g-flex-center" style="gap: 5px">
              <div>%</div>
            </div>
          </template>
        </el-input>
      </div>
      <div class="g-flex-center tpsl-row" style="gap: 10px; margin-top: 10px">
        <el-input
          :model-value="slPriceRef"
          @update:model-value="slPriceChange"
          :placeholder="t('slPrice')"
          type="number"
          class="g-no-arrows"
        >
          <template #prepend>
            <div
              class="g-flex-center"
              style="gap: 5px; background-color: transparent"
            >
              {{ t('sl') }}
            </div>
          </template>
        </el-input>
        <el-input
          :model-value="slLossPercentRef"
          @update:model-value="slLossPercentChange"
          :placeholder="t('loss')"
          type="number"
          class="g-no-arrows"
        >
          <template #append>
            <div class="g-flex-center" style="gap: 5px">
              <div>%</div>
            </div>
          </template>
        </el-input>
      </div>
    </div>

    <div class="size-slider">
      <div class="label-value" style="margin-bottom: 10px;">
        <div class="label">{{ t('amount') }}:</div>
      </div>
      <div class="slide-container">
        <el-slider v-model="sizePercent" :marks="marks" />
      </div>
      <div class="size-show">
        <span>{{ orderSize }}</span>
        <span>{{ displayCoin(assetPosition.position.coin) }}</span>

        <div style="flex-shrink: 0; margin-left: 10px;">
          {{ sizePercent }} %
        </div>
      </div>
    </div>

    <template #footer>
      <div>
        <el-button
          style="width: 100%"
          type="primary"
          @click="handleChangeTpLs"
          :loading="isLoading"
          >{{ t('confirm') }}</el-button
        >
        <div class="line"></div>
        <div class="dialog-desc">
            {{ t('tpSlForPositionDescription') }}
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script lang="ts" setup>
import { ref, computed } from "vue";
import useTpSl from "@/hooks/useTpSl";
import type { AssetPosition, OrderParameters } from "@nktkas/hyperliquid";
import { ElMessage } from "element-plus";
import { buildTriggerMarketPrices, quantizePxSz } from "@/utils/order";
import { usePerpList, displayCoin } from '@/hooks'
import { useOrder } from '@/hooks'
import { useMobile } from '@/hooks'
import useI18n from '@/hooks/useI18n';

const { t } = useI18n();

const props = defineProps<{
  showTpLsDialog: boolean;
  assetPosition: AssetPosition;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "success"): void;
}>();

const { findMarketMeta } = usePerpList()
const { placeOrder } = useOrder()
const { dialogWidth } = useMobile()

const tpPriceRef = ref<number | string>("");
const slPriceRef = ref<number | string>("");
const tpGainPercentRef = ref<number | string>("");
const slLossPercentRef = ref<number | string>("");
const entryPx = props.assetPosition.position.entryPx;
const leverage = props.assetPosition.position.leverage.value;
const isLoading = ref(false);

const sizePercent = ref(100);
const marks = ref({
  0: "0%",
  25: "25%",
  50: "50%",
  75: "75%",
  100: "100%",
});

const coin = computed(() => {
  return findMarketMeta(props.assetPosition.position.coin)
})

const liveMarkPx = computed(() => {
  const ctxMark = Number(coin.value?.assetCtx.markPx || coin.value?.assetCtx.midPx || 0)
  if (Number.isFinite(ctxMark) && ctxMark > 0) return ctxMark
  const szi = Math.abs(Number(props.assetPosition.position.szi))
  const posVal = Math.abs(Number(props.assetPosition.position.positionValue))
  if (szi > 0 && Number.isFinite(posVal) && posVal > 0) return posVal / szi
  const entry = Number(entryPx)
  return Number.isFinite(entry) && entry > 0 ? entry : 0
})

const isLong = computed(() => {
  return Number(props.assetPosition.position.szi) > 0
})

const orderSize = computed(() => {
  const size = Math.abs(Number(props.assetPosition.position.szi) * (sizePercent.value / 100))
  const { sz } = quantizePxSz(
        size,
        Number(entryPx),
        coin.value?.universe.szDecimals || 0,
        false
        );
  return sz;
});

const {
  getTakeProfitPriceFromGainPercent,
  getStopLossPriceFromLossPercent,
  getTakeProfitGainPercentFromPrice,
  getStopLossLossPercentFromPrice,
  checkTpSl,
} = useTpSl();

const tpPriceChange = (value: number) => {
  tpPriceRef.value = value;
  tpGainPercentRef.value = getTakeProfitGainPercentFromPrice(
    value,
    Number(entryPx),
    Number(leverage),
    isLong.value
  );
};

const slPriceChange = (value: number) => {
  slPriceRef.value = value;
  slLossPercentRef.value = getStopLossLossPercentFromPrice(
    value,
    Number(entryPx),
    Number(leverage),
    isLong.value
  );
};

const tpGainPercentChange = (value: number) => {
  tpGainPercentRef.value = value;
  tpPriceRef.value = getTakeProfitPriceFromGainPercent(
    value,
    Number(entryPx),
    Number(leverage),
    isLong.value
  );
};

const slLossPercentChange = (value: number) => {
  slLossPercentRef.value = value;
  slPriceRef.value = getStopLossPriceFromLossPercent(
    value,
    Number(entryPx),
    Number(leverage),
    isLong.value
  );
};

const handleChangeTpLs = async () => {
  try {
    isLoading.value = true;
    // Validate TP/SL direction against live mark price (fallback entryPx), not
    // static entryPx, so profitable positions can always set break-even stops.
    checkTpSl(Number(tpPriceRef.value), Number(slPriceRef.value), liveMarkPx.value, isLong.value, true);
    if (!coin.value) {
      throw new Error('Decimals not found')
    }

    const orders: OrderParameters["orders"] = [];
    const closingIsBuy = !isLong.value;

    if (tpPriceRef.value) {
      const { triggerPx, limitPx } = buildTriggerMarketPrices({
        triggerPrice: Number(tpPriceRef.value),
        isBuy: closingIsBuy,
        szDecimals: coin.value.universe.szDecimals || 0,
      })
      orders.push({
        a: coin.value.assetId,
        b: closingIsBuy,
        p: limitPx,
        s: orderSize.value,
        r: true,
        t: {
          trigger: {
            isMarket: true,
            triggerPx,
            tpsl: 'tp'
          }
        }
      })
    }

    if (slPriceRef.value) {
      const { triggerPx, limitPx } = buildTriggerMarketPrices({
        triggerPrice: Number(slPriceRef.value),
        isBuy: closingIsBuy,
        szDecimals: coin.value.universe.szDecimals || 0,
      })
      orders.push({
        a: coin.value.assetId,
        b: closingIsBuy,
        p: limitPx,
        s: orderSize.value,
        r: true,
        t: {
          trigger: {
            isMarket: true,
            triggerPx,
            tpsl: 'sl'
          }
        }
      })
    }

    if (orders.length === 0) {
      throw new Error('No orders to place')
    }

    await placeOrder({
      orders,
      grouping: "positionTpsl"
    })
    isLoading.value = false;
    emit("success");
  } catch (error) {
    ElMessage.error(
      (error as Error).message || "Tp/Ls changed failed, Please try again."
    );
  } finally {
    isLoading.value = false;
  }
};
</script>

<style lang="scss" scoped>
.dialog-desc {
  color: var(--hc-muted);
  font-family: var(--hc-font-ui);
  font-size: 12px;
  text-align: center;
  display: block;
  margin-top: 10px;
  margin-bottom: 10px;
  line-height: 1.5;
}

.current-margin {
  color: var(--hc-ink);
  font-size: 12px;
  text-align: left;
  display: block;
  margin-top: 16px;
  margin-bottom: 16px;
}

.label-value {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
  margin-bottom: 14px;
  justify-content: space-between;
  font-size: 13.5px;
  font-family: var(--hc-font-ui);

  .label {
    color: var(--hc-muted);
  }

  .value {
    color: var(--hc-ink);
    font-family: var(--hc-font-mono);
    font-variant-numeric: tabular-nums;
  }
}

.line {
  width: 100%;
  height: 1px;
  background-color: var(--hc-line);
  margin-top: 16px;
}

.tpsl-row {
  @include mobile {
    flex-direction: column;
    align-items: stretch;
  }
}

.size-slider {
  width: 100%;
  margin-top: 22px;
}

.size-show {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 5px;
  margin-top: 22px;
  font-size: 12px;
  font-family: var(--hc-font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--hc-accent);

  .amount-usd {
    color: var(--hc-muted);
  }
}

.slide-container {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 20px;
  width: 98%;
  margin-left: auto;
  margin-right: auto;

  :deep(.el-input-group__append) {
    font-size: 12px;
    width: 20px;
    min-width: 20px;
    background-color: transparent;
    border-left: none;
  }
}
</style>
