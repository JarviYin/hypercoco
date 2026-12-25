import { ethers } from "ethers";
import useWallet from "./useWallet";
import useProvider from "./useProvider";

export const depositUSDC = async (amount: number, provider: ethers.BrowserProvider | ethers.Wallet) => {
    const { walletAddress, checkIsArbitrum } = useWallet()
    if (!walletAddress.value) {
        throw new Error("Wallet address not found");
    }

    if ('getSigner' in provider && await !checkIsArbitrum()) {
        throw new Error("Please switch to Arbitrum network");
    }

    const signer = 'getSigner' in provider ? await provider.getSigner(walletAddress.value as `0x${string}`) : provider as ethers.Wallet;
    const BRIDGE_ADDRESS = "0x2df1c51e09aecf9cacb7bc98cb1742757f163df7";
    const USDC_ADDRESS = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
    // HL Bridge2 deposits are a plain USDC transfer — the bridge credits the
    // sender's HL account; it never pulls via transferFrom. So NO approve/allowance
    // is needed. The old approve-first branch was a dead, gas-wasting extra tx —
    // doubly harmful for an empty embedded wallet (two gas txs instead of one).
    const ERC20_ABI = [
        "function transfer(address to, uint256 amount) external returns (bool)"
    ];
    const usdc = new ethers.Contract(USDC_ADDRESS, ERC20_ABI, signer);
    const tx2 = await usdc.transfer(BRIDGE_ADDRESS, amount);
    console.log("Deposit TX hash:", tx2.hash);
    await tx2.wait();
    console.log("Deposit complete — funds should appear in ~1 min");
}

export const useDeposit = () => {
    const { getProvider } = useProvider();

    const deposit = async (amount: number) => {
        // Direct Arbitrum USDC -> Hyperliquid Bridge2 transfer via the active EIP-1193 provider.
        const provider = new ethers.BrowserProvider(getProvider());
        const val = ethers.parseUnits(amount.toString(), 6);
        await depositUSDC(Number(val), provider);
    }
    return { deposit }
}
