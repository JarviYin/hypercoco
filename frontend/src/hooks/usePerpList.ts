import { ref, onMounted, computed } from "vue";
import { createGlobalState } from "@vueuse/core";
import useClient from "./useClient";
import { withHlRetry } from "@/utils/hlRetry";
import type { PerpsMetaAndAssetCtxs, WsAllMids } from "@nktkas/hyperliquid";
import type { PerpItem } from "../types";

/** HIP-3 builder dex carrying US stocks / commodities (trade.xyz markets).
 *  Coins are namespaced ("xyz:TSLA") and margin lives in a separate
 *  clearinghouse — see useOrder's stock bridge. */
export const STOCK_DEX = "xyz";

/** Builder-dex coins are namespaced ("xyz:TSLA") — UI shows the bare symbol. */
export const displayCoin = (name: string): string => name.split(":").pop() ?? name;

/** Max |mid/oracle − 1| before we DISTRUST the live WS mid and keep markPx.
 *  On a thin / momentarily one-sided book (esp. low-volume curated stocks that
 *  skip the volume filter) the mid can print far from oracle — that briefly
 *  showed MINIMAX at ~$100 vs a real ~$63 mark, polluting price + change% + OI.
 *  Liquid markets sit <0.3% off oracle, so 5% lets all healthy mids through. */
const MID_MAX_DEVIATION = 0.05;

