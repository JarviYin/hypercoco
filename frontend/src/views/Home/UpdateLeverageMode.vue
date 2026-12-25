<template>
  <div>
    <el-drawer :model-value="showChangeLeverageMode" :direction="isMobile ? 'btt' : 'ltr'" @close="emit('close')">
      <template #header>
        <h4>{{displayCoin(coin.universe.name)}}-USD {{ t('marginMode') }}</h4>
      </template>
      <template #default>
        <div>
          <!-- isolated-only assets (most stocks) can't use cross — hide it
               instead of letting HL reject with a raw English error -->
          <div
            v-if="!coin.universe.onlyIsolated"
            class="leverage-box"
            :class="{ 'is-selected': leverageMode === 'cross' }"
            @click="leverageMode = 'cross'"
          >
            <el-radio v-model="leverageMode" value="cross">{{ t('cross') }}</el-radio>
            <div class="leverage-desc">{{ t('crossDescription') }}</div>
          </div>
          <div
            class="leverage-box"
            :class="{ 'is-selected': leverageMode === 'isolated' }"
            @click="leverageMode = 'isolated'"
          >
            <el-radio v-model="leverageMode" value="isolated">{{ t('isolated') }}</el-radio>
            <div class="leverage-desc">{{ t('isolatedDescription') }}</div>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="g-flex-end" style="gap: 10px; width: 100%;">
            <el-button type="primary" style="width: 100%;" @click="handleChangeLeverageMode" :loading="isChangingLeverage">{{ t('confirm') }}</el-button>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<script lang="ts" setup>
import { ref } from 'vue';
import type { PerpItem } from '@/types'
import { displayCoin } from '@/hooks/usePerpList';
import { useChange } from '@/hooks';
import { ElMessage } from 'element-plus';
import type { ActiveAssetData } from "@nktkas/hyperliquid"
import { useMobile } from '@/hooks'
import useI18n from '@/hooks/useI18n';
const { t } = useI18n();

const props = defineProps<{
    showChangeLeverageMode: boolean
    coin: PerpItem
    assetData: ActiveAssetData
}>();

const emit = defineEmits<{
    (e: 'close'): void
    (e: 'success'): void
}>();

const { changeLeverage } = useChange()
const { isMobile } = useMobile()

const leverageMode = ref<'cross' | 'isolated'>(props.assetData.leverage.type)
const isChangingLeverage = ref(false)

const handleChangeLeverageMode = async () => {
  try {
    isChangingLeverage.value = true
    const { leverage } = props.assetData || {}
    if (!leverage) {
      throw new Error('Leverage not found')
    }
    if (leverageMode.value === leverage.type) {
      emit('close')
      return
    }
    await changeLeverage(props.coin.assetId, leverageMode.value === 'cross', leverage.value)
    emit('success')
  } catch (error) {
    console.error(error)
    ElMessage.error((error as Error).message || t('errChangeLeverageFailed'))
  } finally {
    isChangingLeverage.value = false
  }
}
</script>

<style lang="scss" scoped>
.leverage-box {
  border: 1px solid var(--hc-line);
  border-radius: var(--hc-radius, 3px);
  padding: 12px 14px;
  cursor: pointer;
  font-family: var(--hc-font-ui);
  font-size: 12.5px;
  line-height: 1.5;
  margin-bottom: 12px;
  color: var(--hc-muted);
  background: var(--hc-surface-2);
  transition: border-color 120ms ease, background-color 120ms ease;

  &:hover {
    border-color: var(--hc-line-strong);
  }

  &.is-selected {
    border-color: var(--hc-accent);
    background: var(--hc-accent-soft);
  }
}

.leverage-desc {
  margin-top: 6px;
  color: var(--hc-muted);
}
</style>