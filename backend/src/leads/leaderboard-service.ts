import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { evaluateBoutiqueSteady, evaluateCopyableAlpha } from './copyable-alpha.js';
import {
  LEADERBOARD_SECTORS,
  type LeaderboardSector,
  type RwaSector,
  evaluateRwaAlpha,
} from './hip3-rwa.js';
import { KOL_REGISTRY, getKolEntry, kolBadge } from './kol-registry.js';
import { readDisplayNames, readLeadMetas } from './lead-meta.js';
import { type LeadTraderProfile, listLeadProfiles, readLeadProfiles } from './lead-profiles.js';
import {
  type LeadMeta,
  type LeaderboardWalletExtras,
  type SteadyAlphaResult,
  computeSteadyAlphaScore,
} from './steady-alpha.js';

export const LEADERBOARD_MODES = [
  'rwa_alpha',
  'verified_leads',
  'copyable_alpha',
  'steady_alpha',
  'kol_verified',
  'small_cap_fit',
  'momentum',
  'whale',
  'all',
] as const;
export type LeaderboardMode = (typeof LEADERBOARD_MODES)[number];
export { LEADERBOARD_SECTORS };
export type { LeaderboardSector };

export const LEADERBOARD_ORDERS = [
  'rwaAlpha',
  'copyableAlpha',
  'steadyAlpha',
  'followerSimRoi30d',
  'sharpe',
  'tradesPerDay',
  'roi30d',
  'pnlDay',
  'pnlWeek',
  'pnlMonth',
  'pnlAllTime',
] as const;
export type LeaderboardOrder = (typeof LEADERBOARD_ORDERS)[number] | 'equity';

export interface LeaderboardQuery {
  limit: number;
  offset: number;
  curated: boolean;
  boutique?: boolean;
  mode?: LeaderboardMode;
  sector?: LeaderboardSector;
  orderBy?: (typeof LEADERBOARD_ORDERS)[number];
  cohort?: string;
}

const POOL_SIZE = 500;
const CACHE_TTL_MS = 30_000;
const HOUR_MS = 3_600_000;
/** Notional at 100% ratio must clear the $10 HL minimum on a $1K account. */
const SMALL_CAP_CAPITAL_USD = 1_000;

const SELECT = {
  address: true,
  source: true,
  cohort: true,
  htRank: true,
  walletAgeAt: true,
  perpEquity: true,
  openValue: true,
  bias: true,
  pnlDay: true,
  pnlWeek: true,
  pnlMonth: true,
  pnlAllTime: true,
  pnlPercentAllTime: true,
  volumeDay: true,
  volumeWeek: true,
  volumeMonth: true,
  volumeAllTime: true,
  sharpe30d: true,
  winRate30d: true,
  maxDrawdown30d: true,
  lastSyncedAt: true,
} satisfies Prisma.SmartMoneySelect;

type Row = Prisma.SmartMoneyGetPayload<{ select: typeof SELECT }>;

const num = (value: unknown): number | null => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function defaultMode(curated: boolean): LeaderboardMode {
  return curated ? 'copyable_alpha' : 'all';
}

function defaultOrder(mode: LeaderboardMode): LeaderboardOrder {
  if (mode === 'rwa_alpha') return 'rwaAlpha';
  if (mode === 'copyable_alpha' || mode === 'verified_leads') return 'copyableAlpha';
  if (mode === 'momentum') return 'pnlWeek';
  if (mode === 'whale') return 'equity';
  return 'steadyAlpha';
}

function baseWhere(mode: LeaderboardMode, cohort?: string): Prisma.SmartMoneyWhereInput {
  const where: Prisma.SmartMoneyWhereInput = { isActive: true, ...(cohort ? { cohort } : {}) };
  const fresh = { gte: new Date(Date.now() - 72 * HOUR_MS) };
  switch (mode) {
    case 'kol_verified':
      return {
        isActive: true,
        address: {
          in: KOL_REGISTRY.filter((k) => !k.isInstitutionalMm).map((k) => k.address),
        },
      };
    case 'verified_leads':
      return { isActive: true };
    case 'rwa_alpha':
    case 'copyable_alpha':
      return {
        ...where,
        perpEquity: { gte: 10_000, lte: 50_000_000 },
        pnlAllTime: { gt: 0 },
        pnlMonth: { gt: 0 },
        pnlPercentAllTime: { gt: 0, lt: 5000 },
        lastSyncedAt: fresh,
      };
    case 'steady_alpha':
    case 'small_cap_fit':
      return {
        ...where,
        perpEquity: { gte: 20_000, lte: 50_000_000 },
        pnlAllTime: { gt: 0 },
        pnlMonth: { gt: 0 },
        pnlPercentAllTime: { gt: 0, lt: 5000 },
        lastSyncedAt: fresh,
      };
    case 'momentum':
      return {
        ...where,
        perpEquity: { gte: 10_000 },
        pnlDay: { gt: 0 },
        pnlWeek: { gt: 0 },
        pnlMonth: { gt: 0 },
        lastSyncedAt: fresh,
      };
    case 'whale':
      return { ...where, perpEquity: { gte: 1_000_000 }, lastSyncedAt: fresh };
    default:
      return where;
  }
}

