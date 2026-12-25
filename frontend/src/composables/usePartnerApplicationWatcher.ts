import { ref } from 'vue'
import { ElNotification } from 'element-plus'
import useApi from '@/hooks/useApi'
import useAuth from '@/hooks/useAuth'
import useI18n from '@/hooks/useI18n'
import { installSoundUnlockListener, playNotifySound } from '@/utils/notifySound'

export type PartnerAppStatus = 'pending' | 'approved' | 'rejected'

export interface PartnerReviewNotice {
  kind: 'approved' | 'rejected' | 'rebate'
  rebateRatePct: number
  groupName: string
  telegramGroupUrl: string
  reviewNote: string | null
  shareUrl: string
  botInviteUrl: string
}

interface StoredPartnerState {
  status: PartnerAppStatus
  rebateRatePct: number
  reviewedAt: string | null
}

interface MyApplicationPayload {
  profile: {
    address: string
    status?: PartnerAppStatus
    telegramGroupUrl?: string | null
    telegramGroupName?: string | null
    displayName?: string | null
    rebateRatePct?: number | null
    reviewNote?: string | null
    reviewedAt?: string | null
  } | null
  status?: PartnerAppStatus | null
  rebateRatePct?: number | null
  telegramGroupUrl?: string | null
  shareUrl?: string | null
  botInviteUrl?: string | null
}

const STORAGE_PREFIX = 'hc_partner_app_state:'
const POLL_MS = 20_000

const activeNotice = ref<PartnerReviewNotice | null>(null)
const noticeOpen = ref(false)

let pollTimer: ReturnType<typeof setInterval> | null = null
let inFlight = false
let watcherStarted = false

function stateKey(address: string): string {
  return `${STORAGE_PREFIX}${address.toLowerCase()}`
}

function readStoredState(address: string): StoredPartnerState | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(stateKey(address))
    if (!raw) return null
    return JSON.parse(raw) as StoredPartnerState
  } catch {
    return null
  }
}

function writeStoredState(address: string, next: StoredPartnerState): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(stateKey(address), JSON.stringify(next))
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Call right after the user submits a TG Group Partner application so we seed
 * the local baseline (`pending`), trigger immediate confirmation feedback, and
 * keep polling until an admin reviews it.
 */
export function recordPartnerApplicationSubmitted(
  address: string,
  status: PartnerAppStatus,
  rebateRatePct: number,
  isZh: boolean,
): void {
  if (address) {
    writeStoredState(address, { status, rebateRatePct, reviewedAt: null })
  }
  playNotifySound('submitted')
  ElNotification({
    title:
      status === 'approved'
        ? isZh
          ? '群主合作信息已更新'
          : 'Partner Profile Updated'
        : isZh
          ? '申请已提交 · 等待审核'
          : 'Application Submitted · Pending Review',
    message:
      status === 'approved'
        ? isZh
          ? `当前生效返佣比例 ${rebateRatePct}%，已同步更新。`
          : `Your ${rebateRatePct}% partner rebate profile has been updated.`
        : isZh
          ? '管理员审核通过或拒绝后，页面将第一时间弹窗并伴随提示音通知您。'
          : 'You will receive an instant popup + chime as soon as an admin reviews your application.',
    type: 'success',
    duration: 6000,
    position: 'top-right',
  })
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hc:partner-poll-now'))
  }
}

