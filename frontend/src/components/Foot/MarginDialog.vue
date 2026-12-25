<template>
    <el-dialog :model-value="showMarginDialog" :title="t('adjustMargin')" :width="dialogWidth" center @close="emit('close')">
        <div class="dialog-desc">
            {{ t('adjustMarginDescription') }}
        </div>

        <el-radio-group v-model="marginType" style="margin-top: 20px">
            <el-radio :label="t('add')" value="add" />
            <el-radio :label="t('remove')" value="remove" />
        </el-radio-group>

        <el-input v-model="margin" :placeholder="t('enterAmount')" style="margin-top: 20px"/>

        <div class="current-margin">{{ t('currentMargin') }}: ${{ assetPosition?.position.marginUsed }}</div>

        <template #footer>
            <el-button style="width: 100%;" type="primary" @click="handleChangeMargin" :loading="isLoading">{{ t('confirm') }}</el-button>
        </template>
    </el-dialog>
</template>

<script lang="ts" setup>
import { ref } from 'vue'
import type { AssetPosition } from '@nktkas/hyperliquid'
import { useChange, usePerpList } from '@/hooks'
import { ElMessage } from 'element-plus'
import { checkAmount } from '@/utils/check'
import { useMobile } from '@/hooks'
import useI18n from '@/hooks/useI18n';

const { t } = useI18n();

const props = defineProps<{
  showMarginDialog: boolean
  assetPosition: AssetPosition | null
}>();

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'success'): void
}>();

const { changeMargin } = useChange()
const { findMarketMeta } = usePerpList()
const { dialogWidth } = useMobile()

const margin = ref(0)
const marginType = ref<'add' | 'remove'>('add')
const isLoading = ref(false)

const handleChangeMargin = async () => {
    try {
        isLoading.value = true
        const asset = findMarketMeta(props.assetPosition?.position.coin ?? '')?.assetId
        if (asset === undefined) {
            throw new Error('Asset not found')
        }

        checkAmount(Number(margin.value))
        await changeMargin(asset, margin.value, marginType.value)
        emit('success')
        ElMessage.success(t('msgMarginChanged'))
    } catch (error) {
        ElMessage.error((error as Error).message || t('errMarginChangeFailed'))
    } finally {
        isLoading.value = false
    }
}
</script>

<style lang="scss" scoped>
.dialog-desc {
  color: var(--hc-muted);
  font-family: var(--hc-font-ui);
  font-size: 12.5px;
  line-height: 1.5;
  text-align: center;
  display: block;
}

.current-margin {
  color: var(--hc-ink);
  font-family: var(--hc-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12.5px;
  text-align: left;
  display: block;
  margin-top: 16px;
  margin-bottom: 16px;
}
</style>