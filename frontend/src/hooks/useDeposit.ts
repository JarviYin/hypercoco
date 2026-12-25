import { ethers } from "ethers";
import useProvider from "./useProvider";
import useTradingReadiness from './useTradingReadiness';
import { confirmWalletTransfer } from '@/utils/wallet-confirm';
import { verifyProviderAccountAndArbitrum } from '@/utils/wallet-provider';

export const depositUSDC = async (amount: bigint, provider: ethers.BrowserProvider, expectedAddress: `0x${string}`) => {
    const signer = await provider.getSigner(expectedAddress);
    if ((await signer.getAddress()).toLowerCase() !== expectedAddress.toLowerCase()) {
        throw new Error('Wallet account changed before signing');
    }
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
    const receipt = await tx2.wait();
    if (receipt?.status !== 1) throw new Error('Deposit not confirmed on Arbitrum')
}

export const useDeposit = () => {
    const { getProvider } = useProvider();
    const { assertWalletActionsReady } = useTradingReadiness()

    const deposit = async (amount: number) => {
        // Direct Arbitrum USDC -> Hyperliquid Bridge2 transfer via the active EIP-1193 provider.
        const readiness = await assertWalletActionsReady()
        const expectedAddress = readiness.address as `0x${string}`
        const rawProvider = getProvider()
        const val = ethers.parseUnits(amount.toString(), 6)
        const confirmed = await confirmWalletTransfer({ amount, source: 'Arbitrum USDC', destination: 'Hyperliquid Bridge2' })
        // The confirmation dialog can remain open while the extension switches
        // account or network. Verify the exact provider that will sign.
        await verifyProviderAccountAndArbitrum(rawProvider, expectedAddress)
        const provider = new ethers.BrowserProvider(rawProvider);
        if (val !== ethers.parseUnits(confirmed, 6) || getProvider() !== rawProvider) {
            throw new Error('Wallet or deposit amount changed')
        }
        await depositUSDC(val, provider, expectedAddress);
    }
    return { deposit }
}
