import { ref } from "vue";
import { ethers } from "ethers";
import useWallet from "./useWallet";
import { createGlobalState } from "@vueuse/core";

// Arbitrum One native USDC (NOT the deprecated USDC.e bridged variant).
// Hyperliquid's deposit bridge only accepts this contract.
const ARBITRUM_USDC_ADDRESS = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

// Arbitrum One RPC endpoints — try in order. The previous endpoint
// (rpc.poolz.finance) silently went down and our catch returned 0,
// which made the deposit dialog falsely report "0 USDC" even when
// users had thousands on chain.
const ARBITRUM_RPCS = [
    "https://arb1.arbitrum.io/rpc",           // Arbitrum Foundation official
    "https://arbitrum-one.publicnode.com",    // PublicNode
    "https://arbitrum.llamarpc.com",          // LlamaRPC
];

const ERC20_ABI = ["function balanceOf(address owner) view returns (uint256)"];

/**
 * Read USDC balance on Arbitrum One. Tries each RPC in order so a single
 * dead endpoint doesn't silently zero out the user's balance.
 */
const getArbitrumUSDCBalance = async (
    address: `0x${string}`
): Promise<number> => {
    let lastErr: unknown = null;
    for (const url of ARBITRUM_RPCS) {
        try {
            const provider = new ethers.JsonRpcProvider(url);
            const usdc = new ethers.Contract(ARBITRUM_USDC_ADDRESS, ERC20_ABI, provider);
            const raw = await usdc.balanceOf(address);
            return Number(ethers.formatUnits(raw, 6));
        } catch (err) {
            lastErr = err;
            console.warn(`[useArbitrumUsdc] RPC ${url} failed, trying next`, err);
        }
    }
    // All RPCs failed — bubble up so the caller can show a real error
    // rather than a silent "$0" that misleads the user.
    throw lastErr ?? new Error("All Arbitrum RPCs failed");
};

/**
 * Read native ETH balance on Arbitrum (= the gas budget). An email/Google
 * embedded wallet that just received USDC but no ETH cannot broadcast the
 * deposit transfer; surfacing this lets the UI tell the user to send a little
 * ETH instead of failing the deposit with a cryptic "insufficient funds".
 */
const getArbitrumEthBalance = async (
    address: `0x${string}`
): Promise<number> => {
    let lastErr: unknown = null;
    for (const url of ARBITRUM_RPCS) {
        try {
            const provider = new ethers.JsonRpcProvider(url);
            const raw = await provider.getBalance(address);
            return Number(ethers.formatEther(raw));
        } catch (err) {
            lastErr = err;
            console.warn(`[useArbitrumUsdc] eth RPC ${url} failed, trying next`, err);
        }
    }
    throw lastErr ?? new Error("All Arbitrum RPCs failed");
};

const useArbitrumUsdc = () => {
    const { walletAddress } = useWallet();
    const arbitrumUSDCBalance = ref(0);
    // Native ETH on Arbitrum = the gas budget for the deposit transfer.
    const arbitrumEthBalance = ref(0);

    const getArbitrumUsdcBalance = async () => {
        if (!walletAddress.value) {
            arbitrumUSDCBalance.value = 0;
            arbitrumEthBalance.value = 0;
            return;
        }
        const addr = walletAddress.value as `0x${string}`;
        try {
            arbitrumUSDCBalance.value = await getArbitrumUSDCBalance(addr);
        } catch (error) {
            console.error("[useArbitrumUsdc] all USDC RPCs failed:", error);
            arbitrumUSDCBalance.value = 0;
        }
        try {
            arbitrumEthBalance.value = await getArbitrumEthBalance(addr);
        } catch (error) {
            console.error("[useArbitrumUsdc] all ETH RPCs failed:", error);
            arbitrumEthBalance.value = 0;
        }
    };

    return { arbitrumUSDCBalance, arbitrumEthBalance, getArbitrumUsdcBalance };
};

export default createGlobalState(useArbitrumUsdc);
