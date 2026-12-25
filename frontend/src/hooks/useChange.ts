import useApi from "./useApi"

/**
 * Leverage + isolated-margin changes. Unified agent: these now go through the
 * backend, which signs with the user's KMS agent (same as orders / AI Pro). The
 * browser no longer holds an agent key. On failure the backend returns a
 * humanized message, surfaced as the thrown ApiError for the caller.
 */
export const useChange = () => {
  const { api } = useApi()

  const changeLeverage = async (asset: number, isCross: boolean, leverage: number) => {
    return await api.post("/api/trading/leverage", { asset, isCross, leverage })
  }

  const changeMargin = async (asset: number, margin: number, marginType: 'add' | 'remove') => {
    const ntli = marginType === 'add' ? Math.floor(margin * 1e6) : -Math.floor(margin * 1e6)
    return await api.post("/api/trading/isolated-margin", { asset, isBuy: true, ntli })
  }

  return { changeLeverage, changeMargin }
}
