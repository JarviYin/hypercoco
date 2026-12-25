/**
 * Verified public Hyperliquid wallets: KOLs, famous traders and institutional
 * market makers. Every row is reviewed in code (never inferred by an LLM) and
 * every address is lowercase. Sources are public attributions (Arkham,
 * Lookonchain, Hypurrscan, Cryexc, ENS) or Hyperliquid L1-signed display names.
 *
 * Tier A = live, active, copy-ready.  Tier B = famous but currently flat or
 * dormant (kept searchable, auto-demoted by the ranking).  Tier C = institutional
 * market makers / funds: labelled, never promoted to the retail default board.
 */

export type KolTier = 'A' | 'B' | 'C';
export type KolRiskTier = 'low' | 'medium' | 'high';

export type KolArchetype =
  | 'STEADY_COMPOUNDER'
  | 'STEADY_ALPHA'
  | 'MACRO_SWING'
  | 'CONCENTRATED_SWING'
  | 'DIRECTIONAL_ALPHA'
  | 'HIGH_LEV_DEGEN'
  | 'HIGH_RISK_SWING'
  | 'DORMANT_WHALE'
  | 'HFT_MM'
  | 'INSTITUTIONAL';

export interface KolEntry {
  address: string;
  kolName: string;
  kolHandle: string | null;
  archetype: KolArchetype;
  verifiedSource: string;
  tier: KolTier;
  riskTier: KolRiskTier;
  style: string;
  note?: string;
  isInstitutionalMm: boolean;
}

export interface KolBadge {
  kolName: string;
  kolHandle: string | null;
  xHandle?: string;
  twitterUrl?: string;
  archetype: KolArchetype;
  verifiedSource: string;
  riskTier: KolRiskTier;
  style: string;
  isInstitutionalMm: boolean;
}

function defaultRiskTier(archetype: KolArchetype): KolRiskTier {
  if (archetype === 'HIGH_LEV_DEGEN' || archetype === 'HIGH_RISK_SWING') return 'high';
  if (
    archetype === 'CONCENTRATED_SWING' ||
    archetype === 'DIRECTIONAL_ALPHA' ||
    archetype === 'MACRO_SWING'
  ) {
    return 'medium';
  }
  return 'low';
}

function defaultStyle(archetype: KolArchetype): string {
  switch (archetype) {
    case 'STEADY_COMPOUNDER':
      return 'Steady Compounder';
    case 'STEADY_ALPHA':
      return 'Steady Swing';
    case 'MACRO_SWING':
      return 'Macro Swing';
    case 'CONCENTRATED_SWING':
      return 'Concentrated Swing';
    case 'DIRECTIONAL_ALPHA':
      return 'Directional Alpha';
    case 'HIGH_LEV_DEGEN':
      return 'High-Leverage Degen';
    case 'HIGH_RISK_SWING':
      return 'High-Risk Swing';
    case 'DORMANT_WHALE':
      return 'Whale / Dormant';
    case 'HFT_MM':
      return 'HFT Market Maker';
    case 'INSTITUTIONAL':
      return 'Institutional Fund';
  }
}

export function kol(
  tier: KolTier,
  address: string,
  kolName: string,
  kolHandle: string | null,
  archetype: KolArchetype,
  verifiedSource: string,
  isInstitutionalMm = false,
  opts?: { riskTier?: KolRiskTier; style?: string; note?: string },
): KolEntry {
  return {
    address: address.toLowerCase(),
    kolName,
    kolHandle,
    archetype,
    verifiedSource,
    tier,
    riskTier: opts?.riskTier ?? defaultRiskTier(archetype),
    style: opts?.style ?? defaultStyle(archetype),
    note: opts?.note,
    isInstitutionalMm,
  };
}

