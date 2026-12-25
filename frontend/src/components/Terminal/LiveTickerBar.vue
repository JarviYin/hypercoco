<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { usePerpList, displayCoin } from '@/hooks/usePerpList'
import { fmtPrice, fmtPct } from '@/utils/format'
import TickNumber from './TickNumber.vue'

const { perpList, stockList } = usePerpList()
const router = useRouter()

const WATCH_RWA = ['NVDA', 'TSLA', 'AAPL', 'MSTR', 'COIN', 'TSM', 'GOLD', 'SILVER', 'CL', 'XYZ100']
const WATCH_CRYPTO = ['BTC', 'ETH']

const flashByKey = ref<Record<string, 'hc-tick-up' | 'hc-tick-down'>>({})
const prevPxByKey = new Map<string, number>()

const items = computed(() => {
  const rwaBy = new Map(stockList.value.map((p) => [displayCoin(p.universe.name).toUpperCase(), p]))
  const pickedRwa = WATCH_RWA.map((c) => rwaBy.get(c)).filter(Boolean) as typeof stockList.value
  const rwaList = (pickedRwa.length ? pickedRwa : stockList.value.slice(0, 8)).map((p) => ({
    coin: displayCoin(p.universe.name),
    venue: 'xyz' as const,
    isRwa: true,
    px: Number(p.assetCtx.markPx),
    chg: Number(p.change24hPercent),
  }))

  const cryptoBy = new Map(perpList.value.map((p) => [displayCoin(p.universe.name).toUpperCase(), p]))
  const pickedCrypto = WATCH_CRYPTO.map((c) => cryptoBy.get(c)).filter(Boolean) as typeof perpList.value
  const cryptoList = (pickedCrypto.length ? pickedCrypto : perpList.value.slice(0, 2)).map((p) => ({
    coin: displayCoin(p.universe.name),
    venue: 'core' as const,
    isRwa: false,
    px: Number(p.assetCtx.markPx),
    chg: Number(p.change24hPercent),
  }))

  return [...rwaList, ...cryptoList]
})

watch(items, (list) => {
  for (const it of list) {
    const key = `${it.venue}-${it.coin}`
    const prev = prevPxByKey.get(key)
    if (prev !== undefined && Number.isFinite(it.px) && it.px !== prev) {
      const dir = it.px > prev ? 'hc-tick-up' : 'hc-tick-down'
      flashByKey.value = { ...flashByKey.value, [key]: dir }
      setTimeout(() => {
        const next = { ...flashByKey.value }
        delete next[key]
        flashByKey.value = next
      }, 480)
    }
    if (Number.isFinite(it.px)) prevPxByKey.set(key, it.px)
  }
})
</script>

<template>
  <div v-if="items.length" class="ticker-bar" aria-label="Live prices">
    <div class="ticker-inner safe-container">
      <button
        v-for="it in items"
        :key="`${it.venue}-${it.coin}`"
        type="button"
        class="tk mono tnum"
        :class="flashByKey[`${it.venue}-${it.coin}`]"
        @click="router.push(`/trade/${it.venue}/${it.coin}`)"
      >
        <span class="tk-coin">{{ it.coin }}</span>
        <TickNumber :value="it.px" :formatted="fmtPrice(it.px)" />
        <span :class="it.chg >= 0 ? 'up' : 'down'">{{ fmtPct(it.chg, { signed: true }) }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.ticker-bar { flex-shrink: 0; border-bottom: 1px solid var(--hc-line); background: var(--hc-bg); overflow: hidden; }
.ticker-inner { display: flex; gap: 18px; height: 26px; align-items: center; overflow-x: auto; scrollbar-width: none; }
.ticker-inner::-webkit-scrollbar { display: none; }
.tk { display: inline-flex; gap: 5px; align-items: center; background: transparent; border: 0; padding: 1px 4px; border-radius: var(--hc-radius-sm); font-size: 11px; color: var(--hc-ink); cursor: pointer; white-space: nowrap; }
.tk:hover .tk-coin { color: var(--hc-accent); }
.tk-coin { color: var(--hc-muted); font-weight: 600; }
.up { color: var(--hc-up); }
.down { color: var(--hc-down); }
</style>
