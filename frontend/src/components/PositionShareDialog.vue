<template>
  <ShareCardModal
    :model-value="modelValue"
    :payload="payload"
    filename="hypercoco-pnl.png"
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>

<script lang="ts" setup>
import { ref, watch } from 'vue'
import useApi from '@/hooks/useApi'
import useWallet from '@/hooks/useWallet'
import ShareCardModal from '@/components/ShareCardModal.vue'
import { buildPositionSharePayload, type SharePos } from '@/hooks/usePositionShare'
import type { ShareCardPayload } from '@/utils/shareCard'

const props = defineProps<{ modelValue: boolean; pos: SharePos | null }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>()

const { api } = useApi()
const { walletAddress } = useWallet()

const payload = ref<ShareCardPayload | null>(null)

async function resolveRefLink(): Promise<string> {
  const origin = window.location.origin
  try {
    const data = await api.get<{ code?: string }>('/api/referral')
    if (data?.code) return `${origin}/?ref=${data.code}`
  } catch {
    /* fall through to address */
  }
  if (walletAddress.value) return `${origin}/?ref=${walletAddress.value}`
  return origin
}

watch(
  () => [props.modelValue, props.pos] as const,
  async ([open, pos]) => {
    if (!open || !pos) {
      payload.value = null
      return
    }
    const refFull = await resolveRefLink()
    payload.value = buildPositionSharePayload(pos, refFull)
  },
  { immediate: true },
)
</script>
