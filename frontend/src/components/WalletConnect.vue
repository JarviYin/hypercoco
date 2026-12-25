<template>
  <div class="wallet-connect">
    <div v-if="!walletAddress" class="connect-section">
      <el-button type="primary" :loading="isConnecting" class="connect-btn" :title="t('walletSignInFree')" @click="connectClick">
        <el-icon><Wallet /></el-icon>
        <span>{{ t('walletConnectWallet') }}</span>
      </el-button>
    </div>

    <div v-else class="wallet-info">
      <el-dropdown @command="handleWalletAction">
        <div class="wallet-display">
          <el-icon><Wallet /></el-icon>
          <span class="address mono tnum">{{ shortAddress }}</span>
          <CodeBadge class="auth-state" :label="isAuthenticated ? 'VERIFIED' : 'VERIFY_SIWE'" :tone="isAuthenticated ? 'up' : 'warn'" />
          <el-icon><ArrowDown /></el-icon>
        </div>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-if="!isAuthenticated" command="signin">
              <el-icon><EditPen /></el-icon>
              {{ t('walletFinishSign') }}
            </el-dropdown-item>
            <el-dropdown-item command="copy">
              <el-icon><CopyDocument /></el-icon>
              {{ t('walletCopyAddress') }}
            </el-dropdown-item>
            <el-dropdown-item command="disconnect" divided>
              <el-icon><SwitchButton /></el-icon>
              {{ t('walletDisconnect') }}
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
    <SelectWallet :dialogVisible="showSelectWallet" @update:dialogVisible="showSelectWallet = false" @selectWallet="connectAndSignIn" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Wallet, ArrowDown, CopyDocument, SwitchButton, EditPen } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import SelectWallet from './SelectWallet.vue'
import CodeBadge from './Terminal/CodeBadge.vue'
import { useWallet, useMobile } from '../hooks'
import useI18n from '../hooks/useI18n'
import useAuth from '../hooks/useAuth'
import { isUserRejection } from '../utils/wallet-auth'
import { useRoute, useRouter } from 'vue-router'

const { signOut, signIn, isAuthenticated, me } = useAuth()
const router = useRouter()
const route = useRoute()
const { isMobile } = useMobile()
const showSelectWallet = ref(false)
const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { walletAddress, isConnecting, shortAddress, connectWallet, copyAddress, disconnectWallet } = useWallet()

const handleWalletAction = async (command: string) => {
  if (command === 'signin') {
    try { await signIn() } catch { ElMessage.warning(t('walletSignInNeeded')) }
  } else if (command === 'copy') {
    await copyAddress()
  } else if (command === 'disconnect') {
    disconnectWallet()
    signOut()
  }
}

const connectAndSignIn = async (walletId = '') => {
  const ok = await connectWallet(walletId)
  if (!ok) return
  if (isAuthenticated.value) return
  try {
    await signIn()
    const currentRoute = typeof route !== 'undefined' ? route : undefined
    const rawRedirect =
      typeof currentRoute?.query?.redirect === 'string'
        ? currentRoute.query.redirect
        : currentRoute?.path && currentRoute.path !== '/login' && currentRoute.path !== '/onboard'
          ? currentRoute.fullPath
          : undefined
    const safeRedirect = typeof rawRedirect === 'string' && rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') ? rawRedirect : undefined
    if (!me.value?.agentApprovedAt || !me.value?.builderApproved) {
      router.push(safeRedirect ? { path: '/onboard', query: { redirect: safeRedirect } } : { path: '/onboard' })
    } else if (currentRoute?.path === '/login') {
      router.push(safeRedirect ?? '/leaderboard')
    }
  } catch (e) {
    if (isUserRejection(e)) {
      ElMessage.info(isZh.value ? '已取消签名。再次点击即可重试，或从菜单切换钱包。' : 'Signature cancelled. Click again to retry, or switch wallet from the menu.')
    } else {
      ElMessage.warning(t('walletSignInNeeded'))
    }
  }
}

const connectClick = () => {
  if (isMobile.value) void connectAndSignIn()
  else showSelectWallet.value = true
}
</script>

<style scoped>
.wallet-connect, .connect-section, .wallet-info { display: flex; align-items: center; }
.connect-btn { display: inline-flex; align-items: center; gap: 5px; font-family: var(--hc-font-ui); border-radius: var(--hc-radius); }
.wallet-display { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; background: var(--hc-surface-2); border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius); cursor: pointer; color: var(--hc-ink); transition: background-color 120ms ease, border-color 120ms ease; }
.wallet-display:hover { background: var(--hc-hover); border-color: var(--hc-accent); }
.auth-state { height: 16px; font-size: 10px; }
.address { font-family: var(--hc-font-mono); font-variant-numeric: tabular-nums; font-size: 12px; font-weight: 500; color: var(--hc-ink); }
@media (max-width: 640px) { .auth-state { display: none; } }
</style>
