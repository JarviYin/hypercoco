<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElButton, ElDialog, ElMessage } from 'element-plus'
import useApi from '@/hooks/useApi'
import useAuth from '@/hooks/useAuth'
import CodeBadge from '@/components/Terminal/CodeBadge.vue'
import { copyToClipboard, fmtCompactUsd } from '@/utils/format'
import { recordPartnerApplicationSubmitted } from '@/composables/usePartnerApplicationWatcher'

type PartnerStatus = 'pending' | 'approved' | 'rejected'
interface PartnerProfile {
  address: string; status?: PartnerStatus; telegramGroupUrl?: string | null; telegramGroupName?: string | null
  telegramHandle?: string | null; estimatedMembers?: number | null; displayName?: string | null; bio?: string | null
  rebateRatePct?: number | null; reviewNote?: string | null; reviewedAt?: string | null
}
interface MyApplicationResponse {
  profile: PartnerProfile | null; status?: PartnerStatus | null; rebateRatePct?: number | null
  telegramGroupUrl?: string | null; shareUrl?: string | null; botInviteUrl?: string | null
  stats?: { activeFollowers: number; copiedVolumeUsd: number; estimatedRebateUsd: number; rebateRatePct: number }
}

const props = defineProps<{ open: boolean; isZh: boolean }>()
const emit = defineEmits<{ (e: 'update:open', v: boolean): void; (e: 'applied'): void }>()
const router = useRouter()
const { api } = useApi()
const { isAuthenticated, me } = useAuth()

const visible = computed({ get: () => props.open, set: (v: boolean) => emit('update:open', v) })
const loading = ref(false)
const submitting = ref(false)
const profile = ref<PartnerProfile | null>(null)
const appStatus = ref<PartnerStatus | null>(null)
const activeRebatePct = ref(50)
const shareUrl = ref<string | null>(null)
const botInviteUrl = ref<string | null>(null)
const stats = ref({ activeFollowers: 0, copiedVolumeUsd: 0, estimatedRebateUsd: 0, rebateRatePct: 50 })
const form = reactive({ telegramGroupUrl: '', telegramGroupName: '', telegramHandle: '', estimatedMembers: '' as string | number, bio: '' })

const resolvedShareLink = computed(() => {
  if (shareUrl.value) return shareUrl.value
  const addr = profile.value?.address || me.value?.address
  if (!addr) return ''
  const origin = ((import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined)?.trim() || (typeof window !== 'undefined' ? window.location.origin : 'https://hypercoco.com')).replace(/\/+$/, '')
  return `${origin}/?ref=${addr}`
})
const resolvedBotInviteUrl = computed(() => botInviteUrl.value || `https://t.me/hypercocobot?startgroup=ref_${(profile.value?.address || me.value?.address || 'partner').slice(0, 10)}`)
const isValidTelegramGroupUrl = (url: string) => /^(https?:\/\/)?t\.me\/[a-zA-Z0-9_+/?=-]{2,}$/i.test(url.trim())

async function loadMyApplication() {
  if (!isAuthenticated.value) return
  loading.value = true
  try {
    let res: MyApplicationResponse
    try { res = await api.get<MyApplicationResponse>('/api/leads/my-application') } catch { res = await api.get<MyApplicationResponse>('/api/leads/profile/me') }
    profile.value = res.profile ?? null
    appStatus.value = res.status ?? res.profile?.status ?? null
    activeRebatePct.value = res.rebateRatePct ?? res.profile?.rebateRatePct ?? res.stats?.rebateRatePct ?? 50
    if (res.shareUrl) shareUrl.value = res.shareUrl
    if (res.botInviteUrl) botInviteUrl.value = res.botInviteUrl
    if (res.stats) stats.value = res.stats
    if (res.profile) {
      form.telegramGroupUrl = res.telegramGroupUrl || res.profile.telegramGroupUrl || ''
      form.telegramGroupName = res.profile.telegramGroupName || res.profile.displayName || ''
      form.telegramHandle = res.profile.telegramHandle || ''
      form.estimatedMembers = res.profile.estimatedMembers ?? ''
      form.bio = res.profile.bio || ''
    }
  } catch { /* non-blocking */ } finally { loading.value = false }
}

