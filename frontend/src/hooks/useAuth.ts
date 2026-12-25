import { computed, ref } from 'vue';
import { createGlobalState } from '@vueuse/core';
import { BrowserProvider, getAddress } from 'ethers';
import {
  buildSiweMessage,
  isSessionAccountMismatch,
  isUserRejection,
} from '@/utils/wallet-auth';
import { ElMessage } from 'element-plus';
import i18n from '@/i18n';
import useApi from './useApi';
import useProvider from './useProvider';
import useWallet from './useWallet';

interface NonceResponse {
  nonce: string;
}

interface VerifyResponse {
  token: string;
  address: string;
  chainId: number;
}

interface MeResponse {
  user: {
    address: string;
    agentAddress: string | null;
    agentApprovedAt: string | null;
    builderApproved: boolean;
    builderMaxFeeBps: number | null;
    builderApprovedAt: string | null;
    riskPreference: string | null;
    maxLeverage: number | null;
    dailyLossLimitUsdc: string | null;
    favoriteCoins: string[];
    copyTradingPreference: unknown;
    telegramChatId: string | null;
    timezone: string;
  } | null;
}

export const useAuthState = createGlobalState(() => {
  const me = ref<MeResponse['user']>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);
  return { me, loading, error };
});

/**
 * Decode a JWT's `exp` (ms epoch) WITHOUT any library or signature check — we only
 * need it to know whether the token is still within its server-issued TTL. Returns 0 on any
 * malformed token so it reads as expired/invalid. Pure client-side, no network.
 */
function jwtExpMs(token: string): number {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

let guardsInstalled = false;
/** Drop a session whose JWT belongs to a different account than the wallet now exposes. */
function installSessionGuards(): void {
  if (guardsInstalled || typeof window === 'undefined') return;
  guardsInstalled = true;
  window.addEventListener('hc:accounts-changed', (ev) => {
    const accounts = ((ev as CustomEvent).detail?.accounts ?? []) as string[];
    const { jwt } = useApi();
    const { me } = useAuthState();
    if (!jwt.value) return;
    if (accounts.length === 0 || isSessionAccountMismatch(jwt.value, accounts[0])) {
      jwt.value = null;
      me.value = null;
      try {
        ElMessage.warning(i18n.global.t('errSessionExpired'));
      } catch {
        /* no DOM */
      }
    }
  });
}

export default function useAuth() {
  installSessionGuards();
  const { api, jwt } = useApi();
  const { me, loading, error } = useAuthState();
  // A JWT can linger in localStorage after its TTL — presence != validity.
  // Check `exp` so an expired token reads as logged-OUT, instead of a fake "logged in"
  // UI whose every authenticated request silently 401s (the 232 copy-trade bug).
  const isAuthenticated = computed(() => {
    const t = jwt.value;
    return !!t && jwtExpMs(t) > Date.now();
  });

  async function refreshMe(): Promise<void> {
    if (!jwt.value) {
      me.value = null;
      return;
    }
    try {
      const res = await api.get<MeResponse>('/api/auth/me');
      me.value = res.user;
      if (res.user?.address) {
        void bindReferralIfPending(res.user.address);
      }
    } catch (e) {
      error.value = (e as Error).message;
      me.value = null;
    }
  }

  /**
   * If the visitor arrived via someone's ?ref= link (captured to localStorage in
   * main.ts), attribute this account to that referrer. The backend is idempotent
   * + immutable (no self-referral, only sets once), so we just fire-and-forget
   * and clear the pending ref regardless of outcome.
   */
  async function bindReferralIfPending(self: string): Promise<void> {
    let ref: string | null = null;
    try {
      ref = localStorage.getItem('hc_ref');
    } catch {
      return;
    }
    if (!ref) return;
    if (ref.toLowerCase() === self.toLowerCase()) {
      localStorage.removeItem('hc_ref');
      return;
    }
    try {
      // Previously the response was discarded — so even a successful bind gave the
      // invitee zero feedback. Read {bound} and confirm visibly (the founder's ask).
      const res = await api.post<{ bound?: boolean; referredBy?: string | null }>(
        '/api/referral/bind',
        { ref },
      );
      if (res?.bound) {
        ElMessage.success(i18n.global.t('referralBindSuccess', { code: ref }));
      }
    } catch {
      // best-effort; backend validates. Clear anyway so we don't retry forever.
    } finally {
      try {
        localStorage.removeItem('hc_ref');
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Full SIWE flow: nonce → user signs → verify → JWT stored → /me cached.
   *
   * Uses useProvider() which respects EIP-6963 wallet selection. With
   * multiple wallet extensions installed (OKX + MetaMask + Rabby etc),
   * window.ethereum is often a wrapper that throws weird errors deep
   * inside ethers — going through use6963's selected provider avoids
   * those.
   */
  async function signIn(): Promise<void> {
    const { getProvider } = useProvider();
    let rawProvider: unknown;
    try {
      rawProvider = getProvider();
    } catch {
      throw new Error(i18n.global.t('errConnectWalletFirst'));
    }
    loading.value = true;
    error.value = null;
    try {
      // biome-ignore lint/suspicious/noExplicitAny: ethers BrowserProvider
      const provider = new BrowserProvider(rawProvider as any);
      await provider.send('eth_requestAccounts', []);
      const signer = await provider.getSigner();
      const address = getAddress(await signer.getAddress()); // EIP-55 checksummed
      const network = await provider.getNetwork();
      const chainId = Number(network.chainId);

      const { nonce } = await api.get<NonceResponse>('/api/auth/nonce', { auth: false });
      const message = buildSiweMessage({
        domain: window.location.host,
        address,
        uri: window.location.origin,
        chainId,
        nonce,
        issuedAt: new Date().toISOString(),
        expirationTime: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      });
      const signature = await signer.signMessage(message);

      const verify = await api.post<VerifyResponse>(
        '/api/auth/verify',
        { message, signature },
        { auth: false },
      );
      jwt.value = verify.token;
      // The whole app reads useWallet().walletAddress (a global ref): the Home
      // account panel + deposit button, the Onboard EIP-712 `from`, the order
      // form, the positions bar. /login authenticated the JWT but never set it,
      // so every Hero/header login left those surfaces empty and Onboard signing
      // got from='' (the wallet rejects). Set it on success so the front-door
      // login path reaches the same state as the WalletConnect button.
      useWallet().walletAddress.value = address as `0x${string}`;
      await refreshMe();
    } catch (e) {
      // A cancelled signature is a normal choice, not a failure: stay retryable and calm.
      error.value = isUserRejection(e) ? null : (e as Error).message;
      throw e;
    } finally {
      loading.value = false;
    }
  }

  function signOut(): void {
    if (jwt.value) {
      // Best-effort server revocation; clear local state immediately so logout
      // stays responsive even during a transient network outage.
      void api.post('/api/auth/logout', {}).catch(() => undefined);
    }
    jwt.value = null;
    me.value = null;
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('hc:signout'));
  }

  return { jwt, me, loading, error, isAuthenticated, signIn, signOut, refreshMe };
}
