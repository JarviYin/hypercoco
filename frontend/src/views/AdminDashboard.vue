<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElButton, ElDialog, ElMessage, ElNotification } from 'element-plus'
import useApi from '@/hooks/useApi'
import useAuth from '@/hooks/useAuth'
import useI18n from '@/hooks/useI18n'
import useWallet from '@/hooks/useWallet'
import { copyToClipboard, shortAddr } from '@/utils/format'
import { adminGateCopy } from '@/utils/adminGate'
import { installSoundUnlockListener, playNotifySound, soundMuted, toggleSoundMuted } from '@/utils/notifySound'

type AppStatus = 'pending' | 'approved' | 'rejected'
interface LeadApplication {
  address: string
  displayName?: string
  telegramGroupUrl?: string
  telegramGroupName?: string
  telegramHandle?: string
  estimatedMembers?: number | null
  bio?: string
  status: AppStatus
  rebateRatePct: number
  reviewNote?: string | null
  reviewedAt?: string | null
  updatedAt?: string
}
interface LeadApplicationsResponse {
  applications: LeadApplication[]
  summary: { total: number; pending: number; approved: number; rejected: number }
  builderFeeBps?: number
}

const { api, ApiError } = useApi()
const { isAuthenticated, signIn, loading: signing } = useAuth()
const { locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { walletAddress } = useWallet()
const router = useRouter()

const loading = ref(true)
const error = ref<string | null>(null)
const signAction = ref<string | null>(null)
const lastGate = ref<{ status?: number; fallback?: string } | null>(null)

const appFilter = ref<'all' | AppStatus>('all')
const applications = ref<LeadApplication[]>([])
const appSummary = ref({ total: 0, pending: 0, approved: 0, rejected: 0 })
const builderFeeBps = ref(4)
const rebateDrafts = reactive<Record<string, number>>({})
const busyApp = ref<string | null>(null)
const seenPendingKeys = new Set<string>()
let initialLoaded = false
let pollTimer: ReturnType<typeof setInterval> | null = null

const reviewDialogOpen = ref(false)
const reviewTarget = ref<LeadApplication | null>(null)
const reviewDecision = ref<'approved' | 'rejected'>('approved')
const reviewRate = ref(50)
const reviewNote = ref('')

const filteredApps = computed(() =>
  appFilter.value === 'all' ? applications.value : applications.value.filter((a) => a.status === appFilter.value),
)
const short = (a: string) => shortAddr(a, 6, 4)

function applyGate(status?: number, fallback?: string) {
  lastGate.value = { status, fallback }
  const copy = adminGateCopy({ status, walletConnected: !!walletAddress.value, fallback, lang: isZh.value ? 'zh' : 'en' })
  error.value = copy.title
  signAction.value = copy.actionLabel
}

watch(isZh, () => {
  if (error.value && lastGate.value) applyGate(lastGate.value.status, lastGate.value.fallback)
})

async function ensureSession(): Promise<boolean> {
  if (isAuthenticated.value) return true
  if (!walletAddress.value) { applyGate(401); return false }
  try {
    await signIn()
    return isAuthenticated.value
  } catch {
    applyGate(401)
    return false
  }
}

async function loadApplications(opts?: { silentPoll?: boolean }) {
  if (!opts?.silentPoll) {
    loading.value = true
    error.value = null
    lastGate.value = null
    signAction.value = null
    if (!(await ensureSession())) { loading.value = false; return }
  }
  try {
    const res = await api.get<LeadApplicationsResponse>('/api/admin/lead-applications')
    const list = res.applications ?? []
    applications.value = list
    appSummary.value = res.summary ?? {
      total: list.length,
      pending: list.filter((a) => a.status === 'pending').length,
      approved: list.filter((a) => a.status === 'approved').length,
      rejected: list.filter((a) => a.status === 'rejected').length,
    }
    if (typeof res.builderFeeBps === 'number') builderFeeBps.value = res.builderFeeBps
    for (const app of list) {
      if (!(app.address in rebateDrafts) || !opts?.silentPoll) rebateDrafts[app.address] = app.rebateRatePct ?? 50
    }
    const pendingApps = list.filter((a) => a.status === 'pending')
    const newlyArrived = pendingApps.filter((app) => {
      const key = `${app.address.toLowerCase()}:${app.updatedAt ?? ''}`
      if (seenPendingKeys.has(key)) return false
      seenPendingKeys.add(key)
      return true
    })
    if (!initialLoaded) {
      initialLoaded = true
      if (pendingApps.length > 0) playNotifySound('incoming')
    } else if (newlyArrived.length > 0) {
      playNotifySound('incoming')
      const first = newlyArrived[0]!
      ElNotification({
        title: isZh.value ? `收到新的 TG 群主申请 (+${newlyArrived.length})` : `New Partner Application (+${newlyArrived.length})`,
        message: `${first.telegramGroupName || first.displayName || short(first.address)}`,
        type: 'warning',
        duration: 8000,
        onClick: () => { appFilter.value = 'pending' },
      })
    }
  } catch (e) {
    if (!opts?.silentPoll) {
      const status = e instanceof ApiError ? e.status : undefined
      applyGate(status, (e as Error).message)
    }
  } finally {
    if (!opts?.silentPoll) loading.value = false
  }
}

function openReviewDialog(app: LeadApplication, decision: 'approved' | 'rejected') {
  reviewTarget.value = app
  reviewDecision.value = decision
  reviewRate.value = Math.max(0, Math.min(80, Math.round(Number(rebateDrafts[app.address] ?? app.rebateRatePct ?? 50))))
  reviewNote.value = app.reviewNote || ''
  reviewDialogOpen.value = true
}

async function confirmReviewDialog() {
  const app = reviewTarget.value
  if (!app) return
  const status = reviewDecision.value
  const rate = Math.max(0, Math.min(80, Math.round(Number(reviewRate.value ?? 50))))
  const note = reviewNote.value.trim() || undefined
  busyApp.value = app.address
  try {
    const res = await api.post<{ ok: boolean; notifiedViaTelegram?: boolean }>(
      `/api/admin/lead-applications/${encodeURIComponent(app.address)}/review`,
      { status, rebateRatePct: rate, reviewNote: note },
    )
    reviewDialogOpen.value = false
    playNotifySound(status === 'approved' ? 'approved' : 'rejected')
    ElNotification({
      title: status === 'approved' ? (isZh.value ? '审核已通过' : 'Approved') : (isZh.value ? '审核已拒绝' : 'Rejected'),
      message: `${app.telegramGroupName || short(app.address)} · ${status === 'approved' ? `${rate}%` : note || ''}${res.notifiedViaTelegram ? ' · TG' : ''}`,
      type: status === 'approved' ? 'success' : 'warning',
    })
    await loadApplications()
  } catch (e) {
    ElMessage.error((e as Error).message || (isZh.value ? '操作失败' : 'Action failed'))
  } finally {
    busyApp.value = null
  }
}

async function saveRebateRate(app: LeadApplication) {
  const rate = Math.max(0, Math.min(80, Math.round(Number(rebateDrafts[app.address] ?? 50))))
  rebateDrafts[app.address] = rate
  busyApp.value = app.address
  try {
    await api.patch(`/api/admin/lead-applications/${encodeURIComponent(app.address)}/rebate`, { rebateRatePct: rate })
    playNotifySound('approved')
    ElMessage.success(isZh.value ? `返佣已调整为 ${rate}%` : `Rebate updated to ${rate}%`)
    await loadApplications()
  } catch (e) {
    ElMessage.error((e as Error).message || (isZh.value ? '保存失败' : 'Save failed'))
  } finally {
    busyApp.value = null
  }
}

async function onCopyAddr(addr: string) {
  if (await copyToClipboard(addr)) ElMessage.success(isZh.value ? '地址已复制' : 'Address copied')
}

onMounted(() => {
  installSoundUnlockListener()
  void loadApplications()
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && isAuthenticated.value && !error.value) {
      void loadApplications({ silentPoll: true })
    }
  }, 30_000)
})
onUnmounted(() => { if (pollTimer) clearInterval(pollTimer) })
</script>

