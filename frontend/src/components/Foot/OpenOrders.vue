<template>
  <div class="open-orders">
    <div v-if="openOrdersLoading && openOrders.length === 0" class="data-state data-state--loading">
      <el-skeleton :rows="3" animated />
    </div>
    <div v-else-if="openOrdersLoadFailed && openOrders.length === 0" class="desk-empty">
      <span class="desk-empty__text">{{ t('dataLoadFailed') }}</span>
      <el-button size="small" @click="() => getOpenOrders({ force: true })">{{ t('commonRetry') }}</el-button>
    </div>
    <div v-else-if="openOrders.length === 0" class="desk-empty">
      <div class="desk-empty__copy">
        <span class="desk-empty__title">{{ t('emptyOrders') }}</span>
        <span class="desk-empty__hint">{{ t('emptyOrdersHint') }}</span>
      </div>
      <el-button size="small" type="primary" @click="goToTrade">
        {{ walletAddress ? t('startTrading') : t('signInToTrade') }}
      </el-button>
    </div>
    <OpenOrdersUiPc v-else-if="!isMobile" :openOrders="openOrders" :cancelOrderId="cancelOrderId" @cancelOrder="cancelOrderHandler" />
    <OpenOrdersUiMobile v-else :openOrders="openOrders" :cancelOrderId="cancelOrderId" @cancelOrder="cancelOrderHandler" />
  </div>
</template>

<script lang="ts" setup>
import useOrder from '../../hooks/useOrder';
import { onMounted, ref, onUnmounted } from 'vue';
import type { FrontendOrder } from '@nktkas/hyperliquid';
import { useMobile } from '@/hooks';
import OpenOrdersUiPc from './OpenOrdersUiPc.vue';
import OpenOrdersUiMobile from './OpenOrdersUiMobile.vue';
import useI18n from '@/hooks/useI18n';
import useWallet from '@/hooks/useWallet';
import { useRouter } from 'vue-router';

const { openOrders, openOrdersLoading, openOrdersLoadFailed, cancelOrder, getOpenOrders } = useOrder()
const { isMobile } = useMobile();
const { t } = useI18n();
const { walletAddress } = useWallet();
const router = useRouter();

const goToTrade = () => {
  router.push(walletAddress.value ? '/trade' : '/login');
};

let intervalGetOpenOrders: ReturnType<typeof setInterval> | null = null

const startInterval = () => {
  if (intervalGetOpenOrders) {
    clearInterval(intervalGetOpenOrders)
  }
  intervalGetOpenOrders = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    void getOpenOrders({ silent: true })
  }, 25000)
}

onMounted(async () => {
  await getOpenOrders({ silent: openOrders.value.length > 0 })
  startInterval()
})

onUnmounted(() => {
  if (intervalGetOpenOrders) clearInterval(intervalGetOpenOrders)
})

const cancelOrderId = ref<number | null>(null)
const cancelOrderHandler = async (order: FrontendOrder) => {
  try {
    cancelOrderId.value = order.oid
    await cancelOrder(order)
    cancelOrderId.value = null
  } catch (error) {
    cancelOrderId.value = null
  }
}
</script>

<style lang="scss" scoped>
.open-orders {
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
</style>
