<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElButton, ElDialog, ElMessage } from 'element-plus'
import useI18n from '@/hooks/useI18n'
import { useMobile } from '@/hooks/useMobile'
import { copyToClipboard } from '@/utils/format'
import {
  buildTelegramShareUrl,
  buildXIntentUrl,
  canNativeSharePng,
  copyPngToClipboard,
  downloadPngBlob,
  generateShareCardPng,
  nativeSharePng,
  openExternalAnchor,
  type ShareCardPayload,
} from '@/utils/shareCard'

const props = defineProps<{
  modelValue: boolean
  payload: ShareCardPayload | null
  filename?: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

const { locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { dialogWidth } = useMobile()

const previewUrl = ref<string | null>(null)
const pngBlob = ref<Blob | null>(null)
const pngFile = ref<File | null>(null)
const generating = ref(false)

function revokePreview(): void {
  if (previewUrl.value) {
    URL.revokeObjectURL(previewUrl.value)
    previewUrl.value = null
  }
}

onBeforeUnmount(() => revokePreview())

watch(
  () => [props.modelValue, props.payload] as const,
  async ([open, payload]) => {
    revokePreview()
    pngBlob.value = null
    pngFile.value = null
    if (!open || !payload) return

    generating.value = true
    try {
      const blob = await generateShareCardPng(payload)
      pngBlob.value = blob
      pngFile.value = new File([blob], props.filename || 'hypercoco-share.png', { type: 'image/png' })
      previewUrl.value = URL.createObjectURL(blob)
    } catch {
      ElMessage.error(isZh.value ? '生成分享图片失败' : 'Failed to generate share card')
    } finally {
      generating.value = false
    }
  },
  { immediate: true },
)

const shareCopy = computed(() => {
  if (!props.payload) return ''
  return (
    props.payload.shareText ||
    (isZh.value
      ? `${props.payload.title} — 24/7 链上金融：美股、原油、黄金与加密资产跟单`
      : `${props.payload.title} — 24/7 On-Chain Finance: US Stocks, Oil, Gold & Crypto`)
  )
})

async function onShareX(): Promise<void> {
  if (!props.payload) return
  if (pngBlob.value) {
    const copied = await copyPngToClipboard(pngBlob.value)
    if (copied) {
      ElMessage.success(
        isZh.value
          ? '图片已复制到剪贴板，可在 X 发帖框中直接粘贴'
          : 'Card image copied — paste directly into your X post',
      )
    }
  }
  openExternalAnchor(buildXIntentUrl(shareCopy.value, props.payload.url))
}

function onShareTelegram(): void {
  if (!props.payload) return
  openExternalAnchor(buildTelegramShareUrl(props.payload.url, shareCopy.value))
}

async function onCopyImage(): Promise<void> {
  if (!pngBlob.value) return
  const ok = await copyPngToClipboard(pngBlob.value)
  if (ok) {
    ElMessage.success(isZh.value ? '图片已复制' : 'Image copied to clipboard')
  } else {
    downloadPngBlob(pngBlob.value, props.filename || 'hypercoco-share.png')
    ElMessage.info(isZh.value ? '已下载 PNG 图片' : 'PNG downloaded')
  }
}

async function onDownloadOrNative(): Promise<void> {
  if (!pngBlob.value) return
  if (pngFile.value && canNativeSharePng(pngFile.value)) {
    const shared = await nativeSharePng(pngFile.value, props.payload?.title, shareCopy.value)
    if (shared) return
  }
  downloadPngBlob(pngBlob.value, props.filename || 'hypercoco-share.png')
  ElMessage.success(isZh.value ? 'PNG 已保存' : 'PNG saved')
}

async function onCopyLink(): Promise<void> {
  if (!props.payload) return
  const ok = await copyToClipboard(props.payload.url)
  if (ok) ElMessage.success(isZh.value ? '链接已复制' : 'Link copied')
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="isZh ? '分享链上战绩 / 邀请卡片' : 'Share On-Chain Card'"
    :width="dialogWidth === '90vw' ? '92vw' : '560px'"
    align-center
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="sc-wrap">
      <div class="sc-preview">
        <img v-if="previewUrl" :src="previewUrl" alt="HyperCoco share card" />
        <div v-else class="sc-loading mono">
          {{ generating ? (isZh ? '正在渲染卡片...' : 'RENDERING CARD...') : '' }}
        </div>
      </div>

      <div class="sc-primary-row">
        <el-button type="primary" class="sc-btn" :disabled="!payload" @click="onShareX">
          {{ isZh ? '分享到 X (附带链接)' : 'Share to X' }}
        </el-button>
        <el-button class="sc-btn sc-tg" :disabled="!payload" @click="onShareTelegram">
          {{ isZh ? '分享到 Telegram' : 'Share to Telegram' }}
        </el-button>
      </div>

      <div class="sc-secondary-row">
        <el-button plain size="small" :disabled="!pngBlob" @click="onCopyImage">
          {{ isZh ? '复制图片' : 'Copy Image' }}
        </el-button>
        <el-button plain size="small" :disabled="!pngBlob" @click="onDownloadOrNative">
          {{ isZh ? '保存 PNG' : 'Download PNG' }}
        </el-button>
        <el-button plain size="small" :disabled="!payload" @click="onCopyLink">
          {{ isZh ? '复制链接' : 'Copy Link' }}
        </el-button>
      </div>

      <p class="sc-hint">
        {{
          isZh
            ? '点击「分享到 X」会自动复制卡片图片到剪贴板，发帖时直接粘贴即可附带图片。'
            : 'Sharing to X copies the card PNG to your clipboard so you can paste it straight into your post.'
        }}
      </p>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.sc-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-family: var(--hc-font-ui);
}

.sc-preview {
  width: 100%;
  aspect-ratio: 16 / 9;
  background: var(--hc-surface-2);
  border: 1px solid var(--hc-line-strong);
  border-radius: var(--hc-radius);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
}

.sc-loading {
  font-size: 12px;
  color: var(--hc-muted);
}

.sc-primary-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.sc-btn {
  width: 100%;
  height: 36px;
  margin: 0 !important;
}

.sc-tg {
  border-color: var(--hc-line-strong);
  color: var(--hc-ink);
}

.sc-secondary-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;

  :deep(.el-button) {
    margin: 0 !important;
  }
}

.sc-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--hc-muted);
  text-align: center;
}

@media (max-width: 520px) {
  .sc-primary-row {
    grid-template-columns: 1fr;
  }
}
</style>