export interface ScoredWallet {
  row: Row;
  extras: LeaderboardWalletExtras;
  meta: LeadMeta | null;
  score: SteadyAlphaResult;
}

function toExtras(
  row: Row,
  meta: LeadMeta | null,
  score: SteadyAlphaResult,
  displayName: string | null,
  leadProfile: LeadTraderProfile | null = null,
  now = Date.now(),
): LeaderboardWalletExtras {
  const sharpeRatio = meta?.sharpeRatio ?? num(row.sharpe30d);
  const winRate30d = meta?.winRate30d ?? num(row.winRate30d);
  const maxDrawdown30d = meta?.maxDrawdown30d ?? num(row.maxDrawdown30d);
  const tradesPerDay = meta?.tradesPerDay7d ?? null;
  const lastActiveAtMs = meta?.lastActiveAt ?? null;
  const positionCount = meta?.positionCount ?? null;
  // Normalize flat/zero leverage to null (unknown) so flat gamblers never look like 0x low-leverage.
  const effectiveLeverage =
    meta?.effectiveLeverage != null && meta.effectiveLeverage > 0 ? meta.effectiveLeverage : null;
  const singleTradeOutlier = meta?.singleTradeOutlier ?? null;
  const dataStaleHours =
    row.lastSyncedAt != null
      ? Math.max(0, Number(((now - row.lastSyncedAt.getTime()) / HOUR_MS).toFixed(2)))
      : null;
  const copyEval = evaluateCopyableAlpha({
    totalEquity: score.totalEquity,
    volumeMonth: num(row.volumeMonth),
    volumeWeek: num(row.volumeWeek),
    volumeDay: num(row.volumeDay),
    pnlDay: num(row.pnlDay),
    pnlWeek: num(row.pnlWeek),
    pnlMonth: num(row.pnlMonth),
    pnlAllTime: num(row.pnlAllTime),
    roi30dPct: score.roi30dPct,
    sharpeRatio,
    maxDrawdown30d,
    tradesPerDay,
    lastActiveAt: lastActiveAtMs,
    positionCount,
    effectiveLeverage,
    isInstitutionalMm: getKolEntry(row.address)?.isInstitutionalMm ?? false,
    isVerifiedLead: leadProfile?.verified === true,
    meta,
    now,
  });
  const rwaVolumeSharePct = meta?.rwaVolumeSharePct ?? 0;
  const rwaSimRoi30dPct = meta?.rwaSimRoi30dPct ?? null;
  const rwaTrades30d = meta?.rwaTrades30d ?? 0;
  const rwaPositionCount = meta?.rwaPositionCount ?? 0;
  const rwaTopCoins = meta?.rwaTopCoins ?? [];
  const rwaSectors = meta?.rwaSectors ?? [];
  const rwaEval = evaluateRwaAlpha({
    copyable: copyEval.copyable,
    copyableAlphaScore: copyEval.copyableAlphaScore,
    rwaVolumeSharePct,
    rwaSimRoi30dPct,
    rwaTrades30d,
    rwaPositionCount,
    hasLeadProfile: leadProfile != null,
  });
  const kolEntry = getKolEntry(row.address);
  const boutiqueEval = evaluateBoutiqueSteady({
    copyable: copyEval.copyable,
    copyableAlphaScore: copyEval.copyableAlphaScore,
    totalEquity: score.totalEquity,
    effectiveLeverage,
    maxDrawdown30d,
    roi30dPct: score.roi30dPct,
    pnlDay: num(row.pnlDay),
    pnlWeek: num(row.pnlWeek),
    pnlMonth: num(row.pnlMonth),
    pnlAllTime: num(row.pnlAllTime),
    sharpeRatio,
    winRate30d,
    followerSimWinRatePct: copyEval.followerSimWinRatePct,
    followerSimRoi30dPct: copyEval.followerSimRoi30dPct,
    profitFactor30d: copyEval.profitFactor30d,
    singleTradeOutlier,
    followerSimTrades30d: copyEval.followerSimTrades30d,
    tradesPerDay,
    hasMeta: meta != null,
    kolRiskTier: kolEntry?.riskTier ?? null,
    isInstitutionalMm: kolEntry?.isInstitutionalMm ?? false,
    isRwaSpecialist: rwaEval.isRwaSpecialist,
  });
  return {
    totalEquity: score.totalEquity,
    roi30dPct: score.roi30dPct,
    sharpeRatio,
    winRate30d,
    maxDrawdown30d,
    tradesPerDay,
    openFrequency: meta?.openFrequency7d ?? null,
    lastActiveAt: lastActiveAtMs != null ? new Date(lastActiveAtMs).toISOString() : null,
    positionCount,
    effectiveLeverage,
    singleTradeOutlier,
    dataStaleHours,
    topCoins: meta?.topCoins ?? [],
    steadyAlphaScore: score.score,
    copyable: copyEval.copyable,
    excludeReasons: copyEval.excludeReasons,
    avgHoldMinutes: copyEval.avgHoldMinutes,
    profitFactor30d: copyEval.profitFactor30d,
    followerSimRoi30dPct: copyEval.followerSimRoi30dPct,
    followerSimWinRatePct: copyEval.followerSimWinRatePct,
    followerSimTrades30d: copyEval.followerSimTrades30d,
    copyableAlphaScore: copyEval.copyableAlphaScore,
    isRwaSpecialist: rwaEval.isRwaSpecialist,
    rwaAlphaScore: rwaEval.rwaAlphaScore,
    rwaVolumeSharePct,
    rwaSimRoi30dPct,
    rwaTrades30d,
    rwaPositionCount,
    rwaTopCoins,
    rwaSectors,
    leadProfile,
    scoreBasis: score.basis,
    activityState: score.activityState,
    tags: score.tags,
    hlDisplayName: displayName,
    kol: kolBadge(row.address),
    boutiqueEligible: boutiqueEval.boutiqueEligible,
    steadyGrade: boutiqueEval.steadyGrade,
    steadyHighlights: boutiqueEval.steadyHighlights,
  };
}

