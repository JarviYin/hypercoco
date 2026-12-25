<script setup lang="ts">
defineProps<{
  label: string
  value?: string | number | null
  tone?: 'neutral' | 'accent' | 'up' | 'down' | 'warn' | 'kol' | 'faint'
}>()
</script>

<template>
  <span class="code-badge mono tnum" :class="`tone-${tone ?? 'neutral'}`">[{{ label }}<template v-if="value !== undefined && value !== null && value !== ''">:{{ value }}</template>]</span>
</template>

<style scoped>
.code-badge {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  font-size: 11px;
  line-height: 1;
  letter-spacing: 0.02em;
  white-space: nowrap;
  color: var(--hc-muted);
  border: 1px solid var(--hc-line);
  border-radius: var(--hc-radius-sm);
}
.tone-accent { color: var(--hc-accent); border-color: color-mix(in srgb, var(--hc-accent) 40%, var(--hc-line)); background: var(--hc-accent-soft); }
.tone-up { color: var(--hc-up); border-color: color-mix(in srgb, var(--hc-up) 40%, var(--hc-line)); background: var(--hc-up-soft); }
.tone-down { color: var(--hc-down); border-color: color-mix(in srgb, var(--hc-down) 40%, var(--hc-line)); background: var(--hc-down-soft); }
.tone-warn { color: var(--hc-warn); border-color: color-mix(in srgb, var(--hc-warn) 40%, var(--hc-line)); background: var(--hc-warn-soft); }
.tone-kol { color: var(--hc-accent); border-color: var(--hc-accent); }
.tone-faint { color: var(--hc-faint); }
</style>
