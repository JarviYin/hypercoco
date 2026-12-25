<template>
  <div>
    <el-drawer :model-value="showChangeLeverageSlider" :direction="isMobile ? 'btt' : 'ltr'" @close="emit('close')">
      <template #header>
        <h4>{{ t('adjustLeverage') }}</h4>
      </template>
      <template #default>
        <div class="leverage-container">
          <div class="leverage-title">
            {{ t('adjustTheLeverageUsedFor') }} <span class="leverage-coin mono">{{ displayCoin(coin.universe.name) }}</span>
          </div>

          <div>
            <div class="slide-container">
              <el-slider v-model="leverageValue" :min="1" :max="coin.universe.maxLeverage" :step="1" />
              <div class="leverage-readout mono tnum">{{ leverageValue }}x</div>
            </div>
            <div class="max-info">
              <span>{{ t('maxLeverage') }}: <strong class="mono tnum">{{ coin.universe.maxLeverage }}x</strong></span>
            </div>
          </div>

          <div class="note-info">{{ t('maxLeverageNote') }}</div>
        </div>
      </template>
      <template #footer>
        <div class="g-flex-end" style="gap: 10px; width: 100%;">
          <el-button type="primary" style="width: 100%;" @click="handleChangeLeverage" :loading="isChangingLeverage">{{ t('confirm') }}</el-button>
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
    showChangeLeverageSlider: boolean
    coin: PerpItem
    assetData: ActiveAssetData
}>();

const emit = defineEmits<{
    (e: 'close'): void
    (e: 'success'): void
}>();

const { changeLeverage } = useChange()
const { isMobile } = useMobile()
const leverageValue = ref(props.assetData.leverage.value)
const isChangingLeverage = ref(false)

const handleChangeLeverage = async () => {
  try {
    isChangingLeverage.value = true
    const { leverage } = props.assetData || {}
    if (!leverage) {
      throw new Error('Leverage not found')
    }
    if (leverageValue.value === leverage.value) {
      emit('close')
      return
    }
    await changeLeverage(props.coin.assetId, leverage.type === 'cross', leverageValue.value)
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
.leverage-container {
  color: var(--hc-ink);
  font-family: var(--hc-font-ui);
  font-size: 13.5px;
  display: block;
}

.leverage-title {
  margin-bottom: 24px;
  color: var(--hc-ink);
}

.leverage-coin {
  color: var(--hc-accent);
  font-weight: 600;
}

.leverage-readout {
  flex-shrink: 0;
  min-width: 38px;
  text-align: right;
  font-weight: 600;
  color: var(--hc-ink);
}

.slide-container {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}

.max-info {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--hc-muted);
  margin-top: 10px;
}

.note-info {
  color: var(--hc-down);
  background: var(--hc-down-soft);
  font-size: 12px;
  line-height: 1.5;
  margin-top: 24px;
  border: 1px solid var(--hc-down);
  padding: 10px 12px;
  border-radius: var(--hc-radius, 3px);
}

.mono {
  font-family: var(--hc-font-mono);
}

.tnum {
  font-variant-numeric: tabular-nums;
}
</style>