watch(() => props.open, (isOpen) => { if (isOpen && isAuthenticated.value) void loadMyApplication() })

async function submitApply() {
  const tgUrlRaw = form.telegramGroupUrl.trim()
  if (!isValidTelegramGroupUrl(tgUrlRaw)) {
    return void ElMessage.warning(props.isZh ? '请输入有效的 Telegram 群组链接（如 https://t.me/your_group）' : 'Please enter a valid Telegram group link (e.g. https://t.me/your_group)')
  }
  const normalizedUrl = /^https?:\/\//i.test(tgUrlRaw) ? tgUrlRaw : `https://${tgUrlRaw}`
  const groupName = form.telegramGroupName.trim()
  const membersNum = Number(form.estimatedMembers)
  submitting.value = true
  try {
    const res = await api.post<MyApplicationResponse>('/api/leads/apply', {
      telegramGroupUrl: normalizedUrl,
      telegramGroupName: groupName || undefined,
      displayName: groupName || undefined,
      telegramHandle: form.telegramHandle.trim() || undefined,
      estimatedMembers: form.estimatedMembers !== '' && Number.isFinite(membersNum) && membersNum > 0 ? Math.round(membersNum) : undefined,
      bio: form.bio.trim() || undefined,
    })
    profile.value = res.profile
    appStatus.value = res.status ?? res.profile?.status ?? 'pending'
    activeRebatePct.value = res.rebateRatePct ?? res.profile?.rebateRatePct ?? 50
    if (res.shareUrl) shareUrl.value = res.shareUrl
    if (res.botInviteUrl) botInviteUrl.value = res.botInviteUrl
    recordPartnerApplicationSubmitted(res.profile?.address || me.value?.address || '', appStatus.value, activeRebatePct.value, props.isZh)
    emit('applied')
    void loadMyApplication()
  } catch (err) {
    ElMessage.error((err as Error).message)
  } finally {
    submitting.value = false
  }
}

async function copyShareLink() {
  if (resolvedShareLink.value && (await copyToClipboard(resolvedShareLink.value))) {
    ElMessage.success(props.isZh ? '已复制专属推广链接' : 'Partner distribution link copied')
  }
}
</script>

