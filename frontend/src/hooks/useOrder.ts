import { ref, watch } from "vue";
import useClient from "./useClient";
import useApi from "./useApi";
import useWallet from "./useWallet";
import { createGlobalState } from "@vueuse/core";
import type { FrontendOrder, OrderParameters } from "@nktkas/hyperliquid";
import { ElMessage } from "element-plus";
import { usePerpList, STOCK_DEX } from "./usePerpList";
import useAccount from "./useAccount";
import i18n from "@/i18n";
import { isValidEvmAddress, withHlRetry } from "@/utils/hlRetry";
import { extractCancelStatusError } from "@/utils/order";
import useTradingReadiness from './useTradingReadiness';
import { confirmWalletTransfer } from '@/utils/wallet-confirm';

// a is asset b is isBuy p is price s is size r is reduceOnly t is type

/** Hyperliquid mainnet USDC (spotMeta tokens[0]). sendAsset wants "NAME:tokenId". */
const USDC_TOKEN = "USDC:0x6d1e7cde53ba9467b783cb7c530ce054";

/** Builder-dex (HIP-3) order asset IDs are encoded ≥ 100000. */
const isStockAssetId = (a: unknown): boolean => typeof a === "number" && a >= 100000;

const useOrder = () => {
  const { infoClient, getExchangeClientForExternalWallet } = useClient();
  const { api } = useApi();
  const { walletAddress } = useWallet();
  const { assertSessionAccount, assertWalletActionsReady } = useTradingReadiness();
  const openOrders = ref<FrontendOrder[]>([]);
  const openOrdersLoading = ref(false);
  const openOrdersLoadFailed = ref(false);
  const openOrdersLoaded = ref(false);
  const openOrdersError = ref<string | null>(null);
  const { findMarketMeta } = usePerpList();
  const { getClearinghouseState } = useAccount();
  const t = (key: string, params?: Record<string, unknown>) => i18n.global.t(key, params ?? {});

  let inFlightOpenOrders: Promise<void> | null = null;
  let lastOrdersUser = "";
  let cachedCoreOrders: FrontendOrder[] = [];
  let cachedStockOrders: FrontendOrder[] = [];

  const getOpenOrders = async (opts: { force?: boolean; silent?: boolean } = {}) => {
    const user = walletAddress.value;
    if (!isValidEvmAddress(user)) {
      openOrders.value = [];
      openOrdersLoadFailed.value = false;
      openOrdersLoading.value = false;
      openOrdersLoaded.value = false;
      openOrdersError.value = null;
      cachedCoreOrders = [];
      cachedStockOrders = [];
      lastOrdersUser = "";
      return;
    }

    if (inFlightOpenOrders && !opts.force) {
      return inFlightOpenOrders;
    }

    const showLoading = !opts.silent && !openOrdersLoaded.value;
    if (showLoading) {
      openOrdersLoading.value = true;
    }
    if (!openOrdersLoaded.value || opts.force) {
      openOrdersLoadFailed.value = false;
    }

    const run = async () => {
      try {
        const [coreRes, stockRes] = await Promise.allSettled([
          withHlRetry(() => infoClient.frontendOpenOrders({ user })),
          withHlRetry(() => infoClient.frontendOpenOrders({ user, dex: STOCK_DEX })),
        ]);

        // Guard mid-flight wallet switch
        if (walletAddress.value !== user) return;

        const coreOk = coreRes.status === "fulfilled";
        const stockOk = stockRes.status === "fulfilled";

        if (coreOk) {
          cachedCoreOrders = coreRes.value;
        }
        if (stockOk) {
          cachedStockOrders = stockRes.value;
        }

        const sameUser = lastOrdersUser === user;
        if (!coreOk && !stockOk) {
          const reason =
            coreRes.reason instanceof Error
              ? coreRes.reason.message
              : String(coreRes.reason ?? "Failed to load open orders");
          console.warn("getOpenOrders failed on both core and stock legs:", coreRes.reason, stockRes.reason);
          openOrdersError.value = reason;
          if (!openOrdersLoaded.value || (opts.force && openOrders.value.length === 0)) {
            openOrdersLoadFailed.value = true;
            ElMessage.error(t("errGetOpenOrders"));
          }
          return;
        }

        if (!coreOk && cachedStockOrders.length === 0 && !sameUser) {
          console.warn("getOpenOrders core leg failed with no stock orders:", coreRes.reason);
          openOrdersError.value =
            coreRes.reason instanceof Error ? coreRes.reason.message : String(coreRes.reason);
          if (!openOrdersLoaded.value) {
            openOrdersLoadFailed.value = true;
          }
          return;
        }

        const nextCore = coreOk ? cachedCoreOrders : sameUser ? cachedCoreOrders : [];
        const nextStock = stockOk ? cachedStockOrders : sameUser ? cachedStockOrders : [];
        openOrders.value = [...nextCore, ...nextStock];
        lastOrdersUser = user;
        openOrdersLoaded.value = true;
        openOrdersLoadFailed.value = false;
        openOrdersError.value = null;
      } catch (error) {
        if (walletAddress.value !== user) return;
        console.warn("getOpenOrders unexpected error:", error);
        openOrdersError.value = error instanceof Error ? error.message : String(error);
        if (!openOrdersLoaded.value || (opts.force && openOrders.value.length === 0)) {
          openOrdersLoadFailed.value = true;
          ElMessage.error(t("errGetOpenOrders"));
        }
      } finally {
        openOrdersLoading.value = false;
        inFlightOpenOrders = null;
      }
    };

    inFlightOpenOrders = run();
    return inFlightOpenOrders;
  };

  const getActiveAssetData = async (coin: string) => {
    const user = walletAddress.value;
    if (!isValidEvmAddress(user)) {
      return null;
    }
    return withHlRetry(() =>
      infoClient.activeAssetData({
        user,
        coin,
      }),
    );
  };

  const reset = () => {
    openOrders.value = [];
    openOrdersLoaded.value = false;
    openOrdersLoadFailed.value = false;
    openOrdersError.value = null;
    cachedCoreOrders = [];
    cachedStockOrders = [];
    lastOrdersUser = "";
  };

  watch(
    walletAddress,
    (addr) => {
      reset();
      if (isValidEvmAddress(addr)) {
        void getOpenOrders();
      }
    },
    { immediate: true },
  );

  /**
   * Auto-bridge spot→perp before an OPENING order when the perp slot can't
   * cover the margin. Users' USDC usually sits in spot; the backend signs
   * orders with the AGENT key, which CANNOT usdClassTransfer — only the main
   * wallet (here, in the browser) can. Without this, a fully-onboarded user
   * with $400 in spot gets "insufficient margin" on every order (live-verified
   * on 0x62d5…fa78). Mirrors the withdraw bridge in useWithdraw.
   *
   * marginNeededUsd: the caller's estimate (notional / leverage). NEW OPENING
   * CALLERS MUST PASS IT — when absent the fallback is full notional, which is
   * conservative (may bridge more than strictly needed, never less) and locks
   * spot funds in perp unnecessarily. Throws only on an explicit wallet
   * rejection; any other bridge failure falls through to the order attempt so
   * HL's own error wins.
   */
  /** HL's own buying power for this coin/side — the ONE number that is
   *  correct for unified AND standard accounts, core AND builder dexs.
   *  Returns null when it can't be read (caller falls back to heuristics). */
  const availableToTradeUsd = async (coin: string, isBuy: boolean): Promise<number | null> => {
    const user = walletAddress.value;
    if (!isValidEvmAddress(user)) return null;
    try {
      const aad = await withHlRetry(() =>
        infoClient.activeAssetData({
          user,
          coin,
        }),
      );
      const v = Number(aad.availableToTrade[isBuy ? 0 : 1]);
      return Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  };

  const bridgeSpotForOrder = async (
    user: `0x${string}`,
    order: OrderParameters,
    marginNeededUsd?: number,
    coin?: string
  ) => {
    const opening = order.orders.filter((o) => !o.r);
    if (opening.length === 0) return; // closes/reduce-only need no new margin
    const needed =
      marginNeededUsd ?? opening.reduce((s, o) => s + Number(o.p) * Number(o.s), 0);
    // Authoritative gate first: availableToTrade is HL's own buying power and
    // already accounts for unified ("统一账户") mode — when it covers the
    // order, NO transfer, NO popup. Unified users always exit here; the
    // bridge toast firing for them was a founder-reported bug.
    let avail: number | null = null;
    if (coin) {
      avail = await availableToTradeUsd(coin, opening[0]?.b === true);
      if (avail !== null && avail >= needed) return;
    }
    let shortfall = 0;
    let spotFree = 0;
    let reclaim = 0;
    try {
      const perp = await infoClient.clearinghouseState({ user });
      const perpFree = Math.max(
        0,
        (Number(perp.marginSummary.accountValue) || 0) -
          (Number(perp.marginSummary.totalMarginUsed) || 0)
      );
      if (!(needed > perpFree)) return;
      // Unified-account discriminator: when the slot
      // view holds no more money than HL already counts, a transfer can't
      // help — skip the popup and let HL return the real "not enough" error.
      if (avail !== null) {
        const spot0 = await infoClient.spotClearinghouseState({ user });
        const usdc0 = spot0.balances.find((b) => b.coin === "USDC");
        const spotView = usdc0
          ? Math.max(0, (Number(usdc0.total) || 0) - (Number((usdc0 as { hold?: string }).hold) || 0))
          : 0;
        if (perpFree + spotView <= avail + 1) return;
      }
      const spot = await infoClient.spotClearinghouseState({ user });
      const usdc = spot.balances.find((b) => b.coin === "USDC");
      spotFree = usdc
        ? Math.max(0, (Number(usdc.total) || 0) - (Number((usdc as { hold?: string }).hold) || 0))
        : 0;
      if (spotFree < 1) {
        // No idle spot USDC — money may be parked in the stock (xyz) account
        // from earlier stock trading. Pull the shortfall back so funds never
        // get one-way trapped there.
        const stockFree = await getStockFree(user);
        if (stockFree >= 1) {
          reclaim = Math.min(stockFree, (needed - perpFree) * 1.02 + 1);
        }
        if (!reclaim) return;
      } else {
        shortfall = Math.min(spotFree, (needed - perpFree) * 1.02 + 1);
      }
    } catch {
      return; // read failure — don't block the order on the bridge's account
    }
    if (reclaim) return transferCoreStock(user, reclaim, false);
    // Long-lived + closable: the wallet popup takes focus for longer than the
    // 3s default, and this is the only on-page explanation of why a transfer
    // signature suddenly appeared.
    ElMessage.info({ message: t("orderBridgeInfo"), duration: 10000, showClose: true });
    const exchangeClient = await getExchangeClientForExternalWallet(user);
    const confirmed = await confirmWalletTransfer({ amount: shortfall, source: 'Hyperliquid Spot', destination: 'Hyperliquid Perps' });
    if (assertSessionAccount() !== user.toLowerCase()) throw new Error('Wallet changed');
    await exchangeClient.usdClassTransfer({ amount: confirmed, toPerp: true });
  };

  /** Main-wallet-signed USDC move between the core perp account and the
   *  stock (HIP-3 xyz) account — the agent key cannot sign sendAsset, so this
   *  must happen in the browser, mirroring the spot→perp bridge. */
  const transferCoreStock = async (user: `0x${string}`, amount: number, toStock: boolean) => {
    const exchangeClient = await getExchangeClientForExternalWallet(user);
    const confirmed = await confirmWalletTransfer({ amount, source: toStock ? 'Hyperliquid Perps' : 'Hyperliquid xyz', destination: toStock ? 'Hyperliquid xyz' : 'Hyperliquid Perps' });
    if (assertSessionAccount() !== user.toLowerCase()) throw new Error('Wallet changed');
    await exchangeClient.sendAsset({
      destination: user,
      sourceDex: toStock ? "" : STOCK_DEX,
      destinationDex: toStock ? STOCK_DEX : "",
      token: USDC_TOKEN,
      amount: confirmed,
      fromSubAccount: "",
    });
  };

  /** Free (movable) USDC in the stock dex account. `withdrawable` already
   *  excludes margin locked in positions. */
  const getStockFree = async (user: `0x${string}`): Promise<number> => {
    const st = await infoClient.clearinghouseState({ user, dex: STOCK_DEX });
    return Math.max(0, Number(st.withdrawable) || 0);
  };

  /**
   * Auto-bridge core-perp→stock before an OPENING stock order that the stock
   * account can't cover (same shape as bridgeSpotForOrder: throw only on an
   * explicit wallet rejection, otherwise let HL produce the real error).
   * Submit-time = the user has committed to this trade, so the exact shortfall
   * moves even if it thins the cross cushion — the order preview already
   * showed them the resulting liq price.
   */
  const bridgeForStockOrder = async (
    user: `0x${string}`,
    order: OrderParameters,
    marginNeededUsd?: number,
    coin?: string
  ) => {
    const opening = order.orders.filter((o) => !o.r);
    if (opening.length === 0) return;
    const needed =
      marginNeededUsd ?? opening.reduce((s, o) => s + Number(o.p) * Number(o.s), 0);
    // Authoritative gate: unified accounts fund stock orders straight from the
    // unified balance (availableToTrade covers it, stock clearinghouse stays
    // $0) — no transfer exists for them, exactly like trade.xyz.
    if (coin) {
      const avail = await availableToTradeUsd(coin, opening[0]?.b === true);
      if (avail !== null && avail >= needed) return;
    }
    let shortfall = 0;
    try {
      const stockFree = await getStockFree(user);
      if (!(needed > stockFree)) return;
      const perp = await infoClient.clearinghouseState({ user });
      const coreFree = Math.max(0, Number(perp.withdrawable) || 0);
      if (coreFree < 1) return; // nothing to move — let HL respond
      shortfall = Math.min(coreFree, (needed - stockFree) * 1.02 + 1);
    } catch {
      return;
    }
    ElMessage.info({ message: t("orderStockBridgeInfo"), duration: 10000, showClose: true });
    await transferCoreStock(user, shortfall, true);
  };


  const placeOrder = async (
    order: OrderParameters,
    opts?: { marginNeededUsd?: number; coin?: string; idempotencyKey?: string; expectedFeeBps?: number }
  ) => {
    const account = assertSessionAccount();
    const hasOpeningOrder = order.orders.some((o) => !o.r);
    // Collateral bridges are browser-wallet mutations. They are deliberately
    // deferred until the user confirms an order and are unavailable outside
    // the live mainnet readiness state. Reduce-only exits bypass this branch.
    if (hasOpeningOrder) {
      const readiness = await assertWalletActionsReady();
      if (opts?.expectedFeeBps !== undefined && readiness.effectiveBuilderFeeBps !== opts.expectedFeeBps) {
        throw new Error('Builder fee changed. Review the order again before signing.')
      }
      if (order.orders.some((o) => isStockAssetId(o.a))) {
        await bridgeForStockOrder(account as `0x${string}`, order, opts?.marginNeededUsd, opts?.coin);
      } else {
        await bridgeSpotForOrder(account as `0x${string}`, order, opts?.marginNeededUsd, opts?.coin);
      }
    }
    if (assertSessionAccount() !== account) throw new Error('Wallet changed');
    // Unified agent: the backend signs with the user's KMS agent (the same one
    // AI Pro / TG / copy-trading use) and attaches the builder fee when approved.
    // The browser no longer holds an agent key. On failure the backend returns a
    // humanized message, surfaced here as the thrown ApiError for the caller.
    try {
      return await api.post("/api/trading/order", {
        orders: order.orders,
        grouping: order.grouping ?? "na",
        // One explicit review creates one stable key. The backend persists it
        // before signing and returns the original response on an HTTP retry.
        idempotencyKey: opts?.idempotencyKey ?? crypto.randomUUID(),
      }, { headers: {
        'X-HyperCoco-Account': account,
        ...(opts?.expectedFeeBps === undefined ? {} : { 'X-HyperCoco-Fee-Tenths': String(Math.round(opts.expectedFeeBps * 10)) }),
      } });
    } finally {
      // A linked batch can be partially accepted (for example, parent filled
      // while a protection child was rejected). Always refresh both views on
      // success or failure so the UI never invites a blind retry.
      void getOpenOrders();
      void getClearinghouseState();
    }
  };

  const cancelOrder = async (order: FrontendOrder) => {
    const account = assertSessionAccount();
    const assetId = findMarketMeta(order.coin)?.assetId;
    if (assetId === undefined) {
      ElMessage.error(t("errAssetNotFound"));
      return;
    }
    try {
      // Unified agent: cancel via the backend KMS agent (see placeOrder).
      const res = await api.post("/api/trading/cancel", {
        cancels: [{ a: assetId, o: order.oid }],
      }, { headers: { 'X-HyperCoco-Account': account } });
      const statusErr = extractCancelStatusError(res);
      if (statusErr) {
        throw new Error(statusErr);
      }
      ElMessage.success(t("msgOrderCanceled"));
      return res;
    } catch (error) {
      ElMessage.error((error as Error).message || t("errCancelOrderFailed"));
      throw error;
    } finally {
      void getOpenOrders();
      void getClearinghouseState();
    }
  };

  return {
    placeOrder,
    getActiveAssetData,
    openOrders,
    openOrdersLoading,
    openOrdersLoadFailed,
    openOrdersLoaded,
    openOrdersError,
    cancelOrder,
    getOpenOrders,
  };
};

export default createGlobalState(useOrder);
