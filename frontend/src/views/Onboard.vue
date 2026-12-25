<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElButton, ElSteps, ElStep, ElMessage, ElAlert } from 'element-plus'
import useAuth from '@/hooks/useAuth'
import useOnboard from '@/hooks/useOnboard'
import useI18n from '@/hooks/useI18n'
import useApi from '@/hooks/useApi'
import { useMobile } from '@/hooks/useMobile'
import { safeAppRedirect } from '@/utils/safeRedirect'
import { WalletAccountMismatchError, WalletAuthorizationError } from '@/utils/wallet-auth'

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const router = useRouter()
const route = useRoute()
const { api } = useApi()
const { me, isAuthenticated, refreshMe } = useAuth()
const { step, agentAddress, error, activateAgentWallet, approveBuilderFee } = useOnboard()
const { isMobile } = useMobile()

const returnPath = computed(() => safeAppRedirect(route.query.redirect))
const targetTrader = computed<string | null>(() => {
  const raw = typeof route.query.redirect === 'string' ? route.query.redirect : ''
  const match = raw.match(/[?&]trader=(0x[a-fA-F0-9]{10,42})/i)
  return match ? match[1] : null
})

interface TradingReadiness {
  address: string
  operator: { ready: boolean }
  funded: boolean
  permissions: { agentApproved: boolean; builderApproved: boolean }
  agentAuthIssue?: 'EXPIRED' | 'MISSING'
  execution: { network: 'mainnet' | 'testnet'; executorEnabled: boolean; reconciliationWorkerEnabled: boolean }
  walletActionsEnabled: boolean
  builderFeeBps: number
  effectiveBuilderFeeBps: number
  canConfirm: boolean
}
const readiness = ref<TradingReadiness | null>(null)
const readinessLoading = ref(false)

async function loadReadiness(): Promise<void> {
  readinessLoading.value = true
  try {
    const value = await api.get<TradingReadiness>('/api/onboarding/readiness')
    readiness.value = value.address?.toLowerCase() === me.value?.address?.toLowerCase() ? value : null
  } catch {
    readiness.value = null
  } finally {
    readinessLoading.value = false
  }
}

onMounted(async () => {
  if (!isAuthenticated.value) {
    router.replace({ path: '/login', query: { redirect: returnPath.value } })
    return
  }
  await Promise.all([refreshMe(), loadReadiness()])
})

const hasAgent = computed(() => readiness.value ? readiness.value.permissions.agentApproved : !!me.value?.agentApprovedAt)
const hasBuilder = computed(() => readiness.value ? readiness.value.permissions.builderApproved : !!me.value?.builderApproved)
const isUnfunded = computed(() => readiness.value !== null && !readiness.value.funded)
const agentAuthIssue = computed(() => readiness.value?.agentAuthIssue ?? null)
const needsBuilderOnly = computed(() => hasAgent.value && !hasBuilder.value)
const walletActionsEnabled = computed(() => readiness.value?.walletActionsEnabled === true)
const effectiveBuilderFeeBps = computed(() => readiness.value?.effectiveBuilderFeeBps ?? 0)
const builderFeeBps = computed(() => readiness.value?.builderFeeBps ?? 0)
const feeCap = computed(() => readiness.value ? `${builderFeeBps.value / 100}% (${builderFeeBps.value} bps)` : '—')
const readyToTrade = computed(() => !!readiness.value?.canConfirm && walletActionsEnabled.value)
const blocker = computed(() => {
  if (!readiness.value) return isZh.value ? '暂时无法读取账户状态。' : 'Account status unavailable.'
  if (!walletActionsEnabled.value) return isZh.value ? '当前环境仅供浏览，真实钱包操作已关闭。' : 'Wallet actions are disabled in this environment.'
  if (!readiness.value.operator.ready) return isZh.value ? '运营方配置未就绪。' : 'Operator setup is incomplete.'
  if (!readiness.value.execution.reconciliationWorkerEnabled) return isZh.value ? '订单对账服务未就绪。' : 'Order reconciliation is unavailable.'
  return isZh.value ? '请检查入金和授权状态。' : 'Check funding and permissions.'
})