export const usePerpList = createGlobalState(() => {
  const perpsMetaAndAssetCtxs = ref<PerpsMetaAndAssetCtxs | null>(null);
  const stocksMetaAndAssetCtxs = ref<PerpsMetaAndAssetCtxs | null>(null);
  const allMids = ref<WsAllMids>({ mids: {} });
  const stockMids = ref<WsAllMids>({ mids: {} });
  // Order asset ID for builder-dex coins is 100000 + perpDexIndex*10000 + idx
  // (HL python SDK encoding). perpDexs is fetched once to resolve the index.
  const stockAssetIdBase = ref<number | null>(null);

  const { infoClient, getSubsClient } = useClient();
  const isLoading = ref(false);
  // A deep-linked HIP-3 workspace needs both market metadata and the builder
  // dex asset-id base.  Without a single initialization boundary, metadata can
  // finish first and the route briefly renders a false "market not found"
  // state while resolveStockAssetIdBase is still in flight.
  const isInitialized = ref(false);

  const buildList = (
    res: PerpsMetaAndAssetCtxs,
    mids: WsAllMids,
    assetIdOf: (index: number) => number,
    opts: { allowIsolated: boolean; skipVolumeFilter?: boolean }
  ): PerpItem[] => {
    const universeList = res[0].universe;
    const marginTables = res[0].marginTables;
    const assetCtxs = res[1];
    const list: PerpItem[] = [];
    universeList.forEach((item, index) => {
      // 过滤只有逐仓合约的币种（美股市场几乎全是逐仓，故对其放行）
      if (item.onlyIsolated && !opts.allowIsolated) {
        return;
      }

      // 过滤掉缺价格数据的币种
      if (
        !assetCtxs[index].midPx ||
        !assetCtxs[index].markPx ||
        !assetCtxs[index].prevDayPx
      ) {
        return;
      }

      // 过滤dayNtlVlm小于100000的币种（美股是策展过的清单，跳过）
      if (!opts.skipVolumeFilter && Number(assetCtxs[index].dayNtlVlm) < 100000) {
        return;
      }

      // Display price: prefer the live WS mid (fresher than the 30s-polled
      // markPx), but only when it's within MID_MAX_DEVIATION of the oracle
      // (fallback markPx) — otherwise a thin-book mid spike corrupts the price,
      // the derived change%, AND the OI notional (OI$ = openInterest × this px
      // downstream). Outlier mids fall back to the reliable markPx.
      // Non-mutating: never write back into the shared ctx (buildList is a
      // computed, and the underlying oracle/mark must stay intact) — emit a
      // shallow display copy instead.
      const ctx = assetCtxs[index];
      const livePx = mids.mids[item.name];
      const ref = Number(ctx.oraclePx) || Number(ctx.markPx);
      const displayPx =
        livePx && (!ref || Math.abs(Number(livePx) / ref - 1) <= MID_MAX_DEVIATION)
          ? livePx
          : ctx.markPx;

      const change24hPercent = (
        ((Number(displayPx) - Number(ctx.prevDayPx)) / Number(ctx.prevDayPx)) *
        100
      ).toFixed(2);

      list.push({
        universe: item,
        marginTable: marginTables.find(
          (table) => table[0] === item.marginTableId
        )?.[1],
        assetCtx: { ...ctx, midPx: displayPx, markPx: displayPx },
        change24hPercent,
        assetId: assetIdOf(index),
      });
    });
    list.sort(
      (a, b) => Number(b.assetCtx.dayNtlVlm) - Number(a.assetCtx.dayNtlVlm)
    );
    return list;
  };

  const buildRawList = (
    res: PerpsMetaAndAssetCtxs,
    mids: WsAllMids,
    assetIdOf: (index: number) => number,
  ): PerpItem[] => {
    const universeList = res[0].universe;
    const marginTables = res[0].marginTables;
    const assetCtxs = res[1];
    const list: PerpItem[] = [];
    universeList.forEach((item, index) => {
      const ctx = assetCtxs[index];
      if (!ctx) return;
      const livePx = mids.mids[item.name];
      const ref = Number(ctx.oraclePx) || Number(ctx.markPx);
      const safeLivePx =
        livePx && (!ref || Math.abs(Number(livePx) / ref - 1) <= MID_MAX_DEVIATION)
          ? livePx
          : null;
      const fallbackMark = ctx.markPx || ctx.oraclePx || ctx.midPx || "0";
      const displayPx = safeLivePx || fallbackMark;
      const prevDay = Number(ctx.prevDayPx);
      const change24hPercent =
        Number.isFinite(prevDay) && prevDay > 0
          ? (((Number(displayPx) - prevDay) / prevDay) * 100).toFixed(2)
          : "0.00";

      list.push({
        universe: item,
        marginTable: marginTables.find(
          (table) => table[0] === item.marginTableId
        )?.[1],
        assetCtx: {
          ...ctx,
          midPx: safeLivePx || ctx.midPx || fallbackMark,
          markPx: safeLivePx || ctx.markPx || fallbackMark,
        },
        change24hPercent,
        assetId: assetIdOf(index),
      });
    });
    return list;
  };

  /** Unfiltered market metadata (includes onlyIsolated, low-volume, and after-hours
   *  assets with null midPx) so close/cancel/TP-SL/margin dialogs never lock out
   *  an existing position or order. */
  const allPerpList = computed<PerpItem[]>(() => {
    if (!perpsMetaAndAssetCtxs.value) return [];
    return buildRawList(perpsMetaAndAssetCtxs.value, allMids.value, (i) => i);
  });

  const allStockList = computed<PerpItem[]>(() => {
    if (!stocksMetaAndAssetCtxs.value || stockAssetIdBase.value === null)
      return [];
    const base = stockAssetIdBase.value;
    return buildRawList(stocksMetaAndAssetCtxs.value, stockMids.value, (i) => base + i);
  });

  const findMarketMeta = (coinName: string): PerpItem | undefined => {
    if (!coinName) return undefined;
    return (
      allPerpList.value.find((item) => item.universe.name === coinName) ??
      allStockList.value.find((item) => item.universe.name === coinName)
    );
  };

  const perpList = computed<PerpItem[]>(() => {
    if (!perpsMetaAndAssetCtxs.value) return [];
    return buildList(perpsMetaAndAssetCtxs.value, allMids.value, (i) => i, {
      allowIsolated: false,
    });
  });

  const stockList = computed<PerpItem[]>(() => {
    if (!stocksMetaAndAssetCtxs.value || stockAssetIdBase.value === null)
      return [];
    const base = stockAssetIdBase.value;
    return buildList(
      stocksMetaAndAssetCtxs.value,
      stockMids.value,
      (i) => base + i,
      { allowIsolated: true, skipVolumeFilter: true }
    );
  });

  const getMetaAndAssetCtxs = async () => {
    isLoading.value = true;
    try {
      // Retry resolving the HIP-3 stock dex base whenever it is still unset
      // (e.g. transient boot failure) so stock markets recover automatically.
      const [core, stocks] = await Promise.all([
        withHlRetry(() => infoClient.metaAndAssetCtxs()),
        withHlRetry(() => infoClient.metaAndAssetCtxs({ dex: STOCK_DEX })).catch(() => null),
        stockAssetIdBase.value === null ? resolveStockAssetIdBase() : Promise.resolve(),
      ]);
      perpsMetaAndAssetCtxs.value = core;
      if (stocks) stocksMetaAndAssetCtxs.value = stocks;
    } catch (error) {
      console.error("Failed to get meta and asset ctxs:", error);
    } finally {
      isLoading.value = false;
    }
  };

  let resolvingStockBase: Promise<void> | null = null;
  const resolveStockAssetIdBase = async () => {
    if (stockAssetIdBase.value !== null) return;
    if (resolvingStockBase) return resolvingStockBase;
    resolvingStockBase = (async () => {
      try {
        const dexs = await withHlRetry(() => infoClient.perpDexs());
        const i = dexs.findIndex((d) => d?.name === STOCK_DEX);
        if (i > 0) stockAssetIdBase.value = 100000 + i * 10000;
      } catch (error) {
        console.error("Failed to resolve perp dex index:", error);
      } finally {
        resolvingStockBase = null;
      }
    })();
    return resolvingStockBase;
  };

  const lastGetAllMidsTime = ref<Date | null>(null);

  // Hold the live subscriptions so a re-subscribe unsubscribes the old ones
  // first (otherwise a stale feed kept stacking duplicate allMids subscriptions).
  let midsSub: { unsubscribe: () => Promise<unknown> } | null = null;
  let stockMidsSub: { unsubscribe: () => Promise<unknown> } | null = null;
  const subscribeAllMids = async () => {
    const subsClient = getSubsClient();
    try {
      await midsSub?.unsubscribe();
      await stockMidsSub?.unsubscribe();
    } catch {
      /* old subs already gone */
    }
    midsSub = await subsClient.allMids((res) => {
      allMids.value = res;
      lastGetAllMidsTime.value = new Date();
    });
    stockMidsSub = await subsClient.allMids({ dex: STOCK_DEX }, (res) => {
      stockMids.value = res;
    });
  };

  const checkAndReSubscribeAllMids = () => {
    if (lastGetAllMidsTime.value) {
      const now = new Date();
      const diff = now.getTime() - lastGetAllMidsTime.value.getTime();
      if (diff > 30000) {
        subscribeAllMids();
      }
    }
  };

  onMounted(async () => {
    await getMetaAndAssetCtxs();
    isInitialized.value = true;
    void subscribeAllMids();

    setInterval(getMetaAndAssetCtxs, 30000);
    setInterval(checkAndReSubscribeAllMids, 10000);
  });

  return {
    perpList,
    stockList,
    allPerpList,
    allStockList,
    findMarketMeta,
    isLoading,
    isInitialized,
  };
});
