import { verifyProviderAccountAndArbitrum } from '@/utils/wallet-provider'
import { createGlobalState } from "@vueuse/core";
import * as hl from "@nktkas/hyperliquid";
import { createWalletClient, custom } from "viem";
import useProvider from "./useProvider";


const useClient = createGlobalState(() => {
    const { getProvider } = useProvider();

    const infoClient = new hl.InfoClient({
        transport: new hl.HttpTransport({ timeout: 20_000, fetchOptions: { keepalive: false } }),
    });



    // Single shared SubscriptionClient (one WebSocket) for the whole app. It used
    // to mint a NEW client + WS connection on every call — and the price/fills
    // hooks call it again every time they re-subscribe on a stale feed, leaking an
    // open WebSocket each time. Memoize so all subscriptions share one connection.
    let subsClientSingleton: hl.SubscriptionClient | null = null;
    const getSubsClient = (): hl.SubscriptionClient => {
        if (!subsClientSingleton) {
            subsClientSingleton = new hl.SubscriptionClient({
                transport: new hl.WebSocketTransport(),
            });
        }
        return subsClientSingleton;
    }

    // All signing goes through the active EIP-1193 / EIP-6963 browser wallet provider.
    const getExchangeClientForExternalWallet = async (account: `0x${string}`) => {
        const provider = getProvider();
        const externalWallet = createWalletClient({
            account,
            transport: custom({
                async request(args: { method: string; params?: unknown }) {
                    await verifyProviderAccountAndArbitrum(provider, account);
                    if (provider !== getProvider()) throw new Error("Wallet provider changed");
                    return provider.request(args);
                },
            }, { retryCount: 0 }),
        });
        const exchangeClient = new hl.ExchangeClient({
            transport: new hl.HttpTransport({ timeout: 20_000, fetchOptions: { keepalive: false } }),
            wallet: externalWallet,
        });
        return exchangeClient;
    }

    return { infoClient, getSubsClient, getExchangeClientForExternalWallet }
})

export default useClient;
