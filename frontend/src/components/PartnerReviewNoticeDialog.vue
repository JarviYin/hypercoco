<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElDialog, ElMessage } from 'element-plus'
import type { PartnerReviewNotice } from '@/composables/usePartnerApplicationWatcher'
import { copyToClipboard } from '@/utils/format'

const props = defineProps<{
  open: boolean
  notice: PartnerReviewNotice | null
  isZh: boolean
}>()

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void
  (e: 'open-apply'): void
}>()

const visible = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
})

const title = computed(() => {
  if (!props.notice) return ''
  if (props.notice.kind === 'approved') {
    return props.isZh ? 'TG 群主合作申请已通过' : 'TG Group Partner Approved'
  }
  if (props.notice.kind === 'rebate') {
    return props.isZh ? '返佣比例已更新' : 'Partner Rebate Rate Updated'
  }
  return props.isZh ? 'TG 群主合作审核结果' : 'TG Group Partner Review Update'
})

async function copyShare() {
  if (!props.notice?.shareUrl) return
  if (await copyToClipboard(props.notice.shareUrl)) {
    ElMessage.success(props.isZh ? '已复制专属分发链接' : 'Distribution link copied')
  }
}

function goPartnerModal() {
  visible.value = false
  emit('open-apply')
}
</script>

<template>
  <el-dialog
    v-model="visible"
    width="min(480px, 92vw)"
    :show-close="true"
    class="partner-notice-dialog"
  >
    <template #header>
      <div class="pn-head">
        <span class="pn-kicker mono" :class="`is-${notice?.kind ?? 'approved'}`">
          &gt;_ {{ notice?.kind === 'rejected' ? 'REVIEW_NOTICE' : 'PARTNER_ACTIVATED' }}
        </span>
        <h3>{{ title }}</h3>
      </div>
    </template>

    <div v-if="notice" class="pn-body">
      <div class="pn-banner" :class="`is-${notice.kind}`">
        <template v-if="notice.kind === 'approved'">
          <div class="pn-rate mono">{{ notice.rebateRatePct }}%</div>
          <div class="pn-copy">
            <strong>{{ notice.groupName }}</strong>
            <p>
              {{
                notice.botInviteUrl
                  ? isZh
                    ? `您的群主申请已审核通过，现享 ${notice.rebateRatePct}% 手续费返佣（USDC 结算）。邀请机器人进群或分享专属链接即可开始赚取分成。`
                    : `Your application is approved with ${notice.rebateRatePct}% fee rebate (settled in USDC). Invite the bot to your group or share your referral link to start earning.`
                  : isZh
                    ? `您的群主申请已审核通过，现享 ${notice.rebateRatePct}% 手续费返佣（USDC 结算）。复制您的专属分发链接分享到群组即可开始赚取分成。`
                    : `Your application is approved with ${notice.rebateRatePct}% fee rebate (settled in USDC). Share your referral link with your group to start earning.`
              }}
            </p>
          </div>
        </template>
        <template v-else-if="notice.kind === 'rebate'">
          <div class="pn-rate mono">{{ notice.rebateRatePct }}%</div>
          <div class="pn-copy">
            <strong>{{ notice.groupName }}</strong>
            <p>
              {{
                isZh
                  ? `管理员已将您的 TG 群主返佣比例更新为 ${notice.rebateRatePct}%，后续群内成交将按新比例自动结算。`
                  : `An admin updated your TG Group Partner rebate rate to ${notice.rebateRatePct}%. All future group volume will accrue at this rate.`
              }}
            </p>
          </div>
        </template>
        <template v-else>
          <div class="pn-copy">
            <strong>{{ notice.groupName }}</strong>
            <p>
              {{
                isZh
                  ? '本次 TG 群主合作申请暂未通过审核，您可以补充群组信息后重新提交。'
                  : 'Your TG Group Partner application was not approved this round. You can update your group details and resubmit anytime.'
              }}
            </p>
          </div>
        </template>
      </div>

      <div v-if="notice.reviewNote" class="pn-note">
        <span class="mono">{{ isZh ? '审核备注' : 'REVIEW NOTE' }}:</span>
        <span>{{ notice.reviewNote }}</span>
      </div>

      <div v-if="notice.kind !== 'rejected'" class="pn-actions">
        <a
          v-if="notice.botInviteUrl"
          class="pn-btn primary"
          :href="notice.botInviteUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ isZh ? '一键拉机器人进群 →' : 'Add Bot to Group →' }}
        </a>
        <div class="pn-sub-actions">
          <el-button size="small" @click="copyShare">
            {{ isZh ? '复制分发链接' : 'Copy Share Link' }}
          </el-button>
          <el-button size="small" @click="goPartnerModal">
            {{ isZh ? '打开群主面板' : 'Open Partner Panel' }}
          </el-button>
        </div>
      </div>

      <div v-else class="pn-actions">
        <el-button type="primary" @click="goPartnerModal">
          {{ isZh ? '修改资料并重新申请 →' : 'Edit & Resubmit Application →' }}
        </el-button>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.pn-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--hc-ink, #edf2ef);
  }
}
.pn-kicker {
  font-size: 11px;
  letter-spacing: 0.06em;
  &.is-approved,
  &.is-rebate {
    color: var(--hc-up, #00d4aa);
  }
  &.is-rejected {
    color: var(--hc-warn, #f59e0b);
  }
}
.pn-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.pn-banner {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px;
  border-radius: 8px;
  border: 1px solid rgba(0, 212, 170, 0.35);
  background: rgba(0, 212, 170, 0.08);
  &.is-rejected {
    border-color: rgba(245, 158, 11, 0.4);
    background: rgba(245, 158, 11, 0.09);
  }
}
.pn-rate {
  font-size: 28px;
  font-weight: 800;
  color: var(--hc-up, #00d4aa);
  line-height: 1;
  flex-shrink: 0;
}
.pn-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  strong {
    font-size: 14px;
    color: var(--hc-ink, #edf2ef);
  }
  p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--hc-ink-dim, #9aa5a0);
  }
}
.pn-note {
  display: flex;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--hc-border, #252c29);
  font-size: 12.5px;
  color: var(--hc-ink, #edf2ef);
}
.pn-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pn-btn.primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px 14px;
  border-radius: 6px;
  background: var(--hc-accent, #00d4aa);
  color: #06130f;
  font-weight: 700;
  font-size: 13px;
  text-decoration: none;
  &:hover {
    filter: brightness(1.06);
  }
}
.pn-sub-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
