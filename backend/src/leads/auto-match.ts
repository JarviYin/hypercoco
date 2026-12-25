import { type ScoredWallet, loadScoredPool, rankWallets } from './leaderboard-service.js';

export type RiskProfile = 'conservative' | 'balanced' | 'aggressive';

export interface AutoMatchInput {
  capitalUsd: number;
  riskProfile: RiskProfile;
  assetFocus?: 'rwa' | 'all';
}

const CACHE_TTL_MS = 15_000;
const cache = new Map<string, { at: number; payload: AutoMatchResponse }>();

interface ProfileParams {
  maxDd: number;
  maxLev: number;
  maxOpenPerTrader: number;
  stopLossPct: number;
  orderFraction: number;
  minOrderUsd: number;
  maxOrderUsd: number;
  notionalRatio: number;
}

const PROFILE_PARAMS: Record<RiskProfile, ProfileParams> = {
  conservative: {
    maxDd: 0.16,
    maxLev: 3,
    maxOpenPerTrader: 3,
    stopLossPct: 0.03,
    orderFraction: 0.08,
    minOrderUsd: 12,
    maxOrderUsd: 500,
    notionalRatio: 0.25,
  },
  balanced: {
    maxDd: 0.25,
    maxLev: 5,
    maxOpenPerTrader: 5,
    stopLossPct: 0.05,
    orderFraction: 0.12,
    minOrderUsd: 15,
    maxOrderUsd: 1_000,
    notionalRatio: 0.5,
  },
  aggressive: {
    maxDd: 0.35,
    maxLev: 10,
    maxOpenPerTrader: 6,
    stopLossPct: 0.08,
    orderFraction: 0.15,
    minOrderUsd: 20,
    maxOrderUsd: 2_500,
    notionalRatio: 0.75,
  },
};

export interface AutoMatchEntry {
  address: string;
  displayName: string | null;
  kol: ScoredWallet['extras']['kol'];
  copyableAlphaScore: number;
  followerSimRoi30dPct: number | null;
  sharpeRatio: number | null;
  maxDrawdown30d: number | null;
  avgHoldMinutes: number | null;
  profitFactor30d: number | null;
  tradesPerDay: number | null;
  topCoins: string[];
  recommendedConfig: {
    sizingMode: 'fixed_notional';
    fixedOrderUsd: number;
    maxOpenPositions: number;
    maxLeverage: number;
    stopLossPct: number;
    notionalRatio: number;
    assetScope: 'hip3_rwa' | 'all';
  };
  matchReason: string;
}

