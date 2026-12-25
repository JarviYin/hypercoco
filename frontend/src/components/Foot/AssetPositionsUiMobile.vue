<template>
  <div class="asset-positions-mobile">
    <div
      class="list-item"
      v-for="row in assetPositionsWithTpLsOpenOrders"
      :key="row.position.coin"
    >
      <show-more>
        <template #default>
          <div class="g-flex default-item">
            <div
              class="g-flex"
              :class="{ 'g-price-up-color': Number((row as AssetPosition).position.szi) > 0, 'g-danger-color-light': Number((row as AssetPosition).position.szi) < 0 }"
              style="gap: 5px; flex-wrap: wrap; flex: 1;"
            >
              <span style="font-weight: 800">{{
                displayCoin((row as AssetPosition).position.coin)
              }}</span>
              <el-tag
                :type="Number((row as AssetPosition).position.szi) > 0 ? 'primary' : 'danger'"
                size="small"
                >{{ (row as AssetPosition).position.leverage.value }}x</el-tag
              >
            </div>
            <LabelValue :label="t('size')" style="flex: 1;">
              <span
                :class="{ 'g-price-up-color': Number((row as AssetPosition).position.szi) > 0, 'g-error-color': Number((row as AssetPosition).position.szi) < 0 }"
                >{{ Math.abs(Number((row as AssetPosition).position.szi)) }}</span
              >
            </LabelValue>
            <LabelValue :label="t('unrealizedPnl')" style="flex: 1;">
              <span
                class="mono tnum"
                :class="{ 'g-price-up-color': Number((row as AssetPosition).position.unrealizedPnl) > 0, 'g-error-color': Number((row as AssetPosition).position.unrealizedPnl) < 0 }"
              >
                {{ fmtSignedUsd(Number((row as AssetPosition).position.unrealizedPnl)) }}
                ({{ fmtSignedPct(Number((row as AssetPosition).position.returnOnEquity) * 100) }})
              </span>
            </LabelValue>
          </div>
        </template>
        <template #more>
          <MobileGrid>
            <LabelValue :label="t('direction')">
              <div
                class="g-flex"
                :class="{ 'g-price-up-color': Number((row as AssetPosition).position.szi) > 0, 'g-danger-color-light': Number((row as AssetPosition).position.szi) < 0 }"
                style="gap: 5px"
              >
                <span
                  :class="{ 'g-price-up-color': Number((row as AssetPosition).position.szi) > 0, 'g-danger-color-light': Number((row as AssetPosition).position.szi) < 0 }"
                  >{{
                    Number((row as AssetPosition).position.szi) > 0
                      ? t("long")
                      : t("short")
                  }}</span
                >
              </div>
            </LabelValue>
            <LabelValue :label="t('positionValue')">
              ${{
                Number((row as AssetPosition).position.positionValue).toFixed(2)
              }}
            </LabelValue>
            <LabelValue :label="t('entryPrice')">
              {{ (row as AssetPosition).position.entryPx }}
            </LabelValue>
            <LabelValue :label="t('markPrice')">
              {{ getMarkPrice(row) }}
            </LabelValue>
            <LabelValue :label="t('liquidationPrice')">
              <span
                class="mono tnum"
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
                    ? Number(
                        (row as AssetPosition).position.liquidationPx
                      ).toPrecision(7)
                    : "—"
                }}
              </span>
            </LabelValue>
            <LabelValue :label="isZh ? '资金费' : 'Funding'">
              <span
                class="mono tnum"
                :class="netFunding(row) > 0 ? 'g-price-up-color' : netFunding(row) < 0 ? 'g-error-color' : ''"
              >
                {{ fmtSignedUsd(netFunding(row)) }}
              </span>
            </LabelValue>
            <LabelValue :label="t('marginUsed')">
              <div class="g-flex" style="gap: 5px">
                <div>
                  ${{
                    Number((row as AssetPosition).position.marginUsed).toFixed(
                      2
                    )
                  }} ({{ t((row as AssetPosition).position.leverage.type) }})
                </div>
                <el-icon
                  v-if="(row as AssetPosition).position.leverage.type === 'isolated'"
                  class="g-main-color"
                  style="cursor: pointer; font-size: 14px"
                  @click="emit('adjustMargin', row)"
                  ><EditPen
                /></el-icon>
              </div>
            </LabelValue>
            <LabelValue :label="t('close')">
              <div class="g-flex" style="gap: 2px">
                <el-button
                  style="padding-left: 0"
                  link
                  @click="emit('closePosition', row, true)"
                  size="small"
                  >{{ t('limit') }}</el-button
                >
                <el-button
                  link
                  @click="emit('closePosition', row, false)"
                  size="small"
                  style="margin-left: 0"
                  >{{ t('market') }}</el-button
                >
              </div>
            </LabelValue>
            <LabelValue :label="t('tpSl')">
              <div class="g-flex" style="gap: 5px; align-items: center;">
                <div
                  v-if="(row as AssetPositionWithTpLsOpenOrder).tpLsOpenOrder.length === 0"
                  class="mono"
                >
                  -- / --
                </div>
                <button
                  v-else
                  type="button"
                  class="tpsl-mobile-btn mono tnum"
                  @click="emit('viewTpLsOrders')"
                >
                  <span :class="(row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.tpPrice ? 'g-price-up-color' : ''">
                    {{ (row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.tpPrice ?? '--' }}
                  </span>
                  <span> / </span>
                  <span :class="(row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slPrice ? 'g-error-color' : ''">
                    {{ (row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slPrice ?? '--' }}<template v-if="((row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slCount ?? 0) > 1"> ({{ (row as AssetPositionWithTpLsOpenOrder).tpSlSummary?.slCount }})</template>
                  </span>
                </button>
                <el-icon
                  class="g-main-color"
                  style="font-size: 14px; cursor: pointer"
                  @click="emit('adjustTpLs', row)"
                  ><EditPen
                /></el-icon>
              </div>
            </LabelValue>
          </MobileGrid>
          <el-button
            class="share-btn"
            type="primary"
            plain
            size="small"
            @click="openShare(row)"
          >
            {{ t('sharePnl') }}
          </el-button>
        </template>
      </show-more>
    </div>
    <PositionShareDialog v-model="shareOpen" :pos="sharePos" />
  </div>
</template>

<script lang="ts" setup>
import type { AssetPosition, FrontendOrder } from "@nktkas/hyperliquid";
import { EditPen } from "@element-plus/icons-vue";
import { usePerpList, displayCoin } from "@/hooks";
import { computed, ref } from "vue";
import ShowMore from "../ShowMore.vue";
import MobileGrid from "../MobileGrid.vue";
import LabelValue from "../LabelValue.vue";
import PositionShareDialog from "../PositionShareDialog.vue";
import { type SharePos } from "@/hooks/usePositionShare";
import type { PositionTpSlSummary } from "@/utils/positionTpSl";
import useI18n from '@/hooks/useI18n';

const { t, locale } = useI18n();
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'));

const fmtSignedUsd = (val: number): string => {
  const n = Number(val);
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '$0.00';
  return `${n > 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
};

const fmtSignedPct = (val: number): string => {
  const n = Number(val);
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return '0.00%';
  return `${n > 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}%`;
};

const netFunding = (row: AssetPosition): number => {
  const paid = Number(row.position.cumFunding?.sinceOpen ?? 0);
  return Number.isFinite(paid) ? -paid : 0;
};

const shareOpen = ref(false);
const sharePos = ref<SharePos | null>(null);

const openShare = (row: AssetPositionWithTpLsOpenOrder) => {
  const p = row.position;
  sharePos.value = {
    displayCoin: displayCoin(p.coin),
    isLong: Number(p.szi) > 0,
    leverage: Number(p.leverage.value),
    pnlUsd: Number(p.unrealizedPnl),
    pnlPct: Number(p.returnOnEquity) * 100,
    entryPx: p.entryPx,
    markPx: getMarkPrice(row) ?? p.entryPx,
  };
  shareOpen.value = true;
};

const { findMarketMeta } = usePerpList();

interface AssetPositionWithTpLsOpenOrder extends AssetPosition {
  tpLsOpenOrder: FrontendOrder[];
  tpSlSummary?: PositionTpSlSummary;
}

defineProps<{
  assetPositionsWithTpLsOpenOrders: AssetPositionWithTpLsOpenOrder[];
}>();

const emit = defineEmits<{
  (e: "viewTpLsOrders"): void;
  (e: "adjustMargin", row: AssetPosition): void;
  (e: "closePosition", row: AssetPosition, limit: boolean): void;
  (e: "adjustTpLs", row: AssetPosition): void;
}>();

const getMarkPrice = (coin: AssetPosition): string | undefined => {
  const meta = findMarketMeta(coin.position.coin);
  if (meta?.assetCtx.midPx && Number(meta.assetCtx.midPx) > 0) return meta.assetCtx.midPx;
  if (meta?.assetCtx.markPx && Number(meta.assetCtx.markPx) > 0) return meta.assetCtx.markPx;
  const szi = Math.abs(Number(coin.position.szi));
  const posVal = Math.abs(Number(coin.position.positionValue));
  if (szi > 0 && Number.isFinite(posVal) && posVal > 0) return String(posVal / szi);
  return coin.position.entryPx;
};
</script>

<style lang="scss" scoped>
.asset-positions-mobile {
  font-family: var(--hc-font-ui);
}

.list-item {
  margin-bottom: 12px;
  border-bottom: 1px solid var(--hc-line);
  padding-bottom: 12px;
}

.default-item {
  justify-content: space-between;
}

.share-btn {
  margin-top: 8px;
}

.tpsl-mobile-btn {
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
  font-size: 12px;
  color: inherit;
  text-decoration: underline dotted var(--hc-line-strong);
}
</style>
