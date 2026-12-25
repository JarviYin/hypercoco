import { ref, watch } from "vue";
import { createGlobalState } from "@vueuse/core";
import useClient from "./useClient";
import useWallet from "./useWallet";
import { isValidEvmAddress, withHlRetry } from "@/utils/hlRetry";
import { fillIdentityKey } from "@/utils/order";
import type { Fill } from "@nktkas/hyperliquid";

export { fillIdentityKey };

export const useUserFills = createGlobalState(() => {
  const { infoClient, getSubsClient } = useClient();
  const { walletAddress } = useWallet();
  const userFills = ref<Fill[]>([]);
  const userFillsLoading = ref(false);
  const userFillsLoadFailed = ref(false);

  let hasLoadedFills = false;
  let inFlightFills: Promise<void> | null = null;

  const getUserFills = async (opts: { force?: boolean; silent?: boolean } = {}) => {
    const user = walletAddress.value;
    if (!isValidEvmAddress(user)) {
      userFills.value = [];
      userFillsLoading.value = false;
      userFillsLoadFailed.value = false;
      hasLoadedFills = false;
      return;
    }

    if (inFlightFills && !opts.force) {
      return inFlightFills;
    }

    const showLoading = !opts.silent && !hasLoadedFills;
    if (showLoading) {
      userFillsLoading.value = true;
    }
    if (!hasLoadedFills || opts.force) {
      userFillsLoadFailed.value = false;
    }

    const run = async () => {
      try {
        const res = await withHlRetry(() =>
          infoClient.userFills({
            user,
          }),
        );
        if (walletAddress.value !== user) return;
        userFills.value = res;
        hasLoadedFills = true;
        userFillsLoadFailed.value = false;
      } catch (err) {
        if (walletAddress.value !== user) return;
        console.warn("getUserFills failed:", err);
        if (!hasLoadedFills || (opts.force && userFills.value.length === 0)) {
          userFillsLoadFailed.value = true;
        }
      } finally {
        userFillsLoading.value = false;
        inFlightFills = null;
      }
    };

    inFlightFills = run();
    return inFlightFills;
  };

  let fillsSub: { unsubscribe: () => Promise<unknown> } | null = null;
  const unsubscribeUserFills = async () => {
    const sub = fillsSub;
    fillsSub = null;
    if (!sub) return;
    try {
      await sub.unsubscribe();
    } catch {
      /* old sub already gone */
    }
  };

  const subscribeUserFills = async () => {
    const user = walletAddress.value;
    if (!isValidEvmAddress(user)) {
      await unsubscribeUserFills();
      return;
    }
    const subsClient = getSubsClient();
    await unsubscribeUserFills();
    if (walletAddress.value !== user) return;
    try {
      const sub = await subsClient.userFills(
        { user },
        (res) => {
          if (walletAddress.value !== user) return;
          const seen = new Set(userFills.value.map((f) => fillIdentityKey(f)));
          const newFills: Fill[] = [];
          for (const fill of res.fills) {
            const key = fillIdentityKey(fill);
            if (!seen.has(key)) {
              seen.add(key);
              newFills.push(fill);
            }
          }
          if (newFills.length > 0) {
            userFills.value = [...newFills, ...userFills.value];
          }
        },
      );
      if (walletAddress.value !== user) {
        await sub.unsubscribe().catch(() => {});
        return;
      }
      fillsSub = sub;
    } catch (err) {
      console.warn("subscribeUserFills failed:", err);
    }
  };

  watch(
    walletAddress,
    (addr) => {
      userFills.value = [];
      hasLoadedFills = false;
      userFillsLoadFailed.value = false;
      if (isValidEvmAddress(addr)) {
        void getUserFills();
        void subscribeUserFills();
      } else {
        void unsubscribeUserFills();
      }
    },
    { immediate: true },
  );

  return {
    userFills,
    userFillsLoading,
    userFillsLoadFailed,
    getUserFills,
  };
});
