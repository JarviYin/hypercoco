<template>
  <div class="label-value">
    <span class="label">{{ label }}</span>
    <div class="value">
      <slot></slot>
    </div>
  </div>
</template>

<script lang="ts" setup>
defineProps<{
  label: string
}>()
</script>

<style lang="scss" scoped>
.label-value {
  display: flex;
  flex-direction: column;
  gap: 4px;

  .label {
    font-family: var(--hc-font-ui);
    font-size: 11.5px;
    color: var(--hc-muted);
  }

  .value {
    font-size: 13.5px;
    color: var(--hc-ink);
  }
}
</style>
