<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  value: number | string | null | undefined
  formatted?: string
  prefix?: string
  suffix?: string
  signed?: boolean
}>()

const flash = ref<'' | 'hc-flash-up' | 'hc-flash-down'>('')
let timer: ReturnType<typeof setTimeout> | undefined
const num = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(v))

watch(
  () => props.value,
  (next, prev) => {
    const a = num(next)
    const b = num(prev)
    if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return
    flash.value = ''
    // restart the CSS animation on consecutive ticks
    requestAnimationFrame(() => {
      flash.value = a > b ? 'hc-flash-up' : 'hc-flash-down'
      clearTimeout(timer)
      timer = setTimeout(() => { flash.value = '' }, 420)
    })
  },
)

const text = computed(() => {
  if (props.formatted !== undefined) return props.formatted
  const n = num(props.value)
  if (!Number.isFinite(n)) return '—'
  return `${props.signed && n > 0 ? '+' : ''}${n}`
})
</script>

<template>
  <span class="tick-number mono tnum" :class="flash">{{ prefix }}{{ text }}{{ suffix }}</span>
</template>

<style scoped>
.tick-number {
  display: inline-block;
  border-radius: var(--hc-radius-sm);
  padding: 0 2px;
  margin: 0 -2px;
}
</style>
