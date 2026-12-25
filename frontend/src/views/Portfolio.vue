<template>
  <div class="portfolio">
    <header class="pf-header">
      <div class="pf-header-left">
        <span class="pf-kicker">{{ isZh ? '资产总览' : 'PORTFOLIO' }}</span>
        <h1 class="pf-title">{{ isZh ? '资产与账户记录' : 'Assets & Account Records' }}</h1>
      </div>
      <div class="pf-badges">
        <CodeBadge label="ENGINE" value="HL_L1" tone="accent" />
        <CodeBadge :label="isZh ? '链上金融' : 'ON-CHAIN'" :value="isZh ? '0% 盈利抽成' : '0% PROFIT FEE'" tone="up" />
        <CodeBadge label="NON_CUSTODIAL" tone="faint" />
        <router-link to="/leaderboard?apply=1" class="pf-sim-link mono">[{{ isZh ? '带单赚 50%' : 'LEAD +50%' }} →]</router-link>
        <div v-if="walletAddress" class="pf-addr mono">{{ shortAddr(walletAddress) }}</div>
      </div>
    </header>

    <div v-if="!walletAddress" class="pf-connect">
      <p>{{ t('pfConnectPrompt') }}</p>
      <button type="button" class="pf-cta" @click="router.push('/login?redirect=/assets')">{{ t('heroCtaSecondary') }}</button>
    </div>

    <template v-else>
      <section class="pf-block"><AccountInfo /></section>

      <section v-if="isAuthenticated" class="pf-copy-card" :aria-label="isZh ? '跟单净盈亏' : 'Copy-Trading Net PnL'">
        <div class="pf-copy-head">
          <div class="pf-copy-title-wrap">
            <span class="pf-copy-title">{{ isZh ? '跟单净盈亏总览' : 'Copy-Trading Net PnL' }}</span>
            <span class="pf-copy-sub mono">{{ isZh ? '已实现 + 未实现 - 手续费 + 资金费' : 'Realized + Unrealized − Fees + Funding' }}</span>
          </div>
          <router-link to="/leaderboard?tab=follows" class="pf-copy-manage mono">{{ isZh ? '管理跟单 →' : 'Manage Follows →' }}</router-link>
        </div>
        <div class="pf-copy-grid mono tnum">
          <div class="pf-copy-cell">
            <span class="pf-copy-k">{{ isZh ? '真实跟单净盈亏' : 'True Net Copy PnL' }}</span>
            <b class="pf-copy-v" :class="copyPnlSummary.netPnlUsd > 0 ? 'is-up' : copyPnlSummary.netPnlUsd < 0 ? 'is-down' : ''">{{ formatSignedUsd(copyPnlSummary.netPnlUsd) }}</b>
            <span class="pf-copy-detail">
              <template v-if="!copyPnlSummary.hasClosedOrLivePnl">{{ isZh ? '暂无已平仓跟单' : 'No closed copy trades yet' }}</template>
              <template v-else>{{ isZh ? '已实现' : 'Realized' }} {{ formatSignedUsd(copyPnlSummary.realizedPnlUsd) }} · {{ isZh ? '浮盈' : 'uPnL' }} {{ formatSignedUsd(copyPnlSummary.unrealizedPnlUsd) }}</template>
            </span>
          </div>
          <div class="pf-copy-cell">
            <span class="pf-copy-k">{{ isZh ? '活跃跟单' : 'Active Follows' }}</span>
            <b class="pf-copy-v is-accent">{{ copyPnlSummary.activeFollowsCount }}<span v-if="copyPnlSummary.pausedFollowsCount > 0" class="pf-copy-muted"> · {{ copyPnlSummary.pausedFollowsCount }} {{ isZh ? '暂停' : 'paused' }}</span></b>
            <span class="pf-copy-detail">{{ isZh ? '敞口' : 'Exposure' }} ${{ copyPnlSummary.totalExposureUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</span>
          </div>
          <div class="pf-copy-cell">
            <span class="pf-copy-k">{{ isZh ? '累计执行 / 跳过' : 'Lifetime Executed / Skipped' }}</span>
            <b class="pf-copy-v"><span class="is-up">{{ copyPnlSummary.okCount }}</span><span class="pf-copy-muted"> / {{ copyPnlSummary.skippedCount }}</span></b>
            <span class="pf-copy-detail">{{ isZh ? '成交' : 'Filled' }} {{ copyPnlSummary.okCount }} · {{ isZh ? '跳过' : 'Skipped' }} {{ copyPnlSummary.skippedCount }}<template v-if="copyPnlSummary.failedCount > 0"> · <span class="is-down">{{ isZh ? '异常' : 'Failed' }} {{ copyPnlSummary.failedCount }}</span></template></span>
          </div>
          <div class="pf-copy-cell">
            <span class="pf-copy-k">{{ isZh ? '手续费与资金费' : 'Fees & Funding' }}</span>
            <b class="pf-copy-v">-${{ Math.abs(copyPnlSummary.totalFeesUsd).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</b>
            <span class="pf-copy-detail">{{ isZh ? '资金费' : 'Funding' }} <span :class="copyPnlSummary.fundingUsd > 0 ? 'is-up' : copyPnlSummary.fundingUsd < 0 ? 'is-down' : ''">{{ formatSignedUsd(copyPnlSummary.fundingUsd) }}</span></span>
          </div>
        </div>
      </section>

      <section v-if="referralLink" class="pf-ref-strip" :aria-label="isZh ? '邀请返佣' : 'Invite & Rebate'">
        <div class="ref-meta">
          <span class="ref-title">{{ isZh ? '邀请返佣' : 'Invite & Rebate' }}</span>
          <div class="ref-stats mono tnum">
            <span><span class="ref-stat-k">{{ isZh ? '已邀请' : 'Invited' }}</span> <b>{{ referralData?.refereeCount ?? 0 }}</b></span>
            <span class="ref-sep">·</span>
            <span><span class="ref-stat-k">{{ isZh ? '累计返佣' : 'Rebate' }}</span> <b class="is-up">${{ totalRebateDisplay }}</b></span>
          </div>
        </div>
        <div class="ref-controls">
          <code class="ref-link mono">{{ referralLink }}</code>
          <button type="button" class="ref-copy-btn" @click="copyReferralLink">{{ refCopied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制链接' : 'Copy Link') }}</button>
          <button type="button" class="ref-share-btn" @click="shareModalOpen = true">{{ isZh ? '分享海报 (X / TG)' : 'Share Card (X / TG)' }}</button>
        </div>
      </section>

      <section class="pf-section"><div class="pf-sec-head"><h2 class="pf-h2">{{ t('pfPositionsTitle') }}</h2></div><div class="pf-sec-body"><AssetPositions /></div></section>
      <section class="pf-section"><div class="pf-sec-head"><h2 class="pf-h2">{{ t('pfOrdersTitle') }}</h2></div><div class="pf-sec-body"><OpenOrders /></div></section>

      <section class="pf-section">
        <div class="pf-sec-head"><h2 class="pf-h2">{{ t('pfHoldingsTitle') }}</h2></div>
        <div class="pf-holdings">
          <div class="pf-hold">
            <div class="hold-label">{{ t('pfSpotTokens') }}</div>
            <div v-if="spotOtherTokens.length" class="hold-list">
              <div v-for="tk in spotOtherTokens" :key="tk.coin" class="hold-row"><span class="hold-coin mono">{{ tk.coin }}</span><span class="hold-amt mono tnum">{{ Number(tk.total).toLocaleString(undefined, { maximumFractionDigits: 6 }) }}</span></div>
              <div class="hold-row hold-usdc"><span class="hold-coin mono">USDC</span><span class="hold-amt mono tnum">${{ spotUsdcBalance.toFixed(2) }}</span></div>
            </div>
            <div v-else class="hold-empty mono tnum">USDC ${{ spotUsdcBalance.toFixed(2) }}</div>
          </div>
          <div class="pf-hold">
            <div class="hold-label">{{ t('pfVault') }}</div>
            <div v-if="vaultEntries.length" class="hold-list">
              <div v-for="v in vaultEntries" :key="v.vaultAddress" class="hold-row">
                <span class="hold-coin mono">{{ shortAddr(v.vaultAddress) }}</span>
                <span class="hold-amt mono tnum">${{ Number(v.equity).toFixed(2) }}<span v-if="v.lockedUntilTimestamp && v.lockedUntilTimestamp > Date.now()" class="hold-lock"> · {{ t('pfVaultLocked') }} {{ lockDate(v.lockedUntilTimestamp) }}</span></span>
              </div>
            </div>
            <div v-else class="hold-empty">{{ t('pfNone') }}</div>
          </div>
        </div>
      </section>

      <section class="pf-section"><div class="pf-sec-head"><h2 class="pf-h2">{{ t('pfHistoryTitle') }}</h2></div><div class="pf-sec-body"><UserFills /></div></section>
    </template>
    <ShareCardModal v-model="shareModalOpen" :payload="portfolioSharePayload" filename="hypercoco-portfolio.png" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import AccountInfo from '@/components/AccountInfo.vue'
import CodeBadge from '@/components/Terminal/CodeBadge.vue'
import { shortAddr } from '@/utils/format'
import AssetPositions from '@/components/Foot/AssetPositions.vue'
import OpenOrders from '@/components/Foot/OpenOrders.vue'
import UserFills from '@/components/Foot/UserFills.vue'
import useAccount from '@/hooks/useAccount'
import useApi from '@/hooks/useApi'
import useAuth from '@/hooks/useAuth'
import useFollows from '@/hooks/useFollows'
import useWallet from '@/hooks/useWallet'
import useI18n from '@/hooks/useI18n'
import ShareCardModal from '@/components/ShareCardModal.vue'
import type { ShareCardPayload } from '@/utils/shareCard'
import { aggregatePortfolioCopyPnl } from '@/utils/copyGuardrails'

interface ReferralRes { code?: string; refereeCount?: number; totalRebateUsd?: number; paidRebateUsd?: number; unpaidRebateUsd?: number }

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const router = useRouter()
const { walletAddress } = useWallet()
const { isAuthenticated, me } = useAuth()
const { api } = useApi()
const { spotOtherTokens, spotUsdcBalance, vaultEntries, summaryInfo, unrealizedPnl, positionCount } = useAccount()
const { follows, portfolioSummary, fetchFollows } = useFollows()

const copyPnlSummary = computed(() => aggregatePortfolioCopyPnl(follows.value, portfolioSummary.value))
const formatSignedUsd = (v: number) => !Number.isFinite(v) || Math.abs(v) < 0.005 ? '$0.00' : `${v > 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const shareModalOpen = ref(false)
const referralData = ref<ReferralRes | null>(null)
const refCopied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null
const myAddress = computed(() => (walletAddress.value || me.value?.address || '').toLowerCase())
const referralLink = computed(() => {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://hypercoco.com'
  return referralData.value?.code ? `${origin}/?ref=${referralData.value.code}` : myAddress.value ? `${origin}/?ref=${myAddress.value}` : ''
})
const totalRebateDisplay = computed(() => {
  const d = referralData.value
  if (!d) return '0.00'
  const total = typeof d.totalRebateUsd === 'number' ? d.totalRebateUsd : Number(d.paidRebateUsd ?? 0) + Number(d.unpaidRebateUsd ?? 0)
  return Number.isFinite(total) ? total.toFixed(2) : '0.00'
})

const portfolioSharePayload = computed<ShareCardPayload | null>(() => {
  if (!walletAddress.value) return null
  const equity = summaryInfo.value.accountValue
  const upnl = unrealizedPnl.value
  const pnlStr = `${upnl >= 0 ? '+' : '-'}$${Math.abs(upnl).toFixed(2)}`
  return {
    kind: 'portfolio',
    kicker: isZh.value ? '链上金融资产总览 · 非托管' : 'ON-CHAIN FINANCE · NON-CUSTODIAL',
    title: isZh.value ? '24/7 美股 · 原油 · 黄金 & 加密资产' : '24/7 US Stocks, Oil, Gold & Crypto',
    subtitle: shortAddr(walletAddress.value),
    heroLabel: isZh.value ? '账户总净值' : 'ACCOUNT EQUITY',
    heroValue: `$${equity.toFixed(2)}`,
    heroTone: upnl >= 0 ? 'up' : 'down',
    stats: [
      { label: isZh.value ? '未实现盈亏' : 'UNREALIZED PNL', value: pnlStr, tone: upnl >= 0 ? 'up' : 'down' },
      { label: isZh.value ? '当前持仓' : 'POSITIONS', value: String(positionCount.value), tone: 'neutral' },
      { label: isZh.value ? '已邀请' : 'INVITED', value: String(referralData.value?.refereeCount ?? 0), tone: 'accent' },
    ],
    tags: [isZh.value ? '0% 盈利抽成' : '0% PROFIT FEE', 'NON-CUSTODIAL', 'HYPERCOCO'],
    url: referralLink.value || (typeof window !== 'undefined' ? `${window.location.origin}/assets` : 'https://hypercoco.com'),
    shareText: isZh.value ? `我在 HyperCoco 进行 24/7 链上美股、原油、黄金与加密资产交易与跟单，当前账户净值 $${equity.toFixed(2)}：` : 'Trading & copy-trading 24/7 US Stocks, Oil, Gold & Crypto on-chain on HyperCoco:',
  }
})

async function fetchReferral() {
  if (!isAuthenticated.value) { referralData.value = null; return }
  try { referralData.value = await api.get<ReferralRes>('/api/referral') } catch { /* best-effort */ }
}

watch(() => isAuthenticated.value, (authed) => {
  if (authed) { void fetchReferral(); void fetchFollows() }
  else { referralData.value = null; follows.value = []; portfolioSummary.value = null }
}, { immediate: true })

async function copyReferralLink() {
  if (!referralLink.value) return
  try {
    await navigator.clipboard.writeText(referralLink.value)
    refCopied.value = true
    ElMessage.success(isZh.value ? '邀请链接已复制' : 'Referral link copied')
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { refCopied.value = false }, 2000)
  } catch {
    ElMessage.warning(t('referralCopyFail'))
  }
}

const lockDate = (ms: number) => new Date(ms).toLocaleDateString()
</script>

<style lang="scss" scoped>
.portfolio { width: 100%; padding: 0 0 32px; font-family: var(--hc-font-ui); }
.mono { font-family: var(--hc-font-mono); } .tnum { font-variant-numeric: tabular-nums; }
.is-up { color: var(--hc-up); } .is-down { color: var(--hc-down); } .is-accent { color: var(--hc-accent); }
.pf-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px solid var(--hc-line); }
.pf-header-left, .pf-badges { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pf-kicker { color: var(--hc-faint); font-size: 11px; font-weight: 600; letter-spacing: 0.08em; }
.pf-title { margin: 0; font-size: 16px; font-weight: 600; color: var(--hc-ink); }
.pf-sim-link { font-size: 11.5px; color: var(--hc-accent); text-decoration: none; &:hover { text-decoration: underline; } }
.pf-addr { font-size: 11.5px; color: var(--hc-muted); padding: 2px 7px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); }
.pf-connect { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 24px 0; border-bottom: 1px solid var(--hc-line); color: var(--hc-muted); font-size: 13px; p { margin: 0; } }
.pf-cta { height: 32px; padding: 0 14px; border: 1px solid var(--hc-accent); border-radius: var(--hc-radius); background: var(--hc-accent); color: var(--hc-accent-ink); font-size: 12.5px; font-weight: 600; cursor: pointer; }
.pf-block { padding: 12px 0; }
.pf-copy-card { margin-bottom: 12px; padding: 12px 14px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); background: var(--hc-surface-2); }
.pf-copy-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.pf-copy-title-wrap { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.pf-copy-title { font-size: 13px; font-weight: 600; color: var(--hc-ink); }
.pf-copy-sub { font-size: 11px; color: var(--hc-faint); }
.pf-copy-manage { font-size: 11.5px; color: var(--hc-accent); text-decoration: none; &:hover { text-decoration: underline; } }
.pf-copy-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.pf-copy-cell { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg); }
.pf-copy-k { font-family: var(--hc-font-ui); font-size: 11px; color: var(--hc-faint); }
.pf-copy-v { font-size: 15px; font-weight: 700; color: var(--hc-ink); }
.pf-copy-muted { font-size: 11.5px; font-weight: 400; color: var(--hc-muted); }
.pf-copy-detail { font-family: var(--hc-font-ui); font-size: 11px; color: var(--hc-muted); }
.pf-ref-strip { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 14px; margin-bottom: 12px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-surface-2); }
.ref-meta, .ref-stats, .ref-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.ref-title { font-weight: 600; color: var(--hc-ink); }
.ref-stat-k, .ref-sep { color: var(--hc-faint); }
.ref-link { padding: 3px 8px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg); font-size: 11px; color: var(--hc-muted); max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ref-copy-btn, .ref-share-btn { height: 26px; padding: 0 10px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); background: transparent; color: var(--hc-ink); font-size: 11.5px; font-weight: 600; cursor: pointer; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } }
.ref-share-btn { border-color: var(--hc-accent); color: var(--hc-accent); }
.pf-section { margin-top: 14px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius); background: var(--hc-bg); overflow: hidden; }
.pf-sec-head { padding: 9px 14px; border-bottom: 1px solid var(--hc-line); background: var(--hc-surface-2); }
.pf-h2 { margin: 0; font-size: 13px; font-weight: 600; color: var(--hc-ink); }
.pf-sec-body { padding: 8px 12px; }
.pf-holdings { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.pf-hold { padding: 12px 14px; border-right: 1px solid var(--hc-line); &:last-child { border-right: none; } }
.hold-label { font-size: 11.5px; font-weight: 600; color: var(--hc-faint); margin-bottom: 8px; }
.hold-list { display: flex; flex-direction: column; gap: 6px; }
.hold-row { display: flex; justify-content: space-between; font-size: 12.5px; }
.hold-coin { font-weight: 600; } .hold-lock, .hold-empty { font-size: 12px; color: var(--hc-muted); }
@media (max-width: 900px) { .pf-copy-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .pf-holdings { grid-template-columns: 1fr; } .pf-hold { border-right: none; border-bottom: 1px solid var(--hc-line); &:last-child { border-bottom: none; } } }
</style>
