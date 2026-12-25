<template>
  <div class="asset-positions">
    <div v-if="positionsLoading && assetPositionsWithTpLsOpenOrders.length === 0" class="data-state data-state--loading">
      <el-skeleton :rows="3" animated />
    </div>

    <div v-else-if="positionsLoadFailed && assetPositionsWithTpLsOpenOrders.length === 0" class="desk-empty">
      <span class="desk-empty__text">{{ t('dataLoadFailed') }}</span>
      <el-button size="small" @click="() => loadPositions()">{{ t('commonRetry') }}</el-button>
    </div>

    <div v-else-if="assetPositionsWithTpLsOpenOrders.length === 0" class="desk-empty">
      <div class="desk-empty__copy">
        <span class="desk-empty__title">{{ t('emptyPositions') }}</span>
        <span class="desk-empty__hint">{{ t('emptyPositionsHint') }}</span>
      </div>
      <el-button size="small" type="primary" @click="goToTrade">
        {{ walletAddress ? t('startTrading') : t('signInToTrade') }}
      </el-button>
    </div>

    <AssetPositionsUiMobile
      v-else-if="isMobile"
      :assetPositionsWithTpLsOpenOrders="assetPositionsWithTpLsOpenOrders"
      @viewTpLsOrders="emit('viewTpLsOrders')"
      @adjustMargin="adjustMargin"
      @closePosition="closePosition"
      @adjustTpLs="adjustTpLs"
    />

    <AssetPositionsUiPc
      v-else
      :assetPositionsWithTpLsOpenOrders="assetPositionsWithTpLsOpenOrders"
      @viewTpLsOrders="emit('viewTpLsOrders')"
      @adjustMargin="adjustMargin"
      @closePosition="closePosition"
      @adjustTpLs="adjustTpLs"
    />

    <el-dialog
      v-model="limitClosePositionDialogVisible"
      :title="t('limitClose')"
      :width="dialogWidth"
      center
    >
      <div class="dialog-desc">
        {{ t('limitCloseDescription') }}
      </div>
      <el-form label-width="100px" label-position="left">
        <el-form-item :label="t('maxSize')">
          <div class="max-info">
            <span>{{ maxNtlValue }}({{ closeItem ? displayCoin(closeItem.position.coin) : "" }})</span>
            <span>${{ maxUsdValue.toFixed(2) }}(USDC)</span>
          </div>
        </el-form-item>

        <el-form-item :label="t('orderSize')">
          <div class="size-slider">
            <div class="slide-container">
              <el-slider v-model="sizePercent" :marks="marks" />
              <div style="width: 60px; flex-shrink: 0">{{ sizePercent }} %</div>
            </div>
            <div class="size-show">
              <span>{{ orderSize }}</span>
              <span>{{ closeItem ? displayCoin(closeItem.position.coin) : "" }}</span>
              <span class="amount-usd"
                >(${{ orderValue.toFixed(2) }} USDC)</span
              >
            </div>
          </div>
        </el-form-item>
        <el-form-item :label="t('price')">
          <el-input
            v-model="limitPrice"
            :placeholder="t('orderPricePlaceholder')"
          >
            <template #append>USDC</template>
          </el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button
          style="width: 100%"
          type="primary"
          @click="handleLimitClosePosition"
          :loading="isLoading"
          >{{ t('confirm') }}</el-button
        >
      </template>
    </el-dialog>

    <el-dialog
      v-model="marketClosePositionDialogVisible"
      :title="t('marketClose')"
      :width="dialogWidth"
      center
    >
      <div class="dialog-desc">
        {{ t('marketCloseDescription') }}
      </div>
      <el-form label-width="100px" label-position="left">
        <el-form-item :label="t('maxSize')">
          <div class="max-info">
            <span>{{ maxNtlValue }}({{ closeItem ? displayCoin(closeItem.position.coin) : "" }})</span>
            <span>${{ maxUsdValue.toFixed(2) }}(USDC)</span>
          </div>
        </el-form-item>

        <el-form-item :label="t('orderSize')">
          <div class="size-slider">
            <div class="slide-container">
              <el-slider v-model="sizePercent" :marks="marks" />
              <div style="width: 60px; flex-shrink: 0">{{ sizePercent }} %</div>
            </div>
            <div class="size-show">
              <span>{{ orderSize }}</span>
              <span>{{ closeItem ? displayCoin(closeItem.position.coin) : "" }}</span>
              <span class="amount-usd"
                >(${{ orderValue.toFixed(2) }} USDC)</span
              >
            </div>
          </div>
        </el-form-item>
        <el-form-item :label="t('price')">
          {{ t('markPrice') }}: {{ getMarkPrice(closeItem as AssetPosition) }}
        </el-form-item>
        <el-form-item :label="t('closeRealizePnl')">
          <span :class="closeRealizedPnl >= 0 ? 'g-price-up-color' : 'g-danger-color-light'">
            {{ closeRealizedPnl > 0 ? '+' : closeRealizedPnl < 0 ? '-' : '' }}${{ Math.abs(closeRealizedPnl).toFixed(2) }}
          </span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button
          style="width: 100%"
          type="primary"
          @click="handleMarketClosePosition"
          :loading="isLoading"
          >{{ t('confirm') }}</el-button
        >
      </template>
    </el-dialog>

    <MarginDialog
      v-if="AdjustMarginAssetPosition"
      :showMarginDialog="showMarginDialog"
      :assetPosition="AdjustMarginAssetPosition"
      @close="showMarginDialog = false"
      @success="handleChangeMarginSuccess"
    />

    <TpLsDialog
      v-if="showTpLsDialog && AdjustTpLsAssetPosition"
      :showTpLsDialog="showTpLsDialog"
      :assetPosition="AdjustTpLsAssetPosition"
      @close="showTpLsDialog = false"
      @success="handleChangeTpLsSuccess"
    />
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, watch } from "vue";
import { useAccount, useOrder } from "@/hooks";
import type { AssetPosition } from "@nktkas/hyperliquid";
import { usePerpList, displayCoin } from "@/hooks";
import { ElMessage } from "element-plus";
import { quantizePxSz } from "@/utils/order";
import { checkAmount } from "@/utils/check";
import { extractPositionTpSl } from "@/utils/positionTpSl";
import MarginDialog from "./MarginDialog.vue";
import TpLsDialog from "./TpLsDialog.vue";
import { useMobile } from "@/hooks";
import AssetPositionsUiPc from "./AssetPositionsUiPc.vue";
import AssetPositionsUiMobile from "./AssetPositionsUiMobile.vue";
import useI18n from '@/hooks/useI18n';
import useWallet from '@/hooks/useWallet';
import { useRouter } from 'vue-router';