<template>
  <el-dialog v-model="visible" width="min(560px, 94vw)" :show-close="true" class="lead-apply-dialog">
    <template #header>
      <div class="la-head">
        <span class="la-kicker mono">&gt;_ TG_GROUP_PARTNER_PROGRAM</span>
        <div class="la-title-row">
          <h3>{{ isZh ? 'TG 群主合作申请 · 50% 手续费返佣' : 'TG Group Partner Program · 50% Rebate' }}</h3>
          <CodeBadge label="PARTNER" :value="`${activeRebatePct}% REBATE`" tone="up" />
        </div>
      </div>
    </template>

    <div class="la-body">
      <div class="la-value-box">
        <div class="la-val-item"><span class="mono is-accent">{{ activeRebatePct }}%</span><span>{{ isZh ? '群内成员交易 4bps 手续费返佣（USDC 结算）' : 'Rebate on 4bps group trading fees (settled in USDC)' }}</span></div>
        <div class="la-val-item"><span class="mono is-up">BOT</span><span>{{ isZh ? '通过后拉 @hypercocobot 进群，群内 /long /short 开单' : 'Add @hypercocobot to your group for native /long /short trading' }}</span></div>
        <div class="la-val-item"><span class="mono is-ink">0%</span><span>{{ isZh ? '平台不抽走用户盈利，非托管直连 Hyperliquid' : 'Zero profit-share taken; 100% non-custodial Hyperliquid' }}</span></div>
      </div>

      <div v-if="!isAuthenticated" class="la-guest">
        <p>{{ isZh ? '请先连接并登录您的 Hyperliquid 主钱包，提交 Telegram 群组链接申请成为认证群主合伙人（审核通过即享 50% 返佣）。' : 'Connect and sign in with your Hyperliquid wallet to apply with your Telegram group link (50% fee rebate once approved).' }}</p>
        <el-button type="primary" @click="visible = false; router.push({ path: '/login', query: { redirect: '/leaderboard?apply=1' } })">{{ isZh ? '连接钱包并申请 →' : 'Connect Wallet to Apply →' }}</el-button>
      </div>

      <template v-else>
        <div v-if="appStatus === 'pending'" class="la-status la-status--pending">
          <div class="la-status-head"><CodeBadge label="STATUS" :value="isZh ? '待审核' : 'PENDING REVIEW'" tone="warn" /><span>{{ isZh ? '申请已提交，等待管理员审核通过' : 'Application submitted — waiting for admin approval' }}</span></div>
          <p v-if="form.telegramGroupUrl" class="la-status-sub mono">{{ form.telegramGroupUrl }}</p>
        </div>
        <div v-else-if="appStatus === 'approved'" class="la-status la-status--approved">
          <div class="la-status-head"><CodeBadge label="STATUS" :value="isZh ? '已通过' : 'APPROVED'" tone="up" /><span>{{ isZh ? `已激活 ${activeRebatePct}% 群主返佣 · 可立即拉机器人进群` : `Active ${activeRebatePct}% partner rebate · ready to add bot to group` }}</span></div>
          <div class="la-approved-actions"><a :href="resolvedBotInviteUrl" target="_blank" rel="noopener noreferrer" class="bot-invite-btn">{{ isZh ? '一键拉 @hypercocobot 进群 →' : 'Add @hypercocobot to Group →' }}</a></div>
        </div>
        <div v-else-if="appStatus === 'rejected'" class="la-status la-status--rejected">
          <div class="la-status-head"><CodeBadge label="STATUS" :value="isZh ? '未通过' : 'REJECTED'" tone="down" /><span>{{ isZh ? '本次申请未通过，可修改群信息后重新提交' : 'Application rejected — update your details and resubmit' }}</span></div>
          <p v-if="profile?.reviewNote" class="la-status-sub">{{ isZh ? '备注：' : 'Note: ' }}{{ profile.reviewNote }}</p>
        </div>

        <div v-if="appStatus === 'approved'" class="la-stats mono tnum">
          <div><span>{{ isZh ? '活跃归因用户' : 'ATTRIBUTED' }}</span><b class="is-accent">{{ stats.activeFollowers }}</b></div>
          <div><span>{{ isZh ? '群内交易量' : 'GROUP VOL' }}</span><b>{{ fmtCompactUsd(stats.copiedVolumeUsd) }}</b></div>
          <div><span>{{ isZh ? `预估返佣 (${activeRebatePct}%)` : `EST. REBATE (${activeRebatePct}%)` }}</span><b class="is-up">{{ fmtCompactUsd(stats.estimatedRebateUsd) }}</b></div>
        </div>

        <div v-if="appStatus === 'approved' && resolvedShareLink" class="la-share">
          <div class="la-share-lbl">{{ isZh ? '专属推广链接（群公告 / 邀请绑定）' : 'Partner Distribution Link' }}</div>
          <div class="la-share-row"><code class="mono">{{ resolvedShareLink }}</code><button type="button" class="wire-copy" @click="copyShareLink">{{ isZh ? '复制链接' : 'Copy' }}</button></div>
        </div>

        <form class="la-form" @submit.prevent="submitApply">
          <div class="la-field"><label>{{ isZh ? 'Telegram 群组链接 *' : 'Telegram Group Link *' }}</label><input v-model="form.telegramGroupUrl" type="text" required placeholder="https://t.me/your_trading_group" /></div>
          <div class="la-grid-2">
            <div class="la-field"><label>{{ isZh ? '群名称' : 'Group Name' }}</label><input v-model="form.telegramGroupName" type="text" maxlength="48" placeholder="Alpha Perps Lounge" /></div>
            <div class="la-field"><label>{{ isZh ? '群主 Telegram 账号' : 'Owner Telegram Handle' }}</label><input v-model="form.telegramHandle" type="text" maxlength="32" placeholder="@yourhandle" /></div>
          </div>
          <div class="la-field"><label>{{ isZh ? '预估群人数（选填）' : 'Estimated Group Members (Optional)' }}</label><input v-model="form.estimatedMembers" type="number" min="1" placeholder="500" /></div>
          <div class="la-field"><label>{{ isZh ? '群简介 / 交易风格备注（选填）' : 'Notes / Trading Style (Optional)' }}</label><textarea v-model="form.bio" rows="2" maxlength="240" :placeholder="isZh ? '简述群内主要交易方向…' : 'Describe your community focus…'" /></div>
          <div class="la-actions">
            <button type="button" class="btn-cancel" @click="visible = false">{{ isZh ? '关闭' : 'Close' }}</button>
            <button type="submit" class="btn-submit" :disabled="submitting || loading">
              {{ submitting ? (isZh ? '提交中…' : 'Submitting…') : appStatus === 'approved' ? (isZh ? '更新群主信息' : 'Update Partner Info') : appStatus === 'pending' ? (isZh ? '更新申请信息' : 'Update Application') : (isZh ? '提交群主合作申请' : 'Submit Partner Application') }}
            </button>
          </div>
        </form>
      </template>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.is-accent { color: var(--hc-accent); } .is-up { color: var(--hc-up); } .is-ink { color: var(--hc-ink); }
