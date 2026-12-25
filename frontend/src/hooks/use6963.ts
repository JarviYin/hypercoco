// src/composables/useWallets.ts
import { onMounted, onBeforeUnmount, reactive, computed } from "vue";
import { useLocalStorage, createGlobalState } from "@vueuse/core";
import i18n from "@/i18n";
import { stableWalletId } from "@/utils/wallet-auth";

type Eip1193Provider = {
  request(args: { method: string; params?: any[] | object }): Promise<any>;
  on?: (event: string, handler: (...a: any[]) => void) => void;
  removeListener?: (event: string, handler: (...a: any[]) => void) => void;
  // 常见识别标识：
  isMetaMask?: boolean;
  isOkxWallet?: boolean;
};

type Discovered = {
  id: string; // 我们自定义的稳定ID（优先 uuid，否则 rdns+name）
  name: string; // 展示名
  rdns?: string; // 反向域名（如 io.metamask）
  icon?: string; // base64或url
  provider: Eip1193Provider; // 真正可用的 EIP-1193 provider
  tags: {
    isMetaMask: boolean;
    isOkx: boolean;
  };
};

const STORAGE_KEY_SELECTED = "wallet:selected:id";
const STORAGE_KEY_LAST_ACCOUNTS = "wallet:lastAccounts"; // { [walletId]: string[] }

function readJson<T>(key: string, fallback: T): T {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, v: any) {
  localStorage.setItem(key, JSON.stringify(v));
}

