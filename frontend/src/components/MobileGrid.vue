<template>
  <div class="mobile-grid">
    <slot>
    </slot>
  </div>
</template>

<script lang="ts" setup>
</script>

<style lang="scss" scoped>
.mobile-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
}
</style>