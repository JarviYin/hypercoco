import type { MarginTable, PerpsAssetCtx, PerpsUniverse } from "@nktkas/hyperliquid";

export interface PerpItem {
    universe: PerpsUniverse;
    marginTable: MarginTable | undefined;
    assetCtx: PerpsAssetCtx;
    change24hPercent: string;
    assetId: number;
}

export enum PrivateKeyType {
    PRIVATE_KEY = 'privateKey',
    MNEMONIC = 'mnemonic'
}
