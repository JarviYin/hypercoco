<script setup lang="ts">
defineProps<{ title: string; prompt?: string; meta?: string; padded?: boolean }>()
</script>

<template>
  <section class="t-pane">
    <header class="t-pane-head">
      <span class="t-prompt mono">{{ prompt ?? '>_' }}</span>
      <span class="t-title mono">{{ title }}</span>
      <span v-if="meta" class="t-meta mono tnum">{{ meta }}</span>
      <span class="t-spacer" />
      <slot name="actions" />
    </header>
    <div class="t-pane-body" :class="{ padded: padded !== false }">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.t-pane { border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg); min-width: 0; display: flex; flex-direction: column; }
.t-pane-head { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px; border-bottom: 1px solid var(--hc-line); background: var(--hc-surface-2); font-size: 11px; letter-spacing: 0.04em; }
.t-prompt { color: var(--hc-accent); }
.t-title { color: var(--hc-ink); font-weight: 600; text-transform: uppercase; }
.t-meta { color: var(--hc-faint); }
.t-spacer { flex: 1; }
.t-pane-body { min-height: 0; flex: 1; }
.t-pane-body.padded { padding: 10px; }
</style>
