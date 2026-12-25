<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { usePerpList } from '@/hooks/usePerpList'

// Derives liveness from the shared allMids-backed stockList + perpList: each
// re-computation is a WS tick. Displays live tick count (never 00ms).
const { perpList, stockList } = usePerpList()
const lastTick = ref(0)
const ticks = ref(0)
const now = ref(Date.now())

watch(
  [stockList, perpList],
  ([stocks, perps]) => {
    if (!stocks.length && !perps.length) return
    ticks.value += 1
    lastTick.value = Date.now()
  },
  { immediate: true },
)
const timer = setInterval(() => { now.value = Date.now() }, 1000)
onBeforeUnmount(() => clearInterval(timer))

const live = computed(() => lastTick.value > 0 && now.value - lastTick.value < 15000)
const text = computed(() =>
  live.value ? `[WS:LIVE · ONCHAIN · ${ticks.value}t]` : '[WS:SYNCING]',
)
</script>

<template>
  <span class="ws-hb mono tnum" :class="{ live }">
    <i class="dot" />{{ text }}
  </span>
</template>

<style scoped>
.ws-hb { display: inline-flex; align-items: center; gap: 6px; font-size: 10.5px; letter-spacing: 0.03em; color: var(--hc-faint); white-space: nowrap; }
.ws-hb.live { color: var(--hc-muted); }
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-warn); }
.live .dot { background: var(--hc-up); animation: hc-pulse 1.6s ease-in-out infinite; }
</style>
