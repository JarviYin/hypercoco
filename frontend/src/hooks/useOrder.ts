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

// a is asset b is isBuy p is price s is size r is reduceOnly t is type

/** Hyperliquid mainnet USDC (spotMeta tokens[0]). sendAsset wants "NAME:tokenId". */
const USDC_TOKEN = "USDC:0x6d1e7cde53ba9467b783cb7c530ce054";

/** Builder-dex (HIP-3) order asset IDs are encoded ≥ 100000. */
const isStockAssetId = (a: unknown): boolean => typeof a === "number" && a >= 100000;

const useOrder = () => {
  const { infoClient, getExchangeClientForExternalWallet } = useClient();
  const { api } = useApi();
  const { walletAddress } = useWallet();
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
    order: OrderParameters,
    marginNeededUsd?: number,
    coin?: string
  ) => {
    const opening = order.orders.filter((o) => !o.r);
    if (opening.length === 0) return; // closes/reduce-only need no new margin
    const user = walletAddress.value as `0x${string}`;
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
    try {
      const perp = await infoClient.clearinghouseState({ user });
      const perpFree = Math.max(
        0,
        (Number(perp.marginSummary.accountValue) || 0) -
          (Number(perp.marginSummary.totalMarginUsed) || 0)
      );
      if (!(needed > perpFree)) return;
      // Unified discriminator (see consolidateSpotForTrading): when the slot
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
        try {
          const stockFree = await getStockFree();
          if (stockFree >= 1) {
            const back = Math.min(stockFree, (needed - perpFree) * 1.02 + 1);
            ElMessage.info({ message: t("orderStockReclaimInfo"), duration: 10000, showClose: true });
            await transferCoreStock(back, false);
          }
        } catch {
          /* fall through — HL gives the real error */
        }
        return;
      }
      // Shortfall + 2% & $1 buffer (fees/price drift), capped at what spot has.
      shortfall = Math.min(spotFree, (needed - perpFree) * 1.02 + 1);
    } catch {
      return; // read failure — don't block the order on the bridge's account
    }
    // Long-lived + closable: the wallet popup takes focus for longer than the
    // 3s default, and this is the only on-page explanation of why a transfer
    // signature suddenly appeared.
    ElMessage.info({ message: t("orderBridgeInfo"), duration: 10000, showClose: true });
    try {
      const exchangeClient = await getExchangeClientForExternalWallet(user);
      await exchangeClient.usdClassTransfer({ amount: shortfall.toFixed(6), toPerp: true });
    } catch (e) {
      const msg = (e as Error).message || "";
      if ((e as { code?: number }).code === 4001 || /reject|denied|cancell?ed/i.test(msg)) {
        throw new Error(t("orderBridgeRejected"));
      }
      // Transfer failed for another reason — proceed; HL gives the real error.
    }
  };

  /**
   * Consolidate ALL free spot USDC into the perp slot when the perp slot can't
   * even open a minimum order. Called when the ORDER FORM opens — this must
   * happen BEFORE the form renders sizes, because HL's activeAssetData
   * (maxTradeSzs/availableToTrade) is computed from the PERP slot only: a
   * spot-funded user sees max size 0.0 ("no balance") and never even reaches
   * submit, so a submit-time bridge alone is unreachable (live-verified on
   * 0x62d5…fa78: spot $400, availableToTrade 0.0).
   * Returns true if a transfer happened (caller should refresh asset data).
   */
  const consolidateSpotForTrading = async (availableUsd?: number): Promise<boolean> => {
    const user = walletAddress.value as `0x${string}`;
    if (!user) return false;
    let spotFree = 0;
    try {
      const perp = await infoClient.clearinghouseState({ user });
      const perpFree = Math.max(
        0,
        (Number(perp.marginSummary.accountValue) || 0) -
          (Number(perp.marginSummary.totalMarginUsed) || 0)
      );
      if (perpFree >= 10) return false; // can open HL's $10 minimum — no need
      const spot = await infoClient.spotClearinghouseState({ user });
      const usdc = spot.balances.find((b) => b.coin === "USDC");
      spotFree = usdc
        ? Math.max(0, (Number(usdc.total) || 0) - (Number((usdc as { hold?: string }).hold) || 0))
        : 0;
      if (spotFree < 1) return false;
      // Unified-account discriminator: a transfer can only ever help when the
      // slot view holds MORE money than HL's already-counted buying power.
      // Unified accounts read perp≈0 + full balance in spot — exactly the
      // slot pattern of a standard spot-funded user — but their spot money is
      // already IN availableToTrade, so moving it changes nothing and the
      // popup is pure noise (founder-reported bug).
      if (availableUsd !== undefined && perpFree + spotFree <= availableUsd + 1) {
        return false;
      }
    } catch {
      return false; // read failure — render the form as-is
    }
    ElMessage.info({ message: t("orderBridgeInfo"), duration: 10000, showClose: true });
    try {
      const exchangeClient = await getExchangeClientForExternalWallet(user);
      // Move everything: trading is the product — idle spot USDC has no job
      // here, and one signature now beats one per order. The withdraw bridge
      // moves it back transparently whenever they cash out.
      await exchangeClient.usdClassTransfer({
        amount: (Math.floor(spotFree * 1e6) / 1e6).toFixed(6),
        toPerp: true,
      });
      getClearinghouseState();
      return true;
    } catch (e) {
      const msg = (e as Error).message || "";
      if ((e as { code?: number }).code === 4001 || /reject|denied|cancell?ed/i.test(msg)) {
        ElMessage.warning(t("orderBridgeRejected"));
      }
      return false;
    }
  };

  /** Main-wallet-signed USDC move between the core perp account and the
   *  stock (HIP-3 xyz) account — the agent key cannot sign sendAsset, so this
   *  must happen in the browser, mirroring the spot→perp bridge. */
  const transferCoreStock = async (amount: number, toStock: boolean) => {
    const user = walletAddress.value as `0x${string}`;
    const exchangeClient = await getExchangeClientForExternalWallet(user);
    await exchangeClient.sendAsset({
      destination: user,
      sourceDex: toStock ? "" : STOCK_DEX,
      destinationDex: toStock ? STOCK_DEX : "",
      token: USDC_TOKEN,
      amount: (Math.floor(amount * 1e6) / 1e6).toFixed(6),
      fromSubAccount: "",
    });
  };

  /** Free (movable) USDC in the stock dex account. `withdrawable` already
   *  excludes margin locked in positions. */
  const getStockFree = async (): Promise<number> => {
    const user = walletAddress.value as `0x${string}`;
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
      const stockFree = await getStockFree();
      if (!(needed > stockFree)) return;
      const user = walletAddress.value as `0x${string}`;
      const perp = await infoClient.clearinghouseState({ user });
      const coreFree = Math.max(0, Number(perp.withdrawable) || 0);
      if (coreFree < 1) return; // nothing to move — let HL respond
      shortfall = Math.min(coreFree, (needed - stockFree) * 1.02 + 1);
    } catch {
      return;
    }
    ElMessage.info({ message: t("orderStockBridgeInfo"), duration: 10000, showClose: true });
    try {
      await transferCoreStock(shortfall, true);
    } catch (e) {
      const msg = (e as Error).message || "";
      if ((e as { code?: number }).code === 4001 || /reject|denied|cancell?ed/i.test(msg)) {
        throw new Error(t("orderBridgeRejected"));
      }
    }
  };

  /**
   * Called when the ORDER FORM opens on a STOCK coin: HL computes
   * availableToTrade/maxTradeSzs from the xyz account only, so a user whose
   * USDC sits in core perp (or spot) sees max size 0.0 and can never submit.
   * Funding rule: with no open core positions all free collateral moves; with
   * open positions only HALF moves — the rest stays as cross-margin cushion so
   * this bridge can never be the thing that pushes a crypto position toward
   * liquidation. Submit-time bridging tops up the exact shortfall if needed.
   * Returns true if a transfer happened (caller should refresh asset data).
   */
  const consolidateForStockTrading = async (availableUsd?: number): Promise<boolean> => {
    const user = walletAddress.value as `0x${string}`;
    if (!user) return false;
    let moveAmount = 0;
    try {
      if ((await getStockFree()) >= 10) return false; // can open HL's $10 min
      // Pull idle spot USDC into core perp first so it can ride along.
      // (availableUsd keeps the unified discriminator active inside.)
      await consolidateSpotForTrading(availableUsd);
      const perp = await infoClient.clearinghouseState({ user });
      const coreFree = Math.max(0, Number(perp.withdrawable) || 0);
      const hasCorePositions = (Number(perp.marginSummary.totalMarginUsed) || 0) > 0;
      moveAmount = hasCorePositions ? coreFree / 2 : coreFree;
      if (moveAmount < 1) return false;
    } catch {
      return false; // read failure — render the form as-is
    }
    ElMessage.info({ message: t("orderStockBridgeInfo"), duration: 10000, showClose: true });
    try {
      await transferCoreStock(moveAmount, true);
      getClearinghouseState();
      return true;
    } catch (e) {
      const msg = (e as Error).message || "";
      if ((e as { code?: number }).code === 4001 || /reject|denied|cancell?ed/i.test(msg)) {
        ElMessage.warning(t("orderBridgeRejected"));
      }
      return false;
    }
  };

  const placeOrder = async (
    order: OrderParameters,
    opts?: { marginNeededUsd?: number; coin?: string; idempotencyKey?: string }
  ) => {
    if (order.orders.some((o) => isStockAssetId(o.a))) {
      await bridgeForStockOrder(order, opts?.marginNeededUsd, opts?.coin);
    } else {
      await bridgeSpotForOrder(order, opts?.marginNeededUsd, opts?.coin);
    }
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
      });
    } finally {
      // A linked batch can be partially accepted (for example, parent filled
      // while a protection child was rejected). Always refresh both views on
      // success or failure so the UI never invites a blind retry.
      void getOpenOrders();
      void getClearinghouseState();
    }
  };

  const cancelOrder = async (order: FrontendOrder) => {
    const assetId = findMarketMeta(order.coin)?.assetId;
    if (assetId === undefined) {
      ElMessage.error(t("errAssetNotFound"));
      return;
    }
    try {
      // Unified agent: cancel via the backend KMS agent (see placeOrder).
      const res = await api.post("/api/trading/cancel", {
        cancels: [{ a: assetId, o: order.oid }],
      });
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
    consolidateSpotForTrading,
    consolidateForStockTrading,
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