export function scoreRow(row: Row, meta: LeadMeta | null, now = Date.now()): SteadyAlphaResult {
  return computeSteadyAlphaScore({
    pnlDay: num(row.pnlDay),
    pnlWeek: num(row.pnlWeek),
    pnlMonth: num(row.pnlMonth),
    pnlAllTime: num(row.pnlAllTime),
    volumeDay: num(row.volumeDay),
    volumeWeek: num(row.volumeWeek),
    perpEquity: num(row.perpEquity),
    meta,
    isInstitutionalMm: getKolEntry(row.address)?.isInstitutionalMm ?? false,
    now,
  });
}

function sortKey(wallet: ScoredWallet, order: LeaderboardOrder): number | null {
  const { row, extras } = wallet;
  switch (order) {
    case 'rwaAlpha':
      return extras.rwaAlphaScore + (extras.isRwaSpecialist ? 100 : 0);
    case 'copyableAlpha':
      return extras.copyableAlphaScore;
    case 'steadyAlpha':
      return extras.steadyAlphaScore;
    case 'followerSimRoi30d':
      return extras.followerSimRoi30dPct ?? extras.roi30dPct;
    case 'sharpe':
      return extras.sharpeRatio;
    case 'tradesPerDay':
      return extras.tradesPerDay;
    case 'roi30d':
      return extras.roi30dPct;
    case 'equity':
      return extras.totalEquity;
    case 'pnlDay':
      return num(row.pnlDay);
    case 'pnlWeek':
      return num(row.pnlWeek);
    case 'pnlMonth':
      return num(row.pnlMonth);
    case 'pnlAllTime':
      return num(row.pnlAllTime);
  }
}

/** Pure post-filter + sort so every mode is unit-testable without a database. */
export function rankWallets(
  wallets: readonly ScoredWallet[],
  mode: LeaderboardMode,
  order: LeaderboardOrder,
  sector: LeaderboardSector = 'all',
  boutique = false,
): ScoredWallet[] {
  const kept = wallets.filter((w) => {
    const entry = getKolEntry(w.row.address);
    if (boutique && !w.extras.boutiqueEligible) return false;
    if (sector !== 'all') {
      if (sector === 'crypto') {
        if (w.extras.rwaVolumeSharePct >= 50) return false;
      } else if (!w.extras.rwaSectors.includes(sector as RwaSector)) {
        return false;
      }
    }
    switch (mode) {
      case 'rwa_alpha':
        return w.extras.copyable;
      case 'verified_leads':
        return w.extras.leadProfile != null;
      case 'copyable_alpha':
        return w.extras.copyable;
      case 'steady_alpha':
        return !entry?.isInstitutionalMm && !w.extras.tags.includes('NO_EQUITY');
      case 'small_cap_fit': {
        if (entry?.isInstitutionalMm) return false;
        const fraction = w.meta?.minPositionFraction;
        const count = w.meta?.positionCount ?? 0;
        return (
          count >= 1 &&
          count <= 10 &&
          fraction != null &&
          fraction > 0 &&
          10 / fraction <= SMALL_CAP_CAPITAL_USD
        );
      }
      case 'momentum':
        return !entry?.isInstitutionalMm && !w.extras.tags.includes('NO_EQUITY');
      case 'whale':
        return !w.extras.tags.includes('NO_EQUITY');
      default:
        return true;
    }
  });
  return kept.sort((a, b) => {
    const ka = sortKey(a, order);
    const kb = sortKey(b, order);
    if (ka == null && kb == null) return 0;
    if (ka == null) return 1;
    if (kb == null) return -1;
    return kb - ka;
  });
}

