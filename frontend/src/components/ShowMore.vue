<template>
  <div class="show-more">
    <div class="default-content-wrapper">
      <div class="default-content">
        <slot></slot>
      </div>
      <el-icon class="show-more-icon" v-if="showMore" @click="showMore = false">
        <ArrowUp />
      </el-icon>
      <el-icon class="show-more-icon" v-else @click="showMore = true">
        <ArrowDown />
      </el-icon>
    </div>
    <div class="more-content-wrapper" v-if="showMore">
      <slot name="more"></slot>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref } from 'vue'
import { ArrowDown, ArrowUp } from '@element-plus/icons-vue'

const showMore = ref(false)
</script>

<style lang="scss" scoped>
.default-content-wrapper {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;

  .default-content {
    flex: 1;
    min-width: 0;
  }

  .show-more-icon {
    cursor: pointer;
    font-size: 16px;
    color: var(--hc-muted);
    transition: color 120ms ease;

    &:hover {
      color: var(--hc-ink);
    }
  }
}

.more-content-wrapper {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--hc-line);
}
</style>