<template>
  <div class="admin-page">
    <header class="admin-head">
      <div>
        <span class="kicker mono">HYPERCOCO · PARTNER ADMIN</span>
        <h1>{{ isZh ? '合伙人返佣审核后台' : 'Partner Fee-Share Review' }}</h1>
        <p class="sub mono">Builder Fee {{ builderFeeBps }} bps · {{ isZh ? '默认合伙人分成 50%' : 'Default partner share 50%' }}</p>
      </div>
      <div class="head-actions">
        <el-button size="small" @click="toggleSoundMuted()">
          {{ soundMuted ? (isZh ? '提示音：关' : 'Sound: Off') : (isZh ? '提示音：开' : 'Sound: On') }}
        </el-button>
        <el-button size="small" :loading="loading" @click="loadApplications()">{{ isZh ? '刷新' : 'Refresh' }}</el-button>
      </div>
    </header>

    <div v-if="error" class="gate-card">
      <p class="gate-msg">{{ error }}</p>
      <div class="gate-actions">
        <el-button v-if="signAction && walletAddress" type="primary" :loading="signing" @click="loadApplications()">{{ signAction }}</el-button>
        <el-button v-else-if="signAction" type="primary" @click="router.push('/login?redirect=/admin')">{{ signAction }}</el-button>
      </div>
    </div>

    <template v-else>
      <div class="summary-bar mono tnum">
        <button v-for="f in (['all', 'pending', 'approved', 'rejected'] as const)" :key="f" type="button" class="sum-chip" :class="{ active: appFilter === f }" @click="appFilter = f">
          <span>{{ f.toUpperCase() }}</span>
          <b>{{ f === 'all' ? appSummary.total : appSummary[f] }}</b>
        </button>
      </div>

      <div v-if="loading && applications.length === 0" class="empty">{{ isZh ? '加载中…' : 'Loading…' }}</div>
      <div v-else-if="filteredApps.length === 0" class="empty">{{ isZh ? '暂无合伙人申请记录' : 'No partner applications found' }}</div>

      <div v-else class="app-list">
        <article v-for="app in filteredApps" :key="app.address" class="app-card">
          <div class="app-top">
            <div class="app-id">
              <span class="status-pill mono" :class="`st-${app.status}`">{{ app.status.toUpperCase() }}</span>
              <b>{{ app.telegramGroupName || app.displayName || short(app.address) }}</b>
              <button type="button" class="addr-btn mono" @click="onCopyAddr(app.address)">{{ short(app.address) }}</button>
            </div>
            <div class="app-meta mono tnum">
              <a v-if="app.telegramGroupUrl" :href="app.telegramGroupUrl" target="_blank" rel="noopener noreferrer" class="tg-link">{{ app.telegramGroupUrl }}</a>
              <span v-if="app.telegramHandle">{{ app.telegramHandle }}</span>
              <span v-if="app.estimatedMembers">{{ app.estimatedMembers }} {{ isZh ? '人' : 'members' }}</span>
            </div>
          </div>
          <p v-if="app.bio" class="app-bio">{{ app.bio }}</p>
          <p v-if="app.reviewNote" class="app-note">{{ isZh ? '审核备注：' : 'Note: ' }}{{ app.reviewNote }}</p>

          <div class="app-controls">
            <label class="rate-ctrl mono tnum">
              <span>{{ isZh ? '返佣比例' : 'Rebate' }}</span>
              <input v-model.number="rebateDrafts[app.address]" type="range" min="0" max="80" step="5" />
              <b>{{ rebateDrafts[app.address] ?? app.rebateRatePct }}%</b>
            </label>
            <div class="btn-group">
              <el-button size="small" :loading="busyApp === app.address" @click="saveRebateRate(app)">{{ isZh ? '保存比例' : 'Save Rate' }}</el-button>
              <el-button v-if="app.status !== 'approved'" size="small" type="success" :loading="busyApp === app.address" @click="openReviewDialog(app, 'approved')">{{ isZh ? '通过' : 'Approve' }}</el-button>
              <el-button v-if="app.status !== 'rejected'" size="small" type="danger" plain :loading="busyApp === app.address" @click="openReviewDialog(app, 'rejected')">{{ isZh ? '拒绝' : 'Reject' }}</el-button>
            </div>
          </div>
        </article>
      </div>
    </template>

    <ElDialog v-model="reviewDialogOpen" :title="reviewDecision === 'approved' ? (isZh ? '确认通过申请' : 'Approve Application') : (isZh ? '确认拒绝申请' : 'Reject Application')" width="420px">
      <div v-if="reviewTarget" class="dlg-body">
        <p class="mono">{{ reviewTarget.telegramGroupName || short(reviewTarget.address) }}</p>
        <label v-if="reviewDecision === 'approved'" class="dlg-field">
          <span>{{ isZh ? '核定返佣比例 (%)' : 'Approved Rebate (%)' }}</span>
          <input v-model.number="reviewRate" type="number" min="0" max="80" class="dlg-input mono" />
        </label>
        <label class="dlg-field">
          <span>{{ isZh ? '审核备注（可选）' : 'Review Note (optional)' }}</span>
          <textarea v-model="reviewNote" rows="3" class="dlg-input" />
        </label>
      </div>
      <template #footer>
        <el-button @click="reviewDialogOpen = false">{{ isZh ? '取消' : 'Cancel' }}</el-button>
        <el-button :type="reviewDecision === 'approved' ? 'success' : 'danger'" :loading="!!busyApp" @click="confirmReviewDialog">
          {{ isZh ? '确认提交' : 'Confirm' }}
        </el-button>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped lang="scss">