const activeStep = computed(() => {
  if (!isAuthenticated.value) return 0
  if (isUnfunded.value) return 1
  if (!readyToTrade.value) return 2
  return 3
})

async function handleActivateAgent() {
  try {
    if (!walletActionsEnabled.value) {
      throw new Error(isZh.value ? '当前环境未启用真实钱包授权。' : 'Live wallet authorization is unavailable in this environment.')
    }
    if (!hasAgent.value) await activateAgentWallet()
    if (!hasBuilder.value) await approveBuilderFee(builderFeeBps.value)
    await Promise.all([refreshMe(), loadReadiness()])
    if (!readyToTrade.value) return
    ElMessage.success(t('onboardTradingEnabled'))
    if (hasAgent.value && hasBuilder.value && route.query.redirect) {
      ElMessage.info(t('onboardReturnReady'))
    }
  } catch (e) {
    await Promise.all([refreshMe(), loadReadiness()])
    const msg = (e as Error).message || ''
    const rejected = (e as { code?: number }).code === 4001 || /reject|denied|cancell?ed/i.test(msg)
    if (rejected) {
      ElMessage.warning(t('onboardSignCancelled'))
    } else if (e instanceof WalletAccountMismatchError) {
      ElMessage.error(t('errWalletAccountMismatch', { expected: shortenAddress(e.expected), actual: shortenAddress(e.actual) }))
    } else if (e instanceof WalletAuthorizationError || (e as { code?: number }).code === 4100 || /not been authorized/i.test(msg)) {
      ElMessage.warning(t('errWalletNotAuthorized'))
    } else {
      ElMessage.error(msg)
    }
  }
}

function shortenAddress(address: string): string {
  const a = String(address || '').toLowerCase()
  return a.length < 12 ? a : `${a.slice(0, 6)}…${a.slice(-4)}`
}
</script>

