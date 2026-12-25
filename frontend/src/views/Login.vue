<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElButton, ElMessage } from 'element-plus'
import useAuth from '@/hooks/useAuth'
import useI18n from '@/hooks/useI18n'
import useWallet from '@/hooks/useWallet'
import WalletConnect from '@/components/WalletConnect.vue'
import { safeAppRedirect } from '@/utils/safeRedirect'

const router = useRouter()
const route = useRoute()
const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { isAuthenticated, me, signOut } = useAuth()
const { disconnectWallet } = useWallet()

const targetTrader = computed<string | null>(() => {
  const raw = typeof route.query.redirect === 'string' ? route.query.redirect : ''
  const match = raw.match(/[?&]trader=(0x[a-fA-F0-9]{10,42})/i)
  return match ? match[1] : null
})

function shortAddr(a?: string | null): string {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : ''
}

function handleSignOut() {
  disconnectWallet()
  signOut()
  ElMessage.info(t('loginSignedOut'))
}
</script>

<template>
  <div class="login-page">
    <div class="login-panel">
      <header class="login-head">
        <span class="login-kicker mono">HYPERCOCO · AUTH</span>
        <h1>{{ t('loginTitle') }}</h1>
        <p class="hint">{{ t('loginSubtitle') }}</p>
      </header>

      <div v-if="targetTrader" class="trader-ctx" data-testid="login-trader-context">
        <i class="ctx-dot" />
        <span>{{ isZh ? '登录后继续跟单' : 'Sign in to continue copying' }}</span>
        <code class="mono">{{ shortAddr(targetTrader) }}</code>
      </div>

      <div v-if="!isAuthenticated" class="actions">
        <div class="wallet-wrap">
          <WalletConnect />
        </div>
      </div>

      <div v-else class="status">
        <p class="signed-line">
          <i class="status-dot" />
          <span>{{ t('loginSignedInAs') }}</span>
          <code class="mono">{{ shortAddr(me?.address) }}</code>
        </p>
        <p class="trading-state">
          {{ me?.agentApprovedAt ? t('loginTradingEnabledReady') : t('loginTradingEnabledSetup') }}
        </p>
        <div class="row">
          <el-button type="primary" @click="router.push({ path: '/onboard', query: { redirect: safeAppRedirect(route.query.redirect) } })">
            {{ t('loginFinishSetup') }}
          </el-button>
          <el-button @click="router.push(safeAppRedirect(route.query.redirect))">
            {{ t('loginViewLeaderboard') }}
          </el-button>
          <el-button type="danger" plain @click="handleSignOut">
            {{ t('loginSignOut') }}
          </el-button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.login-page { max-width: 560px; margin: 48px auto; padding: 0 16px; font-family: var(--hc-font-ui); color: var(--hc-ink); }
.login-panel { padding: 24px; background: var(--hc-surface-2); border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); }
.login-head { padding-bottom: 16px; border-bottom: 1px solid var(--hc-line); h1 { margin: 6px 0 8px; font-size: 22px; font-weight: 600; color: var(--hc-ink); line-height: 1.25; } }
.login-kicker { display: inline-block; font-size: 10.5px; letter-spacing: 0.08em; color: var(--hc-accent); font-weight: 600; }
.mono { font-family: var(--hc-font-mono); }
.hint { margin: 0; color: var(--hc-muted); font-size: 13px; line-height: 1.55; }
.trader-ctx { display: flex; align-items: center; gap: 8px; margin-top: 16px; padding: 9px 12px; background: var(--hc-bg); border: 1px solid var(--hc-line); border-left: 2px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); font-size: 12.5px; color: var(--hc-ink); }
.ctx-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-accent); flex-shrink: 0; }
.actions { margin-top: 20px; display: flex; flex-direction: column; gap: 12px; }
.wallet-wrap { display: flex; align-items: center; :deep(.el-button) { font-family: var(--hc-font-ui); border-radius: var(--hc-radius, 3px); } }
.status { margin-top: 20px; }
.signed-line { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 13.5px; color: var(--hc-ink); }
.status-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--hc-up); flex-shrink: 0; }
code { background: var(--hc-bg); border: 1px solid var(--hc-line); color: var(--hc-ink); padding: 1px 6px; border-radius: var(--hc-radius-sm, 2px); font-family: var(--hc-font-mono); font-size: 12px; }
.trading-state { margin: 0; color: var(--hc-muted); font-size: 13px; line-height: 1.5; }
.status .row { display: flex; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
@media (max-width: 768px) { .login-page { margin: 20px auto; padding: 0 12px; } .login-panel { padding: 16px; } .status .row { flex-direction: column; :deep(.el-button) { width: 100%; margin: 0; } } }
</style>
