<template>
  <div>
    <div class="g-flex-center tp-sl-container" style="gap: 10px; margin-top: 10px">
      <el-input
        :model-value="tpPrice"
        @update:model-value="tpPriceChange"
        :placeholder="t('tpslTakeProfitPrice')"
        type="number"
        class="g-no-arrows"
      >
        <template #prepend>
          <div class="g-flex-center" style="gap: 5px">TP</div>
        </template>
      </el-input>
      <el-input
        :model-value="tpGainPercent"
        @update:model-value="tpGainPercentChange"
        :placeholder="t('tpslGain')"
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
    <div class="g-flex-center tp-sl-container" style="gap: 10px; margin-top: 10px">
      <el-input
        :model-value="slPrice"
        @update:model-value="slPriceChange"
        :placeholder="t('tpslStopLossPrice')"
        type="number"
        class="g-no-arrows"
      >
        <template #prepend>
          <div class="g-flex-center" style="gap: 5px; background-color: transparent;">SL</div>
        </template>
      </el-input>
      <el-input
        :model-value="slLossPercent"
        @update:model-value="slLossPercentChange"
        :placeholder="t('tpslLoss')"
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
</template>

<script lang="ts" setup>
import useTpSl from "@/hooks/useTpSl";
import useI18n from "@/hooks/useI18n";

const { t } = useI18n();

const props = defineProps<{
  tpPrice: string | number;
  slPrice: string | number;
  tpGainPercent: string | number;
  slLossPercent: string | number;
  isLong: boolean;
  isLimit?: boolean;
  limitPrice?: string | number;
  markPx?: string;
  leverage?: number;
}>();

const emit = defineEmits<{
  (e: "update:tpPrice", value: string | number): void;
  (e: "update:tpGainPercent", value: string | number): void;
  (e: "update:slPrice", value: string | number): void;
  (e: "update:slLossPercent", value: string | number): void;
}>();

const {
  getTakeProfitPriceFromGainPercent,
  getStopLossPriceFromLossPercent,
  getTakeProfitGainPercentFromPrice,
  getStopLossLossPercentFromPrice,
} = useTpSl();

const referencePrice = () => props.isLimit ? Number(props.limitPrice) : Number(props.markPx);

const tpPriceChange = (value: string | number) => {
  const numericValue = Number(value);
  const gainPercent = getTakeProfitGainPercentFromPrice(
    numericValue,
    referencePrice(),
    Number(props.leverage),
    props.isLong,
  );
  emit("update:tpPrice", value);
  emit("update:tpGainPercent", gainPercent);
};

const slPriceChange = (value: string | number) => {
  const numericValue = Number(value);
  const lossPercent = getStopLossLossPercentFromPrice(
    numericValue,
    referencePrice(),
    Number(props.leverage),
    props.isLong,
  );
  emit("update:slPrice", value);
  emit("update:slLossPercent", lossPercent);
};

const tpGainPercentChange = (value: string | number) => {
  const price = getTakeProfitPriceFromGainPercent(
    Number(value),
    referencePrice(),
    Number(props.leverage),
    props.isLong,
  );
  emit("update:tpGainPercent", value);
  emit("update:tpPrice", price);
};

const slLossPercentChange = (value: string | number) => {
  const price = getStopLossPriceFromLossPercent(
    Number(value),
    referencePrice(),
    Number(props.leverage),
    props.isLong,
  );
  emit("update:slLossPercent", value);
  emit("update:slPrice", price);
};
</script>

<style lang="scss" scoped>
:deep(.el-input__inner) {
  font-family: var(--hc-font-mono);
  font-variant-numeric: tabular-nums;
}

:deep(.el-input-group__append) {
  padding-left: 10px;
  padding-right: 10px;
}

:deep(.el-input-group__prepend) {
  padding-left: 10px;
  padding-right: 10px;
}

.tp-sl-container {
  @include mobile {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 10px;
  }
}
</style>