<template>
  <div class="onboard-page">
    <header class="onboard-head">
      <span class="onboard-kicker mono">HYPERCOCO · ONBOARDING</span>
      <h1>{{ t('onboardTitle') }}</h1>
      <p class="hint">{{ t('onboardSubtitle') }}</p>
    </header>

    <div v-if="targetTrader" class="trader-ctx">
      <i class="ctx-dot" />
      <span>{{ isZh ? '授权完成后可返回跟单' : 'Return to copy trading after setup' }}</span>
      <code class="mono">{{ shortenAddress(targetTrader) }}</code>
    </div>

    <div class="steps-wrap">
      <el-steps :active="activeStep" finish-status="success" :align-center="!isMobile" :direction="isMobile ? 'vertical' : 'horizontal'">
        <el-step :title="isZh ? '连接钱包' : 'Connect Wallet'" :description="t('onboardStepLoginDesc')" />
        <el-step :title="isZh ? '账户入金 USDC' : 'Fund USDC'" :description="isZh ? '确保 Hyperliquid 账户有可用 USDC 保证金' : 'Ensure USDC margin is funded on Hyperliquid'" />
        <el-step :title="isZh ? '签名授权 Agent & Builder' : 'Authorize Agent & Builder'" :description="t('onboardStepTradingDesc', { feeCap })" />
      </el-steps>
    </div>

    <div class="card">
      <p v-if="readiness" class="mono">{{ isZh ? (readiness.execution.network === 'mainnet' ? '主网' : '测试网') : readiness.execution.network }} · {{ readiness.execution.executorEnabled ? (isZh ? '真实执行' : 'live') : (isZh ? '模拟执行' : 'simulated') }}</p>
      <template v-if="!isAuthenticated">
        <h3>{{ t('onboardLoginHeading') }}</h3>
        <p>{{ t('onboardLoginBody') }}</p>
        <el-button type="primary" @click="router.push({ path: '/login', query: { redirect: returnPath } })">{{ t('onboardGoLogin') }}</el-button>
      </template>

      <template v-else-if="!hasAgent || !hasBuilder">
        <ul class="sec-check" data-testid="onboard-security-checklist" aria-label="Agent wallet security">
          <li><span class="sec-tag">[TRADE_ONLY]</span> {{ isZh ? '代理钱包仅可交易，无法转账' : 'Agent wallet can place trades only' }}</li>
          <li><span class="sec-tag">[NO_WITHDRAW]</span> {{ isZh ? '无提现权限，交易仍可能产生亏损' : 'No withdrawal rights. Trading can still cause losses.' }}</li>
          <li><span class="sec-tag">[REVOCABLE]</span> {{ isZh ? '可随时在 Hyperliquid 撤销授权' : 'Revoke anytime on Hyperliquid' }}</li>
        </ul>

        <div v-if="isUnfunded && walletActionsEnabled" class="fund-box" data-testid="onboard-unfunded">
          <div class="fund-head"><i class="dot-warn" /><span>{{ isZh ? '需要先完成 Hyperliquid USDC 入金' : 'Fund Hyperliquid USDC First' }}</span></div>
          <p class="fund-body">
            {{ isZh ? 'Hyperliquid 要求主账户已有可用 USDC 后才能注册非托管 Agent 交易权限。入金到账后点击刷新即可继续签名授权。' : 'Hyperliquid requires USDC margin in your account before registering a non-custodial Agent signer. Deposit USDC, then refresh readiness to sign.' }}
          </p>
          <div class="row">
            <el-button type="primary" @click="router.push({ path: '/assets', query: { action: 'deposit' } })">{{ isZh ? '前往入金 USDC →' : 'Deposit USDC →' }}</el-button>
            <el-button :loading="readinessLoading" @click="loadReadiness">{{ isZh ? '已入金，刷新状态' : 'Refresh Status' }}</el-button>
          </div>
        </div>

        <h3>{{ needsBuilderOnly ? t('onboardBuilderOnlyHeading') : t('onboardTradingHeading') }}</h3>
        <p>{{ needsBuilderOnly ? t('onboardBuilderOnlyBody', { feeCap }) : t('onboardTradingBody', { feeCap }) }}</p>
        <p class="fee-note mono">{{ isZh ? `当前 Builder 费率 ${effectiveBuilderFeeBps} bps` : `Current Builder fee ${effectiveBuilderFeeBps} bps` }}</p>
        <p v-if="!walletActionsEnabled" class="disabled-message" role="status">{{ blocker }}</p>
        <el-alert v-if="agentAuthIssue === 'EXPIRED' || agentAuthIssue === 'MISSING'" :title="t(agentAuthIssue === 'EXPIRED' ? 'onboardAgentAuthExpired' : 'onboardAgentAuthMissing')" type="warning" show-icon :closable="false" style="margin-bottom: 12px" />
        <el-button type="primary" :disabled="!walletActionsEnabled" :loading="step === 'agent' || step === 'agent_signing' || step === 'builder' || step === 'builder_signing' || readinessLoading" @click="handleActivateAgent">
          {{ needsBuilderOnly ? t('onboardEnableBuilderFee') : agentAuthIssue ? t('onboardReEnableTrading') : t('onboardEnableTrading') }}
        </el-button>
        <p v-if="step === 'agent' || step === 'agent_signing'" class="sign-progress"><i class="dot-accent" /><span>{{ t('onboardSignStep1') }}</span></p>
        <p v-else-if="step === 'builder' || step === 'builder_signing'" class="sign-progress"><i class="dot-accent" /><span>{{ t('onboardSignStep2', { feeCap }) }}</span></p>
        <el-alert v-if="agentAddress && readyToTrade" :title="t('onboardTradingEnabledWithAddress', { address: agentAddress })" type="success" show-icon :closable="false" style="margin-top: 12px" />
      </template>

      <template v-else-if="!readyToTrade">
        <p>{{ blocker }}</p>
        <el-button :loading="readinessLoading" @click="loadReadiness">{{ isZh ? '刷新账户状态' : 'Refresh status' }}</el-button>
      </template>
      <template v-else>
        <h3 class="done-head"><i class="dot-up" /><span>{{ t('onboardDoneHeading') }}</span></h3>
        <p>{{ t('onboardDoneBody') }}</p>
        <div class="row done-cta">
          <el-button type="primary" size="large" @click="router.push(returnPath)">{{ route.query.redirect ? t('onboardReturnToFlow') : t('onboardViewLeaderboard') }}</el-button>
          <el-button size="large" @click="router.push('/trade')">{{ t('onboardBackToTrade') }}</el-button>
        </div>
      </template>

      <el-alert v-if="error" :title="error" type="error" :closable="false" style="margin-top: 16px" />
    </div>
  </div>
