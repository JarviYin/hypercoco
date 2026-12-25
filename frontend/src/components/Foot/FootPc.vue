<template>
  <div class="safe-container foot-pc">
    <div class="show-hide-toggle">
      <button type="button" class="toggle-btn" @click="showHideToggle = !showHideToggle">
        <span>{{ showHideToggle ? t('footerHideOrdersPositions') : t('footerShowOrdersPositions') }}</span>
        <span class="toggle-counts mono tnum">
          ({{ assetPositions.length }} / {{ openOrders.length }})
        </span>
      </button>
    </div>
    <FootCom v-if="showHideToggle" />
  </div>
</template>

<script lang="ts" setup>
import { ref } from 'vue'
import FootCom from './FootCom.vue'
import { useAccount, useOrder } from '@/hooks'
import useI18n from '../../hooks/useI18n'

const showHideToggle = ref(false)
const { t } = useI18n()
const { assetPositions } = useAccount()
const { openOrders } = useOrder()
</script>

<style lang="scss" scoped>
.foot-pc {
  border-top: 1px solid var(--hc-line);
  background: var(--hc-bg);
  font-family: var(--hc-font-ui);
}

.show-hide-toggle {
  display: flex;
  align-items: center;
  min-height: 34px;
}

.toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
  border: 0;
  background: transparent;
  color: var(--hc-muted);
  font-family: var(--hc-font-ui);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color 120ms ease;

  &:hover {
    color: var(--hc-accent);
  }
}

.toggle-counts {
  color: var(--hc-faint);
  font-size: 11.5px;
}

.mono {
  font-family: var(--hc-font-mono);
}

.tnum {
  font-variant-numeric: tabular-nums;
}
</style>