const { t } = useI18n();
const router = useRouter();
const { walletAddress } = useWallet();

const { assetPositions, getClearinghouseState } = useAccount();
const { openOrders, getOpenOrders, placeOrder } = useOrder();
const { findMarketMeta } = usePerpList();
const { isMobile } = useMobile();

const emit = defineEmits<{
  (e: "viewTpLsOrders"): void;
}>();

const marks = ref({
  0: "0%",
  25: "25%",
  50: "50%",
  75: "75%",
  100: "100%",
});

const { dialogWidth } = useMobile();

const sizePercent = ref(100);
const limitPrice = ref(0);

const limitClosePositionDialogVisible = ref(false);
const marketClosePositionDialogVisible = ref(false);
const closeItem = ref<AssetPosition | null>(null);

const reset = () => {
  sizePercent.value = 100;
  limitPrice.value = 0;
};

const isLoading = ref(false);

const maxNtlValue = computed(() => {
  if (!closeItem.value) {
    return 0;
  }
  return Math.abs(Number(closeItem.value.position.szi));
});

const maxUsdValue = computed(() => {
  if (!closeItem.value) {
    return 0;
  }
  return Math.abs(Number(closeItem.value.position.positionValue));
});

// What the user will actually realize when closing — the position's unrealized
// PnL, scaled to the % they're closing. Surfaced in the close dialog so a market
// close is never a blind tap (P0-5).
const closeRealizedPnl = computed(() => {
  const pnl = Number(closeItem.value?.position.unrealizedPnl ?? 0);
  return Number.isFinite(pnl) ? (pnl * sizePercent.value) / 100 : 0;
});