export const KOL_REGISTRY: readonly KolEntry[] = [
  // ── Tier A: live and copy-ready ────────────────────────────────────────────
  kol(
    'A',
    '0x8e096995c3e4a3f0bc5b3ea1cba94de2aa4d70c9',
    '憨巴小龙',
    null,
    'STEADY_COMPOUNDER',
    'HL L1-signed displayName',
  ),
  kol(
    'A',
    '0x880ac484a1743862989a441d6d867238c7aa311c',
    'SilkBtc',
    'SilkBtc',
    'MACRO_SWING',
    'HL L1-signed x.com/SilkBtc',
  ),
  kol(
    'A',
    '0x418aa6bf98a2b2bc93779f810330d88cde488888',
    '58bro.eth',
    null,
    'CONCENTRATED_SWING',
    'ENS + Cryexc HL Directory',
  ),
  kol(
    'A',
    '0xbcd420d13362532756c968f663f96ba95e240dd2',
    '0xTiamat',
    '0xTiamat',
    'DIRECTIONAL_ALPHA',
    'Cryexc + Hypurrscan',
  ),
  kol(
    'A',
    '0x349bd094209d50280dfaca12779576c748395c15',
    'cc416',
    'cc416_',
    'STEADY_COMPOUNDER',
    'HL L1-signed @cc416_',
    false,
    { riskTier: 'medium' },
  ),
  kol(
    'A',
    '0x523852be2db1a76a0e088ecbff32e849544054e5',
    'perpfumbler',
    null,
    'STEADY_ALPHA',
    'HL L1-signed displayName',
    false,
    { riskTier: 'low' },
  ),
  kol(
    'A',
    '0x8923cdff38a43d1fd59d323c35b900047e431bac',
    'Draco',
    null,
    'STEADY_ALPHA',
    'HL L1-signed displayName',
    false,
    { riskTier: 'low' },
  ),
  kol(
    'A',
    '0xa9d90f0eb0993390bd02a2c50cee658ebd01b48e',
    'defienjoyer.hl',
    null,
    'STEADY_ALPHA',
    'HL L1-signed .hl name',
    false,
    { riskTier: 'medium' },
  ),
  kol(
    'A',
    '0x1f250df59a777d61cb8bd043c12970f3afe4f925',
    'AguilaTrades',
    'AguilaTrades',
    'HIGH_LEV_DEGEN',
    'Lookonchain + Hypurrscan',
  ),
  kol(
    'A',
    '0x321f7193eadbacb67eff00f76b975a487e5b1c84',
    '烂番茄',
    null,
    'STEADY_COMPOUNDER',
    'HL L1-signed displayName',
    false,
    { riskTier: 'low', style: 'Steady Compounder (Stocks + BTC)' },
  ),
  kol(
    'A',
    '0x7625dc67deab1864570ad816f59a9b867f280e49',
    '天才宝宝',
    null,
    'STEADY_ALPHA',
    'HL L1-signed displayName',
    false,
    { riskTier: 'low', style: 'Steady Swing' },
  ),
  kol(
    'A',
    '0x006abdd1fbe34fa75ae4e986232f37ecedbc3537',
    'NZ2026',
    null,
    'STEADY_ALPHA',
    'HL L1-signed displayName',
    false,
    { riskTier: 'low', style: 'Multi-Asset Swing (Stocks + Crypto)' },
  ),
  kol(
    'A',
    '0xf97ad6704baec104d00b88e0c157e2b7b3a1ddd1',
    'Loco',
    null,
    'STEADY_ALPHA',
    'HL L1-signed displayName',
    false,
    { riskTier: 'low', style: 'Steady Swing (NVDA + Major)' },
  ),
  kol(
    'A',
    '0xccaeb98ce9ca54f76bf0029cf9f12c894e253dd6',
    'BoobsAreFantastic',
    null,
    'MACRO_SWING',
    'HL L1-signed displayName',
    false,
    { riskTier: 'medium', style: 'Macro Swing' },
  ),
  kol(
    'A',
    '0xfb941d2344b72ea9101400392b818173772d0ddf',
    'RTB 2',
    null,
    'MACRO_SWING',
    'HL L1-signed displayName',
    false,
    { riskTier: 'medium', style: 'Macro Swing (Nasdaq + Crypto)' },
  ),
  kol(
    'A',
    '0x03ef8f736498047c3349bb2c18311d1bb4a79054',
    'GordonGekkko',
    null,
    'CONCENTRATED_SWING',
    'HL L1-signed displayName',
    false,
    { riskTier: 'medium', style: 'Concentrated Whale Swing' },
  ),
  kol(
    'A',
    '0x2e32935bfd5b2718f99bc8fdf8b37c16811f7d97',
    '0xsanuxo',
    null,
    'DIRECTIONAL_ALPHA',
    'HL L1-signed displayName',
    false,
    { riskTier: 'medium', style: 'S&P500 Macro Short' },
  ),
  kol(
    'A',
    '0xc6758a779bccee1ef0190dbe8292fdf44076795d',
    '@lecrypcapital',
    'lecrypcapital',
    'HIGH_RISK_SWING',
    'HL L1-signed @lecrypcapital',
    false,
    { riskTier: 'high', style: 'High-Risk Swing' },
  ),
  // ── Tier B: famous, currently flat or dormant ─────────────────────────────
  kol(
    'B',
    '0x65a093e4f2ee1063ea9d97f4bc30453b3dce23af',
    'NVDA Whale (0x65a0)',
    null,
    'HIGH_RISK_SWING',
    'Lookonchain + Hypertide',
    false,
    { riskTier: 'high', style: 'Large NVDA/Perp Swing' },
  ),
  kol(
    'B',
    '0x3e57efef507b4db7acfa2ee79ceca6b19e18d106',
    '0xSun',
    '0xSunNFT',
    'DORMANT_WHALE',
    '0xsun.eth + HL Builder',
    false,
    { riskTier: 'medium', style: 'On-Chain Alpha' },
  ),
  kol(
    'B',
    '0x5078c2fbea2b2ad61bc840bc023e35fce56bedb6',
    'James Wynn',
    'JamesWynnReal',
    'HIGH_RISK_SWING',
    'Arkham + Lookonchain',
  ),
  kol(
    'B',
    '0x020ca66c30bec2c4fe3861a94e4db4a498a35872',
    '麻吉大哥 (Machi Big Brother)',
    'machibigbrother',
    'HIGH_RISK_SWING',
    'Lookonchain + Hypurrscan',
  ),
  kol(
    'B',
    '0xfa6af5f4f7440ce389a1e650991eea45c161e13e',
    'The White Whale',
    'TheWhiteWhaleHL',
    'DORMANT_WHALE',
    'Lookonchain',
    false,
    { riskTier: 'high' },
  ),
  kol(
    'B',
    '0xbb876071a63bc4d9bfcf46b012b4437ea7ff4281',
    'Andrew Kang',
    'Rewkang',
    'DORMANT_WHALE',
    'Arkham + Lookonchain',
    false,
    { riskTier: 'high' },
  ),
  kol(
    'B',
    '0x916ea2a9f3ba1ddd006c52babd0216e2ac54ed32',
    'qwatio',
    'qwatio',
    'HIGH_LEV_DEGEN',
    'Lookonchain + CoinGlass',
  ),
  kol(
    'B',
    '0x2639dc3ab1bc1eb232720be305ce83b57c14405b',
    'Ansem',
    'blknoiz06',
    'DORMANT_WHALE',
    'Cryexc',
    false,
    { riskTier: 'high' },
  ),
  // ── Tier C: institutional market makers / funds (labelled, demoted) ───────
  kol(
    'C',
    '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00',
    'Wintermute',
    null,
    'HFT_MM',
    'Public market-maker attribution',
    true,
  ),
  kol(
    'C',
    '0x023a3d058020fb76cca98f01b3c48c8938a22355',
    'Auros Global',
    null,
    'HFT_MM',
    'Public market-maker attribution',
    true,
  ),
  kol(
    'C',
    '0x7fdafde5cfb5465924316eced2d3715494c517d1',
    'BobbyBigSize / Fasanara Capital',
    null,
    'INSTITUTIONAL',
    'Public fund attribution',
    true,
  ),
  kol(
    'C',
    '0x5b5d51203a0f9079f8aeb098a6523a13f298c060',
    'Abraxas Capital',
    null,
    'INSTITUTIONAL',
    'Public fund attribution',
    true,
  ),
  kol(
    'C',
    '0xb83de012dba672c76a7dbbbf3e459cb59d7d6e36',
    'Abraxas Capital (2)',
    null,
    'INSTITUTIONAL',
    'Public fund attribution',
    true,
  ),
];

const byAddress = new Map(KOL_REGISTRY.map((entry) => [entry.address, entry]));

/** Wallets we ingest even when absent from every upstream leaderboard. */
export const VERIFIED_KOL_WALLETS: readonly string[] = KOL_REGISTRY.map((entry) => entry.address);

export function getKolEntry(address: string): KolEntry | null {
  return byAddress.get(address.toLowerCase()) ?? null;
}

export function isInstitutionalMm(address: string): boolean {
  return getKolEntry(address)?.isInstitutionalMm ?? false;
}

export function kolBadge(address: string): KolBadge | null {
  const entry = getKolEntry(address);
  if (!entry) return null;
  return {
    kolName: entry.kolName,
    kolHandle: entry.kolHandle,
    ...(entry.kolHandle
      ? { xHandle: entry.kolHandle, twitterUrl: `https://x.com/${entry.kolHandle}` }
      : {}),
    archetype: entry.archetype,
    verifiedSource: entry.verifiedSource,
    riskTier: entry.riskTier,
    style: entry.style,
    isInstitutionalMm: entry.isInstitutionalMm,
  };
}