.la-head { display: flex; flex-direction: column; gap: 5px; font-family: var(--hc-font-ui); }
.la-kicker { font-size: 10.5px; color: var(--hc-accent); font-weight: 600; letter-spacing: 0.06em; }
.la-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; h3 { margin: 0; font-size: 16px; font-weight: 600; } }
.la-body { display: flex; flex-direction: column; gap: 12px; font-family: var(--hc-font-ui); color: var(--hc-ink); }
.la-value-box { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); }
.la-val-item { display: flex; flex-direction: column; gap: 3px; font-size: 11.5px; line-height: 1.4; color: var(--hc-muted); .mono { font-size: 15px; font-weight: 700; } }
.la-guest { padding: 14px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); p { margin: 0 0 12px; font-size: 13px; color: var(--hc-muted); } }
.la-status { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); font-size: 12.5px; &--pending { border-left: 2px solid var(--hc-warn); } &--approved { border-left: 2px solid var(--hc-up); } &--rejected { border-left: 2px solid var(--hc-down); } }
.la-status-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 600; }
.la-status-sub { margin: 0; font-size: 11.5px; color: var(--hc-muted); word-break: break-all; }
.la-approved-actions { display: flex; gap: 8px; margin-top: 2px; }
.bot-invite-btn { display: inline-flex; align-items: center; height: 28px; padding: 0 11px; border: 1px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); background: var(--hc-accent); color: var(--hc-accent-ink); font-size: 12px; font-weight: 600; text-decoration: none; &:hover { background: var(--hc-accent-hover); } }
.la-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); > div { display: flex; flex-direction: column; gap: 2px; padding: 9px 10px; border-right: 1px solid var(--hc-line); &:last-child { border-right: none; } span { font-size: 10.5px; color: var(--hc-faint); } b { font-size: 15px; font-weight: 600; } } }
.la-share { display: flex; flex-direction: column; gap: 5px; padding: 9px 10px; border: 1px solid var(--hc-line); border-left: 2px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); }
.la-share-lbl { font-size: 11.5px; color: var(--hc-muted); }
.la-share-row { display: flex; align-items: center; gap: 8px; code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; } }
.wire-copy { height: 24px; padding: 0 9px; border: 1px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); background: var(--hc-accent-soft); color: var(--hc-accent); font-size: 11.5px; font-weight: 600; cursor: pointer; flex-shrink: 0; }
.la-form { display: flex; flex-direction: column; gap: 10px; }
.la-field { display: flex; flex-direction: column; gap: 4px; label { font-size: 12px; font-weight: 500; color: var(--hc-muted); } input, textarea { padding: 7px 10px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-bg); color: var(--hc-ink); font-size: 12.5px; outline: none; &:focus { border-color: var(--hc-accent); } } }
.la-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.la-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 6px; }
.btn-cancel { height: 32px; padding: 0 12px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-muted); font-size: 12.5px; cursor: pointer; }
.btn-submit { height: 32px; padding: 0 14px; border: 1px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); background: var(--hc-accent); color: var(--hc-accent-ink); font-size: 12.5px; font-weight: 600; cursor: pointer; &:hover:not(:disabled) { background: var(--hc-accent-hover); } &:disabled { opacity: 0.45; cursor: not-allowed; } }
@media (max-width: 600px) { .la-value-box, .la-stats, .la-grid-2 { grid-template-columns: 1fr; } }
</style>