const orderSize = computed(() => {
  return Number.parseFloat(
    Number(maxNtlValue.value * (sizePercent.value / 100)).toPrecision(9)
  );
});

const orderValue = computed(() => {
  if (marketClosePositionDialogVisible.value) {
    return Number(maxUsdValue.value * (sizePercent.value / 100));
  } else {
    return Number(orderSize.value * limitPrice.value)
      ? Number(orderSize.value * limitPrice.value)
      : 0;
  }
});

const assetPositionsWithTpLsOpenOrders = computed(() => {
  return assetPositions.value.map((item) => {
    const tpSl = extractPositionTpSl(item, openOrders.value);
    return { ...item, tpLsOpenOrder: tpSl.allOrders, tpSlSummary: tpSl };
  });
});

const getMarkPrice = (coin: AssetPosition): number | null => {
  const meta = findMarketMeta(coin.position.coin);
  const mid = Number(meta?.assetCtx.midPx);
  if (Number.isFinite(mid) && mid > 0) return mid;
  const mark = Number(meta?.assetCtx.markPx);
  if (Number.isFinite(mark) && mark > 0) return mark;
  const szi = Math.abs(Number(coin.position.szi));
  const posVal = Math.abs(Number(coin.position.positionValue));
  if (szi > 0 && Number.isFinite(posVal) && posVal > 0) return posVal / szi;
  const entry = Number(coin.position.entryPx);
  return Number.isFinite(entry) && entry > 0 ? entry : null;
};

const getDecimals = (coin: AssetPosition) => {
  return findMarketMeta(coin.position.coin)?.universe.szDecimals;
};

const closePosition = (row: AssetPosition, limit: boolean) => {
  closeItem.value = row;
  if (limit) {
    limitClosePositionDialogVisible.value = true;
    limitPrice.value = getMarkPrice(row) ?? 0;
  } else {
    marketClosePositionDialogVisible.value = true;
  }
};

const handleLimitClosePosition = async () => {
  try {
    isLoading.value = true;
    const asset = findMarketMeta(closeItem.value?.position.coin ?? "")?.assetId;
    if (asset === undefined) {
      throw new Error("Asset not found");
    }

    checkAmount(Number(orderSize.value));
    checkAmount(Number(limitPrice.value));

    const decimals = getDecimals(closeItem.value as AssetPosition);
    if (decimals === undefined) {
      throw new Error("Decimals not found");
    }

    const positionIsBuy = Number(closeItem.value?.position.szi) > 0;
    const orderIsBuy = !positionIsBuy;

    const { sz, px } = quantizePxSz(
      Number(orderSize.value),
      Number(limitPrice.value),
      decimals,
      false
    );

    await placeOrder({
      orders: [
        {
          a: asset,
          b: orderIsBuy,
          p: px,
          s: sz,
          r: true,
          t: {
            limit: {
              tif: "Gtc",
            },
          },
        },
      ],
      grouping: "na",
    });
    limitClosePositionDialogVisible.value = false;
    reset();
    ElMessage.success(t("limitCloseOk"));
  } catch (error) {
    ElMessage.error(
      (error as Error).message || "Limit close failed, Please try again."
    );
  } finally {
    isLoading.value = false;
  }
};