</template>

<style scoped lang="scss">
.onboard-page { max-width: 720px; margin: 32px auto; padding: 0 16px; font-family: var(--hc-font-ui); color: var(--hc-ink); }
.onboard-head { padding-bottom: 14px; border-bottom: 1px solid var(--hc-line); h1 { margin: 6px 0 6px; font-size: 22px; font-weight: 600; color: var(--hc-ink); } }
.onboard-kicker { display: inline-block; font-size: 10.5px; letter-spacing: 0.08em; color: var(--hc-accent); font-weight: 600; }
.mono { font-family: var(--hc-font-mono); }
.hint { margin: 0; color: var(--hc-muted); font-size: 13px; line-height: 1.55; }
.trader-ctx { display: flex; align-items: center; gap: 8px; margin-top: 14px; padding: 9px 12px; background: var(--hc-surface-2); border: 1px solid var(--hc-line); border-left: 2px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); font-size: 12.5px; }
.ctx-dot, .dot-accent { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-accent); flex-shrink: 0; }
.dot-warn { width: 7px; height: 7px; border-radius: 50%; background: var(--hc-warn); flex-shrink: 0; }
.dot-up { width: 7px; height: 7px; border-radius: 50%; background: var(--hc-up); flex-shrink: 0; }
.steps-wrap { margin: 18px 0; }
.card { padding: 20px 0; border-top: 1px solid var(--hc-line); h3 { margin: 0 0 8px; font-size: 16px; font-weight: 600; color: var(--hc-ink); } p { margin: 0 0 14px; font-size: 13px; color: var(--hc-muted); line-height: 1.55; } }
.sec-check { list-style: none; margin: 0 0 18px; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: var(--hc-muted); }
.sec-tag { color: var(--hc-accent); font-weight: 700; margin-right: 4px; }
.fund-box { margin-bottom: 18px; padding: 12px 14px; background: var(--hc-bg); border: 1px solid var(--hc-warn); border-left: 3px solid var(--hc-warn); border-radius: var(--hc-radius, 3px); }
.fund-head { display: flex; align-items: center; gap: 8px; font-size: 13.5px; font-weight: 600; color: var(--hc-warn); margin-bottom: 6px; }
.fund-body { margin: 0 0 10px; font-size: 12.5px; color: var(--hc-muted); }
.fee-note { margin: -4px 0 12px; font-size: 12px; color: var(--hc-muted); }
.sign-progress { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-size: 12.5px; color: var(--hc-accent); }
.done-head { display: flex; align-items: center; gap: 8px; }
.row { display: flex; gap: 10px; flex-wrap: wrap; }
.done-cta { margin: 16px 0 22px; }
.telegram-section { padding-top: 18px; border-top: 1px solid var(--hc-line); h4 { margin: 0 0 8px; font-size: 14px; font-weight: 600; } }
.tg-open-link, .link-actions { display: inline-block; margin-top: 12px; text-decoration: none; }
.tg-manual { margin-top: 12px; font-size: 12.5px; color: var(--hc-muted); summary { cursor: pointer; margin-bottom: 8px; } }
@media (max-width: 768px) { .onboard-page { margin: 16px auto; padding: 0 12px; } .card { padding: 14px 0; } .row { flex-direction: column; :deep(.el-button) { width: 100%; margin: 0; } } }
</style>
