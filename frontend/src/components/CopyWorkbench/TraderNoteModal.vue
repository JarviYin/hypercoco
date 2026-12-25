<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElButton, ElDialog, ElInput, ElMessage } from 'element-plus'
import { useTraderNotes } from '@/composables/useTraderNotes'
import { shortAddr } from '@/utils/format'

const props = defineProps<{
  open: boolean
  address: string | null
  defaultLabel?: string
  isZh: boolean
}>()

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void
  (e: 'saved'): void
}>()

const { getTraderNote, saveTraderNote, deleteTraderNote } = useTraderNotes()

const aliasInput = ref('')
const noteInput = ref('')
const saving = ref(false)

const visible = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
})

watch(
  () => [props.open, props.address],
  ([isOpen]) => {
    if (!isOpen || !props.address) return
    const existing = getTraderNote(props.address)
    aliasInput.value = existing?.alias ?? ''
    noteInput.value = existing?.note ?? ''
  },
  { immediate: true },
)

async function handleSave() {
  if (!props.address) return
  saving.value = true
  try {
    await saveTraderNote(props.address, aliasInput.value.trim(), noteInput.value.trim())
    ElMessage.success(props.isZh ? '备注已保存' : 'Trader note saved')
    visible.value = false
    emit('saved')
  } catch (e) {
    ElMessage.error((e as Error).message)
  } finally {
    saving.value = false
  }
}

async function handleClear() {
  if (!props.address) return
  saving.value = true
  try {
    await deleteTraderNote(props.address)
    aliasInput.value = ''
    noteInput.value = ''
    ElMessage.success(props.isZh ? '已清除备注' : 'Trader note cleared')
    visible.value = false
    emit('saved')
  } catch (e) {
    ElMessage.error((e as Error).message)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="isZh ? '交易员备注与自定义名称' : 'Trader Alias & Strategy Notes'"
    width="min(460px, 94vw)"
    destroy-on-close
  >
    <div v-if="address" class="tn-body">
      <div class="tn-target mono">
        <span class="is-faint">{{ defaultLabel || shortAddr(address) }}</span>
        <span class="is-muted">{{ shortAddr(address) }}</span>
      </div>

      <div class="tn-field">
        <label>{{ isZh ? '备注名称（最多 40 字）' : 'Custom Alias (max 40 chars)' }}</label>
        <el-input
          v-model="aliasInput"
          maxlength="40"
          show-word-limit
          :placeholder="isZh ? '例如：美股低回撤神单' : 'e.g. Low-DD US Stocks Pro'"
        />
      </div>

      <div class="tn-field">
        <label>{{ isZh ? '策略备注（最多 300 字）' : 'Strategy Notes (max 300 chars)' }}</label>
        <el-input
          v-model="noteInput"
          type="textarea"
          :rows="3"
          maxlength="300"
          show-word-limit
          :placeholder="isZh ? '例如：擅长做空高估科技股，回撤控制极好，建议定额 $200' : 'e.g. Shorts overextended tech stocks with tight DD; ideal $200 fixed size'"
        />
      </div>
    </div>

    <template #footer>
      <div class="tn-footer">
        <el-button size="small" :disabled="saving" @click="handleClear">
          {{ isZh ? '清除备注' : 'Clear' }}
        </el-button>
        <div class="tn-footer-right">
          <el-button size="small" @click="visible = false">
            {{ isZh ? '取消' : 'Cancel' }}
          </el-button>
          <el-button size="small" type="primary" :loading="saving" @click="handleSave">
            {{ isZh ? '保存' : 'Save' }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.tn-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-family: var(--hc-font-ui);
}

.tn-target {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  border: 1px solid var(--hc-line);
  border-radius: var(--hc-radius, 3px);
  background: var(--hc-bg);
  font-size: 12px;
}

.tn-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  label {
    font-size: 12px;
    font-weight: 600;
    color: var(--hc-muted);
  }
}

.tn-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.tn-footer-right {
  display: flex;
  gap: 8px;
}

.mono { font-family: var(--hc-font-mono); }
.is-faint { color: var(--hc-faint); }
.is-muted { color: var(--hc-muted); }
</style>
