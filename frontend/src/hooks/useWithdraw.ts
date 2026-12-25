import useClient from "./useClient";
import useWallet from "./useWallet";
import { STOCK_DEX } from "./usePerpList";

/** Hyperliquid mainnet USDC (spotMeta tokens[0]); sendAsset wants "NAME:tokenId". */
const USDC_TOKEN = "USDC:0x6d1e7cde53ba9467b783cb7c530ce054";

export const useWithdraw = () => {
    const { infoClient, getExchangeClientForExternalWallet } = useClient()
    const { walletAddress } = useWallet()

    /**
     * Withdraw `amount` USDC to the user's own address (Arbitrum).
     *
     * withdraw3 only draws from the PERP clearinghouse slot, but users' USDC
     * can sit in SPOT (every unified-mode account, and standard accounts that
     * deposited to spot) or — since the stock-market launch — in the xyz
     * stock clearinghouse, parked there by the order-form bridge. Founder
     * rule: never make the user pick a slot — if the perp slot can't cover
     * the amount, auto-bridge the shortfall from spot first, then from the
     * stock account. Valid here because this client signs with the user's
     * MAIN wallet (useClient), which CAN move funds between accounts (a
     * backend agent key cannot). Both transfers are HL-internal and instant,
     * so the follow-up withdraw3 sees the topped-up perp balance.
     */
    const withdraw = async (amount: number) => {
        const user = walletAddress.value as `0x${string}`
        const exchangeClient = await getExchangeClientForExternalWallet(user)
        // Fresh perp read — the 8s-polled summary is too stale for a money action.
        const perp = await infoClient.clearinghouseState({ user })
        const perpWithdrawable = Number(perp.withdrawable || 0)
        if (amount > perpWithdrawable) {
            let shortfall = amount - perpWithdrawable
            // Pull from spot first — but only what spot actually has, and never
            // let this leg's failure kill the stock-account reclaim below: when
            // the order-form bridge parked everything in xyz, spot is ~0 and an
            // unconditional oversized transfer would throw here, making the
            // reclaim unreachable (= withdraw still locked).
            try {
                const spot = await infoClient.spotClearinghouseState({ user })
                const usdc = spot.balances.find((b) => b.coin === "USDC")
                const spotFree = usdc
                    ? Math.max(0, (Number(usdc.total) || 0) - (Number(usdc.hold) || 0))
                    : 0
                const fromSpot = Math.min(spotFree, shortfall)
                if (fromSpot > 0.01) {
                    await exchangeClient.usdClassTransfer({
                        amount: fromSpot.toFixed(6),
                        toPerp: true,
                    })
                }
            } catch {
                /* spot leg is best-effort — the stock reclaim below still runs */
            }
            // If spot couldn't actually cover it, pull the rest back from the
            // stock account so stock-parked money is never withdraw-locked.
            const after = await infoClient.clearinghouseState({ user })
            shortfall = amount - Number(after.withdrawable || 0)
            if (shortfall > 0.000001) {
                const stock = await infoClient.clearinghouseState({ user, dex: STOCK_DEX })
                const stockFree = Number(stock.withdrawable || 0)
                if (stockFree > 0) {
                    await exchangeClient.sendAsset({
                        destination: user,
                        sourceDex: STOCK_DEX,
                        destinationDex: "",
                        token: USDC_TOKEN,
                        amount: Math.min(stockFree, shortfall).toFixed(6),
                        fromSubAccount: "",
                    })
                }
            }
        }
        return await exchangeClient.withdraw3({
            destination: user,
            amount: amount.toString(),
        })
    }
    return { withdraw }
}