export interface AutoMatchResponse {
  capitalUsd: number;
  riskProfile: RiskProfile;
  summary: {
    perTradeUsd: number;
    totalMaxOpenPositions: number;
    blendedSimRoi30dPct: number | null;
    estimatedMaxDdPct: number | null;
  };
  matches: AutoMatchEntry[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function profileScore(w: ScoredWallet, profile: RiskProfile, assetFocus: 'rwa' | 'all'): number {
  const e = w.extras;
  const base =
    assetFocus === 'rwa' ? e.rwaAlphaScore + (e.isRwaSpecialist ? 25 : 0) : e.copyableAlphaScore;
  const dd = e.maxDrawdown30d ?? 0.15;
  const sharpe = e.sharpeRatio ?? 1;
  const simRoi =
    assetFocus === 'rwa' && e.rwaSimRoi30dPct != null
      ? e.rwaSimRoi30dPct
      : (e.followerSimRoi30dPct ?? e.roi30dPct ?? 0);
  if (profile === 'conservative') {
    return (
      base +
      sharpe * 3 -
      dd * 40 +
      (w.meta?.effectiveLeverage != null && w.meta.effectiveLeverage <= 4 ? 5 : 0)
    );
  }
  if (profile === 'aggressive') {
    return base + Math.min(20, Math.max(0, simRoi) * 0.25);
  }
  return base + sharpe * 1.5;
}

function coinOverlap(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  return a.filter((c) => setB.has(c)).length;
}

function buildReason(w: ScoredWallet, profile: RiskProfile): string {
  const e = w.extras;
  const parts: string[] = [];
  if (e.sharpeRatio != null) parts.push(`Sharpe ${e.sharpeRatio.toFixed(2)}`);
  if (e.followerSimRoi30dPct != null) {
    parts.push(
      `30D模拟净收益 ${e.followerSimRoi30dPct >= 0 ? '+' : ''}${e.followerSimRoi30dPct.toFixed(1)}%`,
    );
  }
  if (e.avgHoldMinutes != null) parts.push(`均持仓 ${Math.round(e.avgHoldMinutes)}m`);
  if (e.maxDrawdown30d != null) parts.push(`回撤 ${(e.maxDrawdown30d * 100).toFixed(1)}%`);
  if (parts.length === 0) parts.push(`CopyScore ${e.copyableAlphaScore}`);
  const tag =
    profile === 'conservative'
      ? '低回撤稳健'
      : profile === 'aggressive'
        ? '高动量进攻'
        : '均衡复利';
  return `${tag} · ${parts.slice(0, 3).join(' · ')}`;
}

/**
 * Pure selection of Top-3 low-correlation copyable traders for a given capital
 * and risk profile. Exported for unit testing.
 */
export function selectAutoMatches(
  pool: readonly ScoredWallet[],
  input: AutoMatchInput,
): AutoMatchResponse {
  const assetFocus = input.assetFocus ?? 'rwa';
  const params = PROFILE_PARAMS[input.riskProfile];
  const perTradeUsd = Math.round(
    clamp(
      Math.max(11.5, input.capitalUsd * params.orderFraction),
      params.minOrderUsd,
      Math.min(params.maxOrderUsd, Math.max(12, input.capitalUsd * 0.45)),
    ),
  );

  const copyable = pool.filter((w) => w.extras.copyable);
  const candidates = copyable.length > 0 ? copyable : pool;

  const profileFiltered = candidates.filter((w) => {
    const dd = w.extras.maxDrawdown30d;
    return dd == null || dd <= params.maxDd;
  });
  const ranked = (profileFiltered.length >= 3 ? profileFiltered : candidates)
    .slice()
    .sort(
      (a, b) =>
        profileScore(b, input.riskProfile, assetFocus) -
        profileScore(a, input.riskProfile, assetFocus),
    );

  const picked: ScoredWallet[] = [];
  const pickedSet = new Set<string>();
  // Pass 1: greedy low-overlap selection (<= 1 shared top coin, distinct RWA sector when rwa)
  for (const candidate of ranked) {
    if (picked.length >= 3) break;
    const coinsA =
      assetFocus === 'rwa' && candidate.extras.rwaTopCoins.length
        ? candidate.extras.rwaTopCoins
        : candidate.extras.topCoins;
    const overlaps = picked.some((p) => {
      const coinsB =
        assetFocus === 'rwa' && p.extras.rwaTopCoins.length
          ? p.extras.rwaTopCoins
          : p.extras.topCoins;
      return coinOverlap(coinsB, coinsA) > 1;
    });
    if (!overlaps) {
      picked.push(candidate);
      pickedSet.add(candidate.row.address);
    }
  }
  // Pass 2: fill any remaining slots if <3 found
  for (const candidate of ranked) {
    if (picked.length >= 3) break;
    if (!pickedSet.has(candidate.row.address)) {
      picked.push(candidate);
      pickedSet.add(candidate.row.address);
    }
  }

  const assetScope: 'hip3_rwa' | 'all' = assetFocus === 'rwa' ? 'hip3_rwa' : 'all';
  const matches: AutoMatchEntry[] = picked.map((w) => ({
    address: w.row.address,
    displayName: w.extras.hlDisplayName,
    kol: w.extras.kol,
    copyableAlphaScore: w.extras.copyableAlphaScore,
    followerSimRoi30dPct:
      assetFocus === 'rwa' && w.extras.rwaSimRoi30dPct != null
        ? w.extras.rwaSimRoi30dPct
        : w.extras.followerSimRoi30dPct,
    sharpeRatio: w.extras.sharpeRatio,
    maxDrawdown30d: w.extras.maxDrawdown30d,
    avgHoldMinutes: w.extras.avgHoldMinutes,
    profitFactor30d: w.extras.profitFactor30d,
    tradesPerDay: w.extras.tradesPerDay,
    topCoins:
      assetFocus === 'rwa' && w.extras.rwaTopCoins.length
        ? w.extras.rwaTopCoins
        : w.extras.topCoins,
    recommendedConfig: {
      sizingMode: 'fixed_notional',
      fixedOrderUsd: perTradeUsd,
      maxOpenPositions: params.maxOpenPerTrader,
      maxLeverage: params.maxLev,
      stopLossPct: params.stopLossPct,
      notionalRatio: params.notionalRatio,
      assetScope,
    },
    matchReason: buildReason(w, input.riskProfile),
  }));

  const rois = matches
    .map((m) => m.followerSimRoi30dPct)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const dds = matches
    .map((m) => m.maxDrawdown30d)
    .filter((v): v is number => v != null && Number.isFinite(v));

  return {
    capitalUsd: input.capitalUsd,
    riskProfile: input.riskProfile,
    summary: {
      perTradeUsd,
      totalMaxOpenPositions: matches.length * params.maxOpenPerTrader,
      blendedSimRoi30dPct: rois.length
        ? Number((rois.reduce((s, v) => s + v, 0) / rois.length).toFixed(2))
        : null,
      estimatedMaxDdPct: dds.length
        ? Number(((dds.reduce((s, v) => s + v, 0) / dds.length) * 100 * 0.75).toFixed(2))
        : null,
    },
    matches,
  };
}

export async function buildAutoMatch(input: AutoMatchInput): Promise<AutoMatchResponse> {
  const assetFocus = input.assetFocus ?? 'rwa';
  const key = `${Math.round(input.capitalUsd)}|${input.riskProfile}|${assetFocus}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.payload;
  const mode = assetFocus === 'rwa' ? 'rwa_alpha' : 'copyable_alpha';
  const order = assetFocus === 'rwa' ? 'rwaAlpha' : 'copyableAlpha';
  const pool = rankWallets(await loadScoredPool(mode), mode, order);
  const payload = selectAutoMatches(pool, { ...input, assetFocus });
  cache.set(key, { at: Date.now(), payload });
  return payload;
}

export function clearAutoMatchCache(): void {
  cache.clear();
}
