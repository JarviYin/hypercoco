<template>
  <div class="home">
    <div v-if="!isAuthenticated && pendingRef" class="ref-banner">
      <span class="ref-dot" aria-hidden="true" />
      <span>{{ t('referralInvitedBy', { code: displayRef }) }}</span>
    </div>

    <section class="home-card">
      <div class="cmd-bar">
        <div class="cmd-tabs" role="tablist" :aria-label="t('marketType')">
          <button type="button" role="tab" class="cmd-tab" :class="{ active: market === 'stocks' }" :aria-selected="market === 'stocks'" @click="market = 'stocks'">
            <span>{{ t('marketStocks') }}</span><span class="cnt mono tnum">{{ stockList.length }}</span>
          </button>
          <button type="button" role="tab" class="cmd-tab" :class="{ active: market === 'crypto' }" :aria-selected="market === 'crypto'" @click="market = 'crypto'">
            <span>{{ t('marketCrypto') }}</span><span class="cnt mono tnum">{{ perpList.length }}</span>
          </button>
        </div>
        <div class="cmd-right"><el-input v-model="search" class="search-input" size="small" clearable :placeholder="t('homeSearchPlaceholder')" /></div>
      </div>

      <div v-if="market === 'stocks'" class="sector-row">
        <button type="button" class="sector-chip" :class="{ active: sector === 'all' }" @click="sector = 'all'">{{ t('sectorAll') }}</button>
        <button v-for="s in STOCK_SECTORS" :key="s.key" type="button" class="sector-chip" :class="{ active: sector === s.key }" @click="sector = s.key">{{ t(s.i18n) }}</button>
      </div>

      <div class="content">
        <div v-if="isLoading && activeList.length === 0" class="loading-container"><el-skeleton :rows="6" animated /></div>
        <div v-else class="coins-container"><PerpList :search="search" :market="market" :sector="sector" /></div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import PerpList from './PerpList.vue'
import { usePerpList } from '@/hooks'
import { STOCK_SECTORS, type StockSector } from '@/utils/stockSectors'
import useAuth from '@/hooks/useAuth'
import useI18n from '@/hooks/useI18n'

const { isLoading, perpList, stockList } = usePerpList()
const { t } = useI18n()
const { isAuthenticated } = useAuth()
const route = useRoute()

const search = ref('')
const market = ref<'crypto' | 'stocks'>(route.query.market === 'crypto' ? 'crypto' : 'stocks')
const sector = ref<StockSector | 'all'>('all')
const activeList = computed(() => (market.value === 'stocks' ? stockList.value : perpList.value))
watch(() => route.query.market, (v) => { if (v === 'stocks' || v === 'crypto') market.value = v })

const pendingRef = computed<string | null>(() => { try { return localStorage.getItem('hc_ref') } catch { return null } })
const displayRef = computed(() => { const r = pendingRef.value; return !r ? '' : /^0x[a-fA-F0-9]{40}$/.test(r) ? `${r.slice(0, 6)}…${r.slice(-4)}` : r })
</script>

<style lang="scss" scoped>
.home { padding: 0 0 28px; font-family: var(--hc-font-ui); }
.ref-banner { display: flex; align-items: center; gap: 8px; margin-top: 10px; padding: 8px 12px; font-size: 12.5px; font-weight: 500; border-radius: var(--hc-radius, 3px); color: var(--hc-up); background: var(--hc-up-soft); border: 1px solid var(--hc-line); }
.ref-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-up); flex-shrink: 0; }
.home-card { display: flex; flex-direction: column; background: var(--hc-bg); }
.cmd-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; border-bottom: 1px solid var(--hc-line); flex-wrap: wrap; }
.cmd-tabs { display: flex; align-items: stretch; gap: 4px; }
.cmd-tab { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 44px; padding: 0 12px; border: 0; background: transparent; color: var(--hc-muted); font-size: 13px; font-weight: 600; cursor: pointer; &:hover, &.active { color: var(--hc-ink); } &.active::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var(--hc-accent); } }
.cnt { padding: 1px 5px; border-radius: 2px; background: var(--hc-surface-2); border: 1px solid var(--hc-line); color: var(--hc-faint); font-size: 11px; font-weight: 500; }
.cmd-tab.active .cnt { color: var(--hc-accent); border-color: var(--hc-line-strong); }
.cmd-right { display: flex; align-items: center; padding: 6px 0; }
.search-input { width: 220px; @include mobile { width: 156px; } }
.sector-row { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 0; border-bottom: 1px solid var(--hc-line); }
.sector-chip { border: 1px solid var(--hc-line); background: transparent; color: var(--hc-muted); border-radius: var(--hc-radius, 3px); padding: 4px 10px; font-size: 12px; font-weight: 500; cursor: pointer; &:hover { border-color: var(--hc-line-strong); color: var(--hc-ink); } &.active { background: var(--hc-accent-soft); border-color: var(--hc-accent); color: var(--hc-accent); font-weight: 600; } }
.content { min-height: 360px; position: relative; }
.loading-container { padding: 24px 0; }
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
</style>
