/**
 * Verified public Hyperliquid KOL / famous trader wallets + institutional market makers.
 * Source: v2.0 research (#28) — addresses are publicly documented (Arkham / Lookonchain /
 * Hypurrscan) or signed on Hyperliquid L1 via displayName. Addresses are lowercase.
 * Never add an address here without a public verification source.
 */
export type KolTier = 'A' | 'B' | 'C'

export interface KolEntry {
  address: string
  name: string
  handle?: string
  xHandle?: string
  twitterUrl?: string
  archetype: string
  tier: KolTier
  riskTier?: 'low' | 'medium' | 'high'
  /** Institutional / HFT market maker — demote from retail default copy ranks. */
  isInstitutionalMm?: boolean
}

export const KOL_REGISTRY: KolEntry[] = [
  // Tier A — live, active, copy-ready
  { address: '0x8e096995c3e4a3f0bc5b3ea1cba94de2aa4d70c9', name: '憨巴小龙', archetype: 'STEADY_COMPOUNDER', tier: 'A', riskTier: 'low' },
  { address: '0x321f7193eadbacb67eff00f76b975a487e5b1c84', name: '烂番茄', archetype: 'STEADY_COMPOUNDER', tier: 'A', riskTier: 'low' },
  { address: '0x7625dc67deab1864570ad816f59a9b867f280e49', name: '天才宝宝', archetype: 'STEADY_ALPHA', tier: 'A', riskTier: 'low' },
  { address: '0x006abdd1fbe34fa75ae4e986232f37ecedbc3537', name: 'NZ2026', archetype: 'STEADY_ALPHA', tier: 'A', riskTier: 'low' },
  { address: '0xf97ad6704baec104d00b88e0c157e2b7b3a1ddd1', name: 'Loco', archetype: 'STEADY_ALPHA', tier: 'A', riskTier: 'low' },
  { address: '0x523852be2db1a76a0e088ecbff32e849544054e5', name: 'perpfumbler', archetype: 'STEADY_ALPHA', tier: 'A', riskTier: 'low' },
  { address: '0x8923cdff38a43d1fd59d323c35b900047e431bac', name: 'Draco', archetype: 'STEADY_ALPHA', tier: 'A', riskTier: 'low' },
  { address: '0x880ac484a1743862989a441d6d867238c7aa311c', name: 'SilkBtc', handle: '@SilkBtc', xHandle: '@SilkBtc', twitterUrl: 'https://x.com/SilkBtc', archetype: 'MACRO_SWING', tier: 'A', riskTier: 'medium' },
  { address: '0x418aa6bf98a2b2bc93779f810330d88cde488888', name: '58bro.eth', handle: '58bro.eth', archetype: 'CONCENTRATED_SWING', tier: 'A', riskTier: 'medium' },
  { address: '0xbcd420d13362532756c968f663f96ba95e240dd2', name: '0xTiamat', handle: '@0xTiamat', xHandle: '@0xTiamat', twitterUrl: 'https://x.com/0xTiamat', archetype: 'DIRECTIONAL_ALPHA', tier: 'A', riskTier: 'medium' },
  { address: '0x349bd094209d50280dfaca12779576c748395c15', name: 'cc416', handle: '@cc416_', xHandle: '@cc416_', twitterUrl: 'https://x.com/cc416_', archetype: 'STEADY_COMPOUNDER', tier: 'A', riskTier: 'medium' },
  { address: '0xa9d90f0eb0993390bd02a2c50cee658ebd01b48e', name: 'defienjoyer.hl', archetype: 'STEADY_ALPHA', tier: 'A', riskTier: 'medium' },
  { address: '0xccaeb98ce9ca54f76bf0029cf9f12c894e253dd6', name: 'BoobsAreFantastic', archetype: 'MACRO_SWING', tier: 'A', riskTier: 'medium' },
  { address: '0xfb941d2344b72ea9101400392b818173772d0ddf', name: 'RTB 2', archetype: 'MACRO_SWING', tier: 'A', riskTier: 'medium' },
  { address: '0x03ef8f736498047c3349bb2c18311d1bb4a79054', name: 'GordonGekkko', archetype: 'CONCENTRATED_SWING', tier: 'A', riskTier: 'medium' },
  { address: '0x2e32935bfd5b2718f99bc8fdf8b37c16811f7d97', name: '0xsanuxo', archetype: 'DIRECTIONAL_ALPHA', tier: 'A', riskTier: 'medium' },
  { address: '0xc6758a779bccee1ef0190dbe8292fdf44076795d', name: '@lecrypcapital', handle: '@lecrypcapital', xHandle: '@lecrypcapital', twitterUrl: 'https://x.com/lecrypcapital', archetype: 'HIGH_RISK_SWING', tier: 'A', riskTier: 'high' },
  { address: '0x1f250df59a777d61cb8bd043c12970f3afe4f925', name: 'AguilaTrades', handle: '@AguilaTrades', xHandle: '@AguilaTrades', twitterUrl: 'https://x.com/AguilaTrades', archetype: 'HIGH_LEV_DEGEN', tier: 'A', riskTier: 'high' },
  // Tier B — famous public KOLs, currently flat / dormant / high-risk
  { address: '0x65a093e4f2ee1063ea9d97f4bc30453b3dce23af', name: 'NVDA Whale', archetype: 'HIGH_RISK_SWING', tier: 'B', riskTier: 'high' },
  { address: '0x3e57efef507b4db7acfa2ee79ceca6b19e18d106', name: '0xSun', handle: '@0xSunNFT', xHandle: '@0xSunNFT', twitterUrl: 'https://x.com/0xSunNFT', archetype: 'DORMANT_WHALE', tier: 'B', riskTier: 'medium' },
  { address: '0x5078c2fbea2b2ad61bc840bc023e35fce56bedb6', name: 'James Wynn', handle: '@JamesWynnReal', xHandle: '@JamesWynnReal', twitterUrl: 'https://x.com/JamesWynnReal', archetype: 'HIGH_RISK_SWING', tier: 'B', riskTier: 'high' },
  { address: '0x020ca66c30bec2c4fe3861a94e4db4a498a35872', name: '麻吉大哥 Machi', handle: '@machibigbrother', xHandle: '@machibigbrother', twitterUrl: 'https://x.com/machibigbrother', archetype: 'HIGH_RISK_SWING', tier: 'B', riskTier: 'high' },
  { address: '0xfa6af5f4f7440ce389a1e650991eea45c161e13e', name: 'The White Whale', handle: '@TheWhiteWhaleHL', xHandle: '@TheWhiteWhaleHL', twitterUrl: 'https://x.com/TheWhiteWhaleHL', archetype: 'WHALE_SWING', tier: 'B', riskTier: 'high' },
  { address: '0xd5ff5491f6f3c80438e02c281726757baf4d1070', name: 'The White Whale II', handle: '@TheWhiteWhaleHL', xHandle: '@TheWhiteWhaleHL', twitterUrl: 'https://x.com/TheWhiteWhaleHL', archetype: 'WHALE_SWING', tier: 'B', riskTier: 'high' },
  { address: '0xbb876071a63bc4d9bfcf46b012b4437ea7ff4281', name: 'Andrew Kang', handle: '@Rewkang', xHandle: '@Rewkang', twitterUrl: 'https://x.com/Rewkang', archetype: 'MACRO_SWING', tier: 'B', riskTier: 'high' },
  { address: '0x916ea2a9f3ba1ddd006c52babd0216e2ac54ed32', name: 'qwatio', handle: '@qwatio', xHandle: '@qwatio', twitterUrl: 'https://x.com/qwatio', archetype: 'DIRECTIONAL_ALPHA', tier: 'B', riskTier: 'high' },
  { address: '0x2639dc3ab1bc1eb232720be305ce83b57c14405b', name: 'Ansem', handle: '@blknoiz06', xHandle: '@blknoiz06', twitterUrl: 'https://x.com/blknoiz06', archetype: 'DIRECTIONAL_ALPHA', tier: 'B', riskTier: 'high' },
  // Tier C — institutional / HFT market makers (retail copy = sub-$10 skip spam)
  { address: '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00', name: 'Wintermute', archetype: 'HFT_MM', tier: 'C', isInstitutionalMm: true },
  { address: '0x023a3d058020fb76cca98f01b3c48c8938a22355', name: 'Auros Global', archetype: 'HFT_MM', tier: 'C', isInstitutionalMm: true },
  { address: '0x7fdafde5cfb5465924316eced2d3715494c517d1', name: 'BobbyBigSize / Fasanara', archetype: 'INSTITUTIONAL', tier: 'C', isInstitutionalMm: true },
  { address: '0x5b5d51203a0f9079f8aeb098a6523a13f298c060', name: 'Abraxas Capital', archetype: 'INSTITUTIONAL', tier: 'C', isInstitutionalMm: true },
  { address: '0xb83de012dba672c76a7dbbbf3e459cb59d7d6e36', name: 'Abraxas Capital II', archetype: 'INSTITUTIONAL', tier: 'C', isInstitutionalMm: true },
]

const BY_ADDRESS = new Map(KOL_REGISTRY.map((k) => [k.address.toLowerCase(), k]))

export function lookupKol(address: string | null | undefined): KolEntry | null {
  return address ? (BY_ADDRESS.get(address.toLowerCase()) ?? null) : null
}

export function isKolAddress(address: string | null | undefined): boolean {
  return lookupKol(address) != null
}
