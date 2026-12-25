<template>
  <div v-if="showStrip" class="safe-container foot-mobile">
    <div class="foot-mobile-bar">
      <button type="button" class="foot-mobile-toggle" @click="expanded = !expanded">
        <span class="foot-mobile-label">
          {{ t('positions') }}
          <b class="mono tnum">({{ assetPositions.length }})</b>
        </span>
        <span class="foot-mobile-sep" aria-hidden="true">·</span>
        <span class="foot-mobile-label">
          {{ t('openOrders') }}
          <b class="mono tnum">({{ openOrders.length }})</b>
        </span>
        <span class="foot-mobile-chevron">{{ expanded ? '▾' : '▴' }}</span>
      </button>
      <router-link to="/assets" class="foot-mobile-link">
        {{ isZh ? '资产' : 'Portfolio' }} →
      </router-link>
    </div>
    <div v-if="expanded" class="foot-mobile-panel">
      <FootCom />
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useAccount, useOrder } from '@/hooks'
import useI18n from '@/hooks/useI18n'
import FootCom from './FootCom.vue'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const route = useRoute()
const { assetPositions } = useAccount()
const { openOrders } = useOrder()

const expanded = ref(false)
// Hide on /assets where Portfolio already renders positions & orders in full
const showStrip = computed(
  () =>
    route.path !== '/assets' &&
    route.path !== '/portfolio' &&
    (assetPositions.value.length > 0 || openOrders.value.length > 0),
)
</script>

<style lang="scss" scoped>
.foot-mobile {
  border-top: 1px solid var(--hc-line);
  background: var(--hc-bg);
  font-family: var(--hc-font-ui);
}

.foot-mobile-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
}

.foot-mobile-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
  border: 0;
  background: transparent;
  color: var(--hc-muted);
  font-family: var(--hc-font-ui);
  font-size: 12px;
  cursor: pointer;

  b {
    color: var(--hc-ink);
    font-weight: 600;
  }
}

.foot-mobile-sep {
  color: var(--hc-line-strong);
}

.foot-mobile-chevron {
  color: var(--hc-faint);
  font-size: 11px;
}

.foot-mobile-link {
  color: var(--hc-accent);
  font-size: 12px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
}

.foot-mobile-panel {
  border-top: 1px solid var(--hc-line);
  padding: 8px 0 12px;
}

.mono {
  font-family: var(--hc-font-mono);
}

.tnum {
  font-variant-numeric: tabular-nums;
}
</style>
