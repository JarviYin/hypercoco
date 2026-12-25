import { simulate30dFollowerBacktest } from './copyable-alpha.js';
import type { FillLike, LeadPositionMeta } from './steady-alpha.js';

/**
 * Pure HIP-3 US Stocks & RWA (`xyz:*`) classification and scoring engine.
 * Crypto perps are secondary in v3.0; this module isolates and scores
 * traders active in tokenized equities, indices, commodities, and crypto equities.
 */

export const RWA_SECTORS = [
  'ai_chips',
  'mag7_tech',
  'commodities',
  'crypto_equities',
  'indices_macro',
] as const;
export type RwaSector = (typeof RWA_SECTORS)[number];

export const LEADERBOARD_SECTORS = ['all', ...RWA_SECTORS, 'crypto'] as const;
export type LeaderboardSector = (typeof LEADERBOARD_SECTORS)[number];

const SECTOR_SYMBOLS: Record<RwaSector, ReadonlySet<string>> = {
  ai_chips: new Set([
    'NVDA',
    'TSM',
    'MU',
    'SNDK',
    'AVGO',
    'AMD',
    'INTC',
    'ASML',
    'SKHY',
    'ARM',
    'SMCI',
    'MRVL',
    'ORCL',
  ]),
  mag7_tech: new Set([
    'TSLA',
    'AAPL',
    'MSFT',
    'AMZN',
    'GOOGL',
    'META',
    'NFLX',
    'PLTR',
    'CRM',
    'IBM',
    'APP',
  ]),
  commodities: new Set([
    'GOLD',
    'SILVER',
    'CL',
    'BRENTOIL',
    'NATGAS',
    'COPPER',
    'PLATINUM',
    'URA',
    'XAU',
    'XAG',
  ]),
  crypto_equities: new Set(['MSTR', 'COIN', 'HOOD', 'CRCL', 'MARA', 'RIOT', 'BITF']),
  indices_macro: new Set([
    'XYZ100',
    'SPX',
    'QQQ',
    'IWM',
    'EWY',
    'SOXS',
    'SQQQ',
    'TLT',
    'DXY',
    'ANT',
    'SPCX',
    'COST',
  ]),
};

export function isHip3RwaCoin(coin: string): boolean {
  return coin.trim().toLowerCase().startsWith('xyz:');
}

export function stripHip3Prefix(coin: string): string {
  return coin.trim().replace(/^xyz:/i, '').toUpperCase();
}

export function classifyRwaSector(coin: string): RwaSector | null {
  if (!isHip3RwaCoin(coin)) return null;
  const sym = stripHip3Prefix(coin);
  for (const sector of RWA_SECTORS) {
    if (SECTOR_SYMBOLS[sector].has(sym)) return sector;
  }
  return 'indices_macro';
}

export interface RwaStats {
  rwaVolumeSharePct: number;
  rwaSimRoi30dPct: number | null;
  rwaTrades30d: number;
  rwaPositionCount: number;
  rwaTopCoins: string[];
  rwaSectors: RwaSector[];
}

export function computeRwaStats(args: {
  fills: readonly FillLike[];
  positions: readonly LeadPositionMeta[];
  equityUsd: number;
  now?: number;
}): RwaStats {
  const now = args.now ?? Date.now();
  const DAY_MS = 86_400_000;
  const cutoff = now - 30 * DAY_MS;

  let totalVol = 0;
  let rwaVol = 0;
  const volByCoin = new Map<string, number>();
  const sectors = new Set<RwaSector>();
  const rwaFills: FillLike[] = [];

  for (const fill of args.fills) {
    if (fill.time < cutoff) continue;
    const notional = Math.abs(Number(fill.px) * Number(fill.size));
    const safeNotional = Number.isFinite(notional) ? notional : 0;
    totalVol += safeNotional;
    if (isHip3RwaCoin(fill.coin)) {
      rwaVol += safeNotional;
      rwaFills.push(fill);
      const sym = stripHip3Prefix(fill.coin);
      volByCoin.set(sym, (volByCoin.get(sym) ?? 0) + safeNotional);
      const sector = classifyRwaSector(fill.coin);
      if (sector) sectors.add(sector);
    }
  }

  const rwaPositions = args.positions.filter((p) => isHip3RwaCoin(p.coin));
  for (const pos of rwaPositions) {
    const sym = stripHip3Prefix(pos.coin);
    volByCoin.set(sym, (volByCoin.get(sym) ?? 0) + Math.abs(pos.notionalUsd));
    const sector = classifyRwaSector(pos.coin);
    if (sector) sectors.add(sector);
  }

  const bt = simulate30dFollowerBacktest(rwaFills, args.equityUsd, now);
  const rwaVolumeSharePct =
    totalVol > 0 ? Math.min(100, Number(((rwaVol / totalVol) * 100).toFixed(2))) : 0;
  const rwaTopCoins = [...volByCoin.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([sym]) => sym);

  return {
    rwaVolumeSharePct,
    rwaSimRoi30dPct: bt.followerSimRoi30dPct,
    rwaTrades30d: bt.followerSimTrades30d,
    rwaPositionCount: rwaPositions.length,
    rwaTopCoins,
    rwaSectors: [...sectors],
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function evaluateRwaAlpha(args: {
  copyable: boolean;
  copyableAlphaScore: number;
  rwaVolumeSharePct: number;
  rwaSimRoi30dPct: number | null;
  rwaTrades30d: number;
  rwaPositionCount: number;
  hasLeadProfile?: boolean;
}): { isRwaSpecialist: boolean; rwaAlphaScore: number } {
  const isRwaSpecialist =
    args.rwaVolumeSharePct >= 15 || args.rwaPositionCount >= 1 || args.rwaTrades30d >= 3;

  if (!isRwaSpecialist) {
    return {
      isRwaSpecialist: false,
      rwaAlphaScore: Math.round(clamp(args.copyableAlphaScore * 0.4, 1, 45)),
    };
  }

  const sharePts = clamp((args.rwaVolumeSharePct / 100) * 25, 4, 25);
  const roi = args.rwaSimRoi30dPct ?? 0;
  const roiPts = roi > 0 ? clamp(Math.log10(1 + roi) * 12, 0, 22) : 0;
  const activityPts = clamp(args.rwaTrades30d * 0.8 + args.rwaPositionCount * 3, 2, 15);
  const basePts = clamp(args.copyableAlphaScore * 0.35, 0, 35);
  const profilePts = args.hasLeadProfile ? 4 : 0;

  const raw = sharePts + roiPts + activityPts + basePts + profilePts;
  const score = args.copyable
    ? Math.round(clamp(raw, 20, 99))
    : Math.round(clamp(raw * 0.35, 1, 35));
  return { isRwaSpecialist: true, rwaAlphaScore: score };
}
