import { createGlobalState } from "@vueuse/core"
import { ref, computed, watch, onMounted } from "vue"
import useWallet from "./useWallet"
import useClient from "./useClient"
import { STOCK_DEX } from "./usePerpList"
import { isValidEvmAddress, withHlRetry } from "@/utils/hlRetry"
import type { AssetPosition, PerpsClearinghouseState } from "@nktkas/hyperliquid"

// Aggregate state types — we read 4 HL info endpoints to surface the
// unified ("统一账户") view instead of the perp-only one. Keeping a thin
// inline type avoids dragging extra @nktkas type re-exports into this hook.
interface SpotBalance {
    coin: string
    total: string
    hold: string
    entryNtl: string
}

// spotClearinghouseState also carries HL's own hold- and maintenance-aware
// "freely available" number per token ([tokenIndex, amount]; USDC = 0). The
// SDK type doesn't surface it, so we read it loosely.
type SpotStateExtra = { tokenToAvailableAfterMaintenance?: [number, string][] }

interface VaultEntry {
    vaultAddress: string
    equity: string
    lockedUntilTimestamp: number
}

const useAccount = () => {
    const { infoClient } = useClient()
    const { walletAddress } = useWallet()

    const clearinghouseState = ref<PerpsClearinghouseState | null>(null)
    // HIP-3 stock dex (xyz) keeps margin & positions in its OWN clearinghouse —
    // omitting it made stock positions invisible and stock-parked USDC vanish
    // from balance/withdraw views.
    const stockClearinghouseState = ref<PerpsClearinghouseState | null>(null)
    const spotBalances = ref<SpotBalance[]>([])
    // HL's own "available after maintenance" for spot USDC; null = field absent.
    const spotUsdcAvailable = ref<number | null>(null)
    const vaultEntries = ref<VaultEntry[]>([])
    // Authoritative "unified equity" from HL's own portfolio endpoint —
    // HL marks every spot token at current market in this number, which
    // is hard for us to reproduce client-side without spotMetaAndAssetCtxs.
    const portfolioDayEquity = ref<number>(0)

    let inFlightAccount: Promise<void> | null = null

    const getClearinghouseState = async (opts: { force?: boolean } = {}) => {
        const user = walletAddress.value
        if (!isValidEvmAddress(user)) return
        if (inFlightAccount && !opts.force) {
            return inFlightAccount
        }

        const run = async () => {
            try {
                const [perp, stock, spot, vaults, portfolio] = await Promise.all([
                    withHlRetry(() => infoClient.clearinghouseState({ user })),
                    withHlRetry(() => infoClient.clearinghouseState({ user, dex: STOCK_DEX })).catch(() => null),
                    withHlRetry(() => infoClient.spotClearinghouseState({ user })).catch(() => null),
                    withHlRetry(() => infoClient.userVaultEquities({ user })).catch(() => null),
                    withHlRetry(() => infoClient.portfolio({ user })).catch(() => null),
                ])
                // Guard against the wallet flipping mid-flight
                if (walletAddress.value !== user) return
                clearinghouseState.value = perp
                if (stock) stockClearinghouseState.value = stock
                if (spot) {
                    spotBalances.value = spot.balances as SpotBalance[]
                    const ttam = (spot as unknown as SpotStateExtra).tokenToAvailableAfterMaintenance
                    const usdcFree = ttam?.find(([tokenIdx]) => tokenIdx === 0)?.[1]
                    spotUsdcAvailable.value = usdcFree != null ? Number(usdcFree) || 0 : null
                }
                if (vaults) {
                    vaultEntries.value = vaults as VaultEntry[]
                }
                if (portfolio) {
                    for (const [window, payload] of portfolio) {
                        if (window !== "day") continue
                        const hist = payload.accountValueHistory
                        const last = hist?.[hist.length - 1]
                        if (last) {
                            const v = Number(last[1])
                            if (Number.isFinite(v)) portfolioDayEquity.value = v
                        }
                        break
                    }
                }
            } finally {
                inFlightAccount = null
            }
        }

        inFlightAccount = run()
        return inFlightAccount
    }

    /** Spot USDC counts as perp cross-collateral in HL's unified mode. */
    const spotUsdcBalance = computed(() => {
        const usdc = spotBalances.value.find((b) => b.coin === "USDC")
        return usdc ? Number(usdc.total) || 0 : 0
    })

    /** Spot USDC that is actually free to move/withdraw: prefer HL's own
     *  maintenance-aware number; fall back to total − hold (open spot orders). */
    const spotUsdcFree = computed(() => {
        if (spotUsdcAvailable.value != null) return spotUsdcAvailable.value
        const usdc = spotBalances.value.find((b) => b.coin === "USDC")
        if (!usdc) return 0
        return Math.max(0, (Number(usdc.total) || 0) - (Number(usdc.hold) || 0))
    })

    const spotOtherTokens = computed(() =>
        spotBalances.value.filter((b) => b.coin !== "USDC" && Number(b.total) > 0)
    )

    const vaultTotalEquity = computed(() =>
        vaultEntries.value.reduce((s, v) => s + (Number(v.equity) || 0), 0)
    )

    /** Stock (xyz) account equity / free USDC — NOT in HL's portfolio totals. */
    const stockAccountValue = computed(() =>
        Number(stockClearinghouseState.value?.marginSummary.accountValue || 0)
    )
    const stockWithdrawable = computed(() =>
        Number(stockClearinghouseState.value?.withdrawable || 0)
    )
    const stockMarginUsed = computed(() =>
        Number(stockClearinghouseState.value?.marginSummary.totalMarginUsed || 0)
    )
    /** USDC reserved in spot (open spot orders + stock-position margin). */
    const usdcHold = computed(() => {
        const usdc = spotBalances.value.find((b) => b.coin === "USDC")
        return usdc ? Number(usdc.hold) || 0 : 0
    })
    /** The stock margin that's collateralized by held spot USDC — already in
     *  portfolio_day, so it must be subtracted from the total to avoid the
     *  double-count (unified accounts) while standard accounts (funds moved
     *  into xyz, no spot hold) still add the full stock value. */
    const stockCollateralInSpot = computed(() =>
        Math.min(usdcHold.value, stockMarginUsed.value)
    )

    const summaryInfo = computed(() => {
        // Default while loading — avoid flashing "0" before first fetch.
        if (!clearinghouseState.value) {
            return {
                accountValue:
                    portfolioDayEquity.value + stockAccountValue.value - stockCollateralInSpot.value,
                withdrawable: 0,
                availableMargin: 0,
            }
        }
        const perp = clearinghouseState.value.marginSummary
        const perpAccountValue = Number(perp.accountValue || 0)
        const perpMarginUsed = Number(perp.totalMarginUsed || 0)
        // perp + free spot USDC (total − hold) − used = effective margin available
        // for new perp orders. Using spotUsdcFree avoids overstating margin when
        // spot USDC is locked as HIP-3 stock margin or open spot order holds.
        const availableMargin = Math.max(
            0,
            perpAccountValue + spotUsdcFree.value - perpMarginUsed
        )
        return {
            // accountValue = the unified equity HL itself computes (perp + spot
            // marked-to-market + vault). Falls back to perp-only if portfolio
            // hasn't loaded yet, so the value is never less than reality.
            // Stock account added, minus the held spot USDC already counted in
            // portfolio_day — without this, a unified account double-counts the
            // stock collateral (live bug: $1848 instead of ~$1195).
            accountValue:
                (portfolioDayEquity.value > 0 ? portfolioDayEquity.value : perpAccountValue) +
                stockAccountValue.value -
                stockCollateralInSpot.value,
            // Withdrawable money lives in TWO slots: the perp clearinghouse
            // (withdrawable) AND free spot USDC. Reading only the perp field
            // showed $0 to anyone whose USDC sits in spot (every unified-mode
            // account, and standard accounts that deposited to spot) and the
            // Max button + amount guard then locked withdrawals entirely.
            // … and a THIRD slot since the stock market launch: free USDC
            // parked in the xyz clearinghouse by the stock-trading bridge.
            withdrawable:
                Number(clearinghouseState.value?.withdrawable || 0) +
                spotUsdcFree.value +
                stockWithdrawable.value,
            availableMargin,
        }
    })

    const assetPositions = computed<AssetPosition[]>(() => {
        if (!clearinghouseState.value) return []
        return [
            ...clearinghouseState.value.assetPositions,
            ...(stockClearinghouseState.value?.assetPositions ?? []),
        ]
    })

    /** Open-position count + total unrealized PnL across crypto + stock dex —
     *  for the richer account card. */
    const positionCount = computed(() => assetPositions.value.length)
    const unrealizedPnl = computed(() =>
        assetPositions.value.reduce((s, p) => s + (Number(p.position.unrealizedPnl) || 0), 0)
    )

    const reset = () => {
        clearinghouseState.value = null
        stockClearinghouseState.value = null
        spotBalances.value = []
        spotUsdcAvailable.value = null
        vaultEntries.value = []
        portfolioDayEquity.value = 0
    }

    watch(
        walletAddress,
        (addr) => {
            reset()
            if (isValidEvmAddress(addr)) {
                void getClearinghouseState().catch(() => {})
            }
        },
        { immediate: true }
    )

    onMounted(() => {
        setInterval(() => {
            if (
                isValidEvmAddress(walletAddress.value) &&
                (typeof document === "undefined" || document.visibilityState !== "hidden")
            ) {
                void getClearinghouseState().catch(() => {})
            }
        }, 10_000)
    })

    /** Perp-slot-only withdrawable — what withdraw3 can take directly. The
     *  withdraw flow uses this to decide whether a spot→perp bridge is needed. */
    const perpWithdrawable = computed(() =>
        Number(clearinghouseState.value?.withdrawable || 0)
    )

    return {
        summaryInfo,
        assetPositions,
        positionCount,
        unrealizedPnl,
        getClearinghouseState,
        // Exposed for any future breakdown UI without breaking the existing
        // summaryInfo contract.
        spotUsdcBalance,
        spotUsdcFree,
        perpWithdrawable,
        stockWithdrawable,
        stockAccountValue,
        spotOtherTokens,
        vaultTotalEquity,
        vaultEntries,
    }
}

export default createGlobalState(useAccount)
