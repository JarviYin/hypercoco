<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  ratio: number
  segments?: number
  tone?: 'accent' | 'up' | 'warn' | 'down' | 'split'
  secondaryTone?: 'down' | 'faint'
}>()

const total = computed(() => props.segments ?? 10)
const filled = computed(() => {
  const r = Number.isFinite(props.ratio) ? Math.min(1, Math.max(0, props.ratio)) : 0
  return Math.round(r * total.value)
})
const cls = (i: number) => {
  if (i >= filled.value) return 'off'
  if (props.tone === 'split') return `on-${props.secondaryTone ?? 'down'}`
  return `on-${props.tone ?? 'accent'}`
}
</script>

<template>
  <span class="seg-bar" role="img" :aria-label="`${Math.round((ratio || 0) * 100)}%`">
    <i v-for="i in total" :key="i" :class="cls(i - 1)" />
  </span>
</template>

<style scoped>
.seg-bar { display: inline-flex; gap: 2px; align-items: center; vertical-align: middle; }
.seg-bar i { width: 5px; height: 10px; border-radius: 1px; background: var(--hc-line-strong); }
.on-accent { background: var(--hc-accent) !important; }
.on-up { background: var(--hc-up) !important; }
.on-warn { background: var(--hc-warn) !important; }
.on-down { background: var(--hc-down) !important; }
.on-faint { background: var(--hc-faint) !important; }
</style>