export function usePartnerApplicationWatcher() {
  const { api } = useApi()
  const { isAuthenticated, me } = useAuth()
  const { locale } = useI18n()

  const isZh = () => String(locale.value || '').toLowerCase().startsWith('zh')

  async function checkOnce(): Promise<void> {
    if (inFlight || !isAuthenticated.value) return
    const addr = me.value?.address?.toLowerCase()
    if (!addr) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return

    inFlight = true
    try {
      const res = await api.get<MyApplicationPayload>('/api/leads/my-application')
      const status = (res.status ?? res.profile?.status ?? null) as PartnerAppStatus | null
      if (!status) return

      const rebateRatePct = res.rebateRatePct ?? res.profile?.rebateRatePct ?? 50
      const reviewedAt = res.profile?.reviewedAt ?? null
      const prev = readStoredState(addr)

      writeStoredState(addr, { status, rebateRatePct, reviewedAt })

      // No prior baseline: only avoid spamming already-settled old states unless it was just reviewed
      if (!prev) return

      const groupName =
        res.profile?.telegramGroupName || res.profile?.displayName || (isZh() ? '您的 TG 群组' : 'Your TG Group')
      const telegramGroupUrl = res.telegramGroupUrl || res.profile?.telegramGroupUrl || ''
      const siteOrigin = (
        (import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined)?.trim() ||
        (typeof window !== 'undefined' ? window.location.origin : 'https://hypercoco.com')
      ).replace(/\/+$/, '')
      const shareUrl = res.shareUrl || `${siteOrigin}/?ref=${addr}`
      const botInviteUrl = res.botInviteUrl || `https://t.me/hypercocobot?startgroup=ref_${addr.slice(0, 10)}`
      const reviewNote = res.profile?.reviewNote ?? null

      const statusChanged = prev.status !== status
      const newlyReviewed = reviewedAt != null && reviewedAt !== prev.reviewedAt
      const rebateChanged = status === 'approved' && prev.status === 'approved' && prev.rebateRatePct !== rebateRatePct

      if ((statusChanged || newlyReviewed) && status === 'approved') {
        playNotifySound('approved')
        activeNotice.value = {
          kind: 'approved',
          rebateRatePct,
          groupName,
          telegramGroupUrl,
          reviewNote,
          shareUrl,
          botInviteUrl,
        }
        noticeOpen.value = true
        ElNotification({
          title: isZh() ? 'TG 群主合作申请已通过' : 'TG Group Partner Approved!',
          message: isZh()
            ? `恭喜！${groupName} 已通过审核，当前生效返佣比例 ${rebateRatePct}%。`
            : `Congrats! ${groupName} is approved with ${rebateRatePct}% fee rebate.`,
          type: 'success',
          duration: 10_000,
          position: 'top-right',
          onClick: () => {
            noticeOpen.value = true
          },
        })
      } else if ((statusChanged || newlyReviewed) && status === 'rejected') {
        playNotifySound('rejected')
        activeNotice.value = {
          kind: 'rejected',
          rebateRatePct,
          groupName,
          telegramGroupUrl,
          reviewNote,
          shareUrl,
          botInviteUrl,
        }
        noticeOpen.value = true
        ElNotification({
          title: isZh() ? 'TG 群主申请审核结果' : 'TG Group Partner Review Update',
          message: reviewNote
            ? isZh()
              ? `暂未通过：${reviewNote}`
              : `Not approved: ${reviewNote}`
            : isZh()
              ? '您的申请暂未通过审核，点击查看详情并可修改重提。'
              : 'Your application was not approved. Click to review and resubmit.',
          type: 'warning',
          duration: 10_000,
          position: 'top-right',
          onClick: () => {
            noticeOpen.value = true
          },
        })
      } else if (rebateChanged) {
        playNotifySound('approved')
        activeNotice.value = {
          kind: 'rebate',
          rebateRatePct,
          groupName,
          telegramGroupUrl,
          reviewNote,
          shareUrl,
          botInviteUrl,
        }
        noticeOpen.value = true
        ElNotification({
          title: isZh() ? '群主返佣比例已更新' : 'Partner Rebate Rate Updated',
          message: isZh()
            ? `管理员已将您的返佣比例调整为 ${rebateRatePct}%（原 ${prev.rebateRatePct}%）。`
            : `Your partner rebate rate is now ${rebateRatePct}% (was ${prev.rebateRatePct}%).`,
          type: 'success',
          duration: 9_000,
          position: 'top-right',
          onClick: () => {
            noticeOpen.value = true
          },
        })
      }
    } catch {
      // Non-fatal background check
    } finally {
      inFlight = false
    }
  }

  function startWatcher(): void {
    if (watcherStarted || typeof window === 'undefined') return
    watcherStarted = true
    installSoundUnlockListener()
    void checkOnce()
    pollTimer = setInterval(() => {
      void checkOnce()
    }, POLL_MS)
    window.addEventListener('hc:partner-poll-now', () => {
      void checkOnce()
    })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void checkOnce()
      }
    })
  }

  function stopWatcher(): void {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    watcherStarted = false
  }

  return {
    activeNotice,
    noticeOpen,
    checkOnce,
    startWatcher,
    stopWatcher,
  }
}