function use6963() {
  const selectedWalletId = useLocalStorage(
    STORAGE_KEY_SELECTED,
    null as string | null
  );

  // Migrate legacy per-load uuid ids (never restorable) to a clean slate.
  if (selectedWalletId.value && !/[.:]/.test(selectedWalletId.value)) {
    selectedWalletId.value = null;
  }

  const state = reactive({
    discovered: [] as Discovered[],
    activeId: null as string | null,
    accounts: [] as string[],
    chainId: "" as string,
    loading: false,
    error: "" as string,
  });

  // ——工具：根据 EIP-6963 事件 detail 生成 Discovered——
  function discoveredFromDetail(detail: any): Discovered | null {
    if (!detail?.provider || !detail?.info) return null;
    const { info, provider } = detail;
    // Stable id (rdns) — info.uuid is regenerated every page load, which broke silent restore.
    const id = stableWalletId(info);
    return {
      id,
      name: info.name,
      rdns: info.rdns,
      icon: info.icon,
      provider,
      tags: {
        isMetaMask: !!provider.isMetaMask || info.rdns === "io.metamask",
        isOkx:
          !!provider.isOkxWallet ||
          info.rdns?.includes("okx") ||
          info.name?.toLowerCase().includes("okx"),
      },
    };
  }

  // ——排序：MetaMask 第一、OKX 第二、其余按名称——
  const sortedWallets = computed(() => {
    const list = [...state.discovered];
    return list.sort((a, b) => {
      const pa = a.tags.isMetaMask ? 0 : a.tags.isOkx ? 1 : 2;
      const pb = b.tags.isMetaMask ? 0 : b.tags.isOkx ? 1 : 2;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });
  });

  // ——EIP-6963 监听——
  const onAnnounce = (e: Event) => {
    const ev = e as CustomEvent<any>;
    const d = discoveredFromDetail(ev.detail);
    if (!d) return;
    // 去重
    if (!state.discovered.find((x) => x.id === d.id)) {
      state.discovered.push(d);
    }
  };

  // ——事件绑定/解绑引用，便于 remove——
  function bind6963() {
    window.addEventListener("eip6963:announceProvider", onAnnounce as any);
    // 主动请求各钱包自报
    window.dispatchEvent(new Event("eip6963:requestProvider"));
  }
  function unbind6963() {
    window.removeEventListener("eip6963:announceProvider", onAnnounce as any);
  }

  // ——监听账户/链变化（绑定在当前 active provider 上）——
  let boundProvider: Eip1193Provider | null = null;
  const onAccountsChanged = (accs: string[]) => {
    state.accounts = accs || [];
    persistLastAccounts();
    // Session guard (useAuth) listens for this to drop a JWT bound to another account.
    window.dispatchEvent(new CustomEvent("hc:accounts-changed", { detail: { accounts: state.accounts } }));
  };
  const onChainChanged = (cid: string) => {
    state.chainId = cid;
  };
  function bindProviderEvents(p: Eip1193Provider | null) {
    if (boundProvider && boundProvider.removeListener) {
      boundProvider.removeListener("accountsChanged", onAccountsChanged);
      boundProvider.removeListener("chainChanged", onChainChanged);
    }
    boundProvider = p;
    if (p && p.on) {
      p.on("accountsChanged", onAccountsChanged);
      p.on("chainChanged", onChainChanged);
    }
  }

  function persistSelection() {
    if (state.activeId)
      selectedWalletId.value = state.activeId;
    else selectedWalletId.value = null;
  }
  function persistLastAccounts() {
    const map = readJson<Record<string, string[]>>(
      STORAGE_KEY_LAST_ACCOUNTS,
      {}
    );
    if (state.activeId) {
      map[state.activeId] = state.accounts;
      writeJson(STORAGE_KEY_LAST_ACCOUNTS, map);
    }
  }

  // ——连接/断开/恢复——
  async function connect(walletId: string, requestAccounts = true) {
    const w = state.discovered.find((x) => x.id === walletId);
    if (!w) throw new Error(i18n.global.t("errWalletNotFound"));
    state.loading = true;
    state.error = "";
    try {
      // EIP-1193：静默获取已授权账户或主动请求授权
      const method = requestAccounts ? "eth_requestAccounts" : "eth_accounts";
      const accounts: string[] = await w.provider.request({ method });
      state.activeId = w.id;
      state.accounts = accounts || [];
      state.chainId = await w.provider.request({ method: "eth_chainId" });
      bindProviderEvents(w.provider);
      persistSelection();
      persistLastAccounts();
      return {
        accounts: state.accounts,
        chainId: state.chainId,
        provider: w.provider,
      };
    } catch (err: any) {
      state.error = err?.message || String(err);
      throw err;
    } finally {
      state.loading = false;
    }
  }

  function disconnect() {
    bindProviderEvents(null);
    state.activeId = null;
    state.accounts = [];
    state.chainId = "";
    persistSelection();
  }

  // 静默恢复：优先使用上次选中的 walletId，先 eth_accounts（不弹窗）
  // Wait up to ~1.5s for the previously-selected wallet to re-announce.
  // The original 80ms buffer was too aggressive — OKX, Phantom and other
  // slower extensions miss the window, the restore fails, and the user
  // sees "Connect Wallet" on every refresh.
  async function tryRestoreSilently() {
    const lastId = selectedWalletId.value;
    if (!lastId) return false;
    if (!state.discovered.find((x) => x.id === lastId)) {
      window.dispatchEvent(new Event("eip6963:requestProvider"));
      // Poll for up to ~1.5s in 100ms increments — fast wallets resolve
      // in <100ms and we don't waste time; slow wallets actually get a
      // chance to announce before we give up.
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if (state.discovered.find((x) => x.id === lastId)) break;
      }
    }
    const exists = state.discovered.find((x) => x.id === lastId);
    if (!exists) return false;
    try {
      await connect(lastId, /* requestAccounts */ false);
      return state.accounts.length > 0;
    } catch {
      return false;
    }
  }

  // ——地址->provider 映射（当前激活的那一个）——
  function getProviderForAddress(addr: string): Eip1193Provider | null {
    if (!addr) return null;
    const lower = addr.toLowerCase();
    if (state.accounts.map((a) => a.toLowerCase()).includes(lower)) {
      const w = state.discovered.find((x) => x.id === state.activeId);
      return w?.provider || null;
    }
    return null;
  }

  const getProviderForWalletId = (walletId: string): Eip1193Provider | null => {
    if (!walletId) return null;
    const w = state.discovered.find((x) => x.id === walletId);
    // Return null when the wallet hasn't announced yet (EIP-6963 race).
    // Throwing here was the original "refresh wipes my connection" bug —
    // useWallet.checkProvider() caught it as "no provider", then called
    // disconnectWallet() which nuked persisted state.
    return w?.provider ?? null;
  }

  // ——初始化生命周期——
  onMounted(async () => {
    bind6963();

    // 再给发现列表一点填充时间后尝试静默恢复
    setTimeout(() => {
      void tryRestoreSilently();
    }, 100);
  });

  onBeforeUnmount(() => {
    unbind6963();
    bindProviderEvents(null);
  });

  return {
    // 状态
    wallets: sortedWallets,
    selectedWalletId,
    activeId: computed(() => state.activeId),
    accounts: computed(() => state.accounts),
    chainId: computed(() => state.chainId),
    loading: computed(() => state.loading),
    error: computed(() => state.error),

    // 动作
    connect,
    disconnect,
    tryRestoreSilently,
    getProviderForAddress,
    getProviderForWalletId,
  };
}

export default createGlobalState(use6963);