const cache = new Map<
  string,
  {
    at: number;
    list: ScoredWallet[];
    excludedCount: number;
    boutiqueCount: number;
    gamblersExcludedCount: number;
  }
>();

export async function loadScoredPool(mode: LeaderboardMode, cohort?: string) {
  let where = baseWhere(mode, cohort);
  if (mode === 'verified_leads') {
    const profiles = await listLeadProfiles();
    where = { isActive: true, address: { in: profiles.map((p) => p.address) } };
  }
  const rows = await prisma.smartMoney.findMany({
    where,
    orderBy: { pnlMonth: 'desc' },
    take: POOL_SIZE,
    select: SELECT,
  });
  const addresses = rows.map((r) => r.address);
  const [metas, names, profiles] = await Promise.all([
    readLeadMetas(addresses),
    readDisplayNames(addresses),
    readLeadProfiles(addresses),
  ]);
  const now = Date.now();
  return rows.map((row): ScoredWallet => {
    const meta = metas.get(row.address) ?? null;
    const score = scoreRow(row, meta, now);
    const profile = profiles.get(row.address.toLowerCase()) ?? null;
    return {
      row,
      meta,
      score,
      extras: toExtras(row, meta, score, names.get(row.address) ?? null, profile, now),
    };
  });
}

/** v2.0 enrichment for a single lead (detail endpoint). */
export async function leadExtras(row: Row): Promise<LeaderboardWalletExtras> {
  const [metas, names, profiles] = await Promise.all([
    readLeadMetas([row.address]),
    readDisplayNames([row.address]),
    readLeadProfiles([row.address]),
  ]);
  const meta = metas.get(row.address.toLowerCase()) ?? null;
  const profile = profiles.get(row.address.toLowerCase()) ?? null;
  return toExtras(
    row,
    meta,
    scoreRow(row, meta),
    names.get(row.address.toLowerCase()) ?? null,
    profile,
  );
}

export function serializeWallet(wallet: ScoredWallet) {
  const { row, extras } = wallet;
  return {
    ...row,
    volumeDay: num(row.volumeDay),
    volumeWeek: num(row.volumeWeek),
    volumeMonth: num(row.volumeMonth),
    sharpe30d: num(row.sharpe30d),
    ...extras,
  };
}

export async function buildLeaderboard(query: LeaderboardQuery) {
  const mode = query.mode ?? defaultMode(query.curated);
  const sector = query.sector ?? 'all';
  const order: LeaderboardOrder = query.orderBy ?? defaultOrder(mode);
  const boutique = query.boutique === true;
  const key = `${mode}|${sector}|${order}|${query.cohort ?? ''}|${boutique}`;
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at > CACHE_TTL_MS) {
    const pool = await loadScoredPool(mode, query.cohort);
    const nonBoutiqueList = rankWallets(pool, mode, order, sector, false);
    const boutiqueList = rankWallets(pool, mode, order, sector, true);
    const list = boutique ? boutiqueList : nonBoutiqueList;
    const boutiqueCount = boutiqueList.length;
    const gamblersExcludedCount = Math.max(0, pool.length - boutiqueCount);
    hit = {
      at: Date.now(),
      list,
      excludedCount: Math.max(0, pool.length - list.length),
      boutiqueCount,
      gamblersExcludedCount,
    };
    cache.set(key, hit);
  }
  const page = hit.list.slice(query.offset, query.offset + query.limit);
  const freshest = await prisma.smartMoney.findFirst({
    where: { isActive: true },
    orderBy: { lastSyncedAt: 'desc' },
    select: { lastSyncedAt: true },
  });
  return {
    total: hit.list.length,
    excludedCount: hit.excludedCount,
    boutiqueCount: hit.boutiqueCount,
    gamblersExcludedCount: hit.gamblersExcludedCount,
    boutique,
    limit: query.limit,
    offset: query.offset,
    orderBy: order,
    mode,
    sector,
    cohort: query.cohort ?? null,
    curated: query.curated,
    dataLastSyncedAt: freshest?.lastSyncedAt?.toISOString() ?? null,
    wallets: page.map(serializeWallet),
  };
}

export function clearLeaderboardCache(): void {
  cache.clear();
}