.admin-page { max-width: 960px; margin: 20px auto 40px; padding: 0 16px; font-family: var(--hc-font-ui); color: var(--hc-ink); }
.admin-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; padding-bottom: 14px; border-bottom: 1px solid var(--hc-line); h1 { margin: 4px 0; font-size: 20px; font-weight: 600; } }
.kicker { font-size: 10.5px; color: var(--hc-accent); font-weight: 600; letter-spacing: 0.08em; }
.sub { margin: 0; font-size: 11.5px; color: var(--hc-muted); }
.head-actions { display: flex; gap: 8px; }
.mono { font-family: var(--hc-font-mono); }
.tnum { font-variant-numeric: tabular-nums; }
.gate-card { margin-top: 20px; padding: 20px; background: var(--hc-surface-2); border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); }
.gate-msg { margin: 0 0 12px; font-size: 13.5px; color: var(--hc-ink); }
.summary-bar { display: flex; gap: 8px; flex-wrap: wrap; margin: 14px 0; }
.sum-chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: transparent; color: var(--hc-muted); font-size: 11.5px; cursor: pointer; &.active { border-color: var(--hc-accent); color: var(--hc-accent); background: var(--hc-accent-soft); } }
.empty { padding: 32px 16px; text-align: center; color: var(--hc-muted); border: 1px dashed var(--hc-line); border-radius: var(--hc-radius); }
.app-list { display: flex; flex-direction: column; gap: 10px; }
.app-card { padding: 14px 16px; background: var(--hc-surface-2); border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); display: flex; flex-direction: column; gap: 8px; }
.app-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.app-id, .app-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px; }
.status-pill { padding: 1px 6px; border-radius: 2px; font-size: 10px; font-weight: 700; &.st-pending { color: var(--hc-warn); background: rgba(245, 158, 11, 0.14); } &.st-approved { color: var(--hc-up); background: rgba(16, 185, 129, 0.14); } &.st-rejected { color: var(--hc-down); background: rgba(239, 68, 68, 0.14); } }
.addr-btn { border: 1px solid var(--hc-line); background: var(--hc-bg); color: var(--hc-muted); border-radius: 2px; padding: 1px 6px; font-size: 11px; cursor: pointer; &:hover { color: var(--hc-accent); border-color: var(--hc-accent); } }
.tg-link { color: var(--hc-accent); text-decoration: none; &:hover { text-decoration: underline; } }
.app-bio, .app-note { margin: 0; font-size: 12.5px; color: var(--hc-muted); }
.app-controls { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding-top: 8px; border-top: 1px solid var(--hc-line); }
.rate-ctrl { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--hc-muted); b { color: var(--hc-accent); min-width: 34px; } }
.btn-group { display: flex; gap: 6px; flex-wrap: wrap; }
.dlg-body { display: flex; flex-direction: column; gap: 12px; }
.dlg-field { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; color: var(--hc-muted); }
.dlg-input { padding: 8px 10px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); background: var(--hc-bg); color: var(--hc-ink); font-size: 13px; }
</style>