const handleMarketClosePosition = async () => {
  try {
    isLoading.value = true;
    const asset = findMarketMeta(closeItem.value?.position.coin ?? "")?.assetId;
    if (asset === undefined) {
      throw new Error("Asset not found");
    }
    checkAmount(Number(orderSize.value));
    const markPrice = getMarkPrice(closeItem.value as AssetPosition);
    if (!markPrice) {
      throw new Error("Mark price not found");
    }
    const positionIsBuy = Number(closeItem.value?.position.szi) > 0;
    const orderIsBuy = !positionIsBuy;
    const price = orderIsBuy
      ? Number(markPrice) * 1.03
      : Number(markPrice) * 0.97;
    const decimals = getDecimals(closeItem.value as AssetPosition);
    if (decimals === undefined) {
      throw new Error("Decimals not found");
    }
    const { sz, px } = quantizePxSz(
      Number(orderSize.value),
      Number(price),
      decimals,
      false
    );

    await placeOrder({
      orders: [
        {
          a: asset,
          b: orderIsBuy,
          p: px,
          s: sz,
          r: true,
          t: {
            limit: {
              tif: "Ioc",
            },
          },
        },
      ],
      grouping: "na",
    });
    marketClosePositionDialogVisible.value = false;
    reset();
    ElMessage.success(t("marketCloseOk"));
  } catch (error) {
    ElMessage.error(
      (error as Error).message || "Market close failed, Please try again."
    );
  } finally {
    isLoading.value = false;
  }
};

const positionsLoading = ref(true);
const positionsLoadFailed = ref(false);

const loadPositions = async () => {
  positionsLoading.value = true;
  positionsLoadFailed.value = false;
  try {
    await getClearinghouseState();
  } catch {
    positionsLoadFailed.value = true;
  } finally {
    positionsLoading.value = false;
  }
};

const goToTrade = () => {
  router.push(walletAddress.value ? '/trade' : '/login');
};

onMounted(loadPositions);
watch(walletAddress, () => {
  void loadPositions();
});

const showMarginDialog = ref(false);
const AdjustMarginAssetPosition = ref<AssetPosition | null>(null);

const adjustMargin = (row: AssetPosition) => {
  showMarginDialog.value = true;
  AdjustMarginAssetPosition.value = row;
};

const handleChangeMarginSuccess = () => {
  showMarginDialog.value = false;
  AdjustMarginAssetPosition.value = null;
  getClearinghouseState();
};

const showTpLsDialog = ref(false);
const AdjustTpLsAssetPosition = ref<AssetPosition | null>(null);

const adjustTpLs = (row: AssetPosition) => {
  showTpLsDialog.value = true;
  AdjustTpLsAssetPosition.value = row;
};

const handleChangeTpLsSuccess = () => {
  showTpLsDialog.value = false;
  AdjustTpLsAssetPosition.value = null;
  getClearinghouseState();
  getOpenOrders();
};
</script>

<style lang="scss" scoped>
.asset-positions {
  font-family: var(--hc-font-ui);

  :deep(thead th) {
    font-size: 12px;
  }

  :deep(.cell) {
    font-size: 12px;
  }
}

.desk-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 14px 16px;
  border: 1px solid var(--hc-line);
  border-radius: var(--hc-radius, 3px);
  background: var(--hc-surface-2);
}

.desk-empty__copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.desk-empty__title {
  color: var(--hc-ink);
  font-size: 13px;
  font-weight: 500;
}

.desk-empty__text,
.desk-empty__hint {
  color: var(--hc-muted);
  font-size: 12px;
}

.data-state--loading {
  padding: 14px 0;
}

.dialog-desc {
  font-size: 12px;
  color: var(--hc-muted);
  text-align: center;
  margin-bottom: 24px;
}

.size-slider {
  width: 100%;
}

.size-show {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 5px;
  margin-top: 25px;
  margin-right: 30px;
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
  justify-content: space-between;
  align-items: center;
  gap: 20px;

  :deep(.el-input-group__append) {
    font-size: 12px;
    width: 20px;
    min-width: 20px;
    background-color: transparent;
    border-left: none;
  }
}

.max-info {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13.5px;
  font-family: var(--hc-font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--hc-ink);
}
</style>
