import { ref } from 'vue';
import { createGlobalState } from '@vueuse/core';
import useApi from './useApi';

export type RwaSector =
  | 'all'
  | 'ai_chips'
  | 'mag7_tech'
  | 'commodities'
  | 'crypto_equities'
  | 'indices_macro'
  | 'crypto';

export type LeaderboardMode =
  | 'rwa_alpha'
  | 'verified_leads'
  | 'copyable_alpha'
  | 'steady_alpha'
  | 'kol_verified'
  | 'all';

export interface LeadTraderProfile {
  address: string;
  displayName: string;
  bio: string;
  primarySector: string;
  xHandle?: string | null;
  telegramHandle?: string | null;
  focusAssets?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface LeaderboardWallet {
  address: string;
  source: string | null;
  cohort: string | null;
  htRank: number | null;
  walletAgeAt: string | null;
  perpEquity: string | null;
  openValue: string | null;
  bias: string | null;
  pnlDay: string | null;
  pnlWeek: string | null;
  pnlMonth: string | null;
  pnlAllTime: string | null;
  pnlPercentAllTime: string | null;
  volumeAllTime: string | null;
  lastSyncedAt: string;
  /** v2.0 optional metrics (null/undefined while backend is warming — client falls back). */
  sharpeRatio?: number | string | null;
  tradesPerDay?: number | string | null;
  lastActiveAt?: string | null;
  steadyAlphaScore?: number | string | null;
  positionCount?: number | null;
  kolName?: string | null;
  kolHandle?: string | null;
  archetype?: string | null;
  isInstitutionalMm?: boolean | null;
  /** v2.1 copyable alpha metrics & 5-gate filter fields. */
  copyable?: boolean | null;
  excludeReasons?: string[] | null;
  avgHoldMinutes?: number | null;
  profitFactor30d?: number | null;
  followerSimRoi30dPct?: number | null;
  followerSimWinRatePct?: number | null;
  followerSimTrades30d?: number | null;
  copyableAlphaScore?: number | string | null;
  maxDrawdown30d?: number | string | null;
  winRate30d?: number | string | null;
  /** v3.0 HIP-3 US Stocks & RWA fields + verified Lead Trader profile. */
  isRwaSpecialist?: boolean | null;
  rwaAlphaScore?: number | string | null;
  rwaVolumeSharePct?: number | string | null;
  rwaSimRoi30dPct?: number | null;
  rwaTrades30d?: number | null;
  rwaPositionCount?: number | null;
  rwaTopCoins?: string[] | null;
  rwaSectors?: string[] | null;
  leadProfile?: LeadTraderProfile | null;
  /** v3.3 Boutique Steady-Profit & anti-gambler fields. */
  boutiqueEligible?: boolean | null;
  steadyGrade?: 'S' | 'A+' | 'A' | 'B' | null;
  steadyHighlights?: string[] | null;
  /** Beta 1.0.4: outlier concentration, nullable effectiveLeverage when flat, and staleness hours. */
  singleTradeOutlier?: number | string | null;
  effectiveLeverage?: number | string | null;
  dataStaleHours?: number | string | null;
  kol?: {
    riskTier?: 'low' | 'medium' | 'high';
    style?: string;
    xHandle?: string;
    twitterUrl?: string;
  } | null;
}

export interface KolLivePosition {
  coin: string;
  side: 'long' | 'short';
  size: number;
  entryPx: number;
  markPx: number;
  liquidationPx?: number | null;
  positionValueUsd: number;
  marginUsedUsd?: number;
  marginMode?: 'cross' | 'isolated';
  unrealizedPnlUsd: number;
  roePct: number;
  leverage: number;
  fundingUsd: number;
  openedAt?: string | null;
  holdDurationMs?: number | null;
}

export interface LeadRichPosition extends KolLivePosition {
  recentEntryFills?: Array<{ px: number; size: number; time: string; direction: string }>;
}

export interface LeadOpenOrder {
  oid: number;
  coin: string;
  side: 'buy' | 'sell';
  limitPx: number;
  triggerPx: number | null;
  size: number;
  orderType: string;
  reduceOnly: boolean;
  isTrigger: boolean;
  timestamp: string;
}

export interface LeadRichPositionsResponse {
  address: string;
  updatedAt: string;
  equityUsd: number;
  marginUsedUsd: number;
  totalExposureUsd: number;
  totalUnrealizedPnlUsd: number;
  positions: LeadRichPosition[];
  openOrders: LeadOpenOrder[];
}

export interface KolLiveEntry {
  address: string;
  handle: string;
  displayName: string;
  twitterUrl?: string;
  tier: string;
  style: string;
  riskTier: 'low' | 'medium' | 'high';
  note?: string;
  equityUsd: number;
  pnl7d: number | null;
  pnl30d: number | null;
  roi30d: number | null;
  openPositionsCount: number;
  totalExposureUsd: number;
  totalUnrealizedPnlUsd: number;
  inactive?: boolean;
  positions: KolLivePosition[];
}

export interface KolPositionsResponse {
  updatedAt: string;
  totalKols: number;
  activeKols: number;
  kols: KolLiveEntry[];
}

interface LeaderboardResponse {
  total: number;
  excludedCount?: number;
  boutiqueCount?: number;
  gamblersExcludedCount?: number;
  boutique?: boolean;
  limit: number;
  offset: number;
  orderBy: string;
  mode?: string;
  cohort: string | null;
  /** Server-computed MAX(lastSyncedAt) across the whole table. The frontend
   *  must use THIS for the freshness badge — not wallets[0].lastSyncedAt,
   *  which goes stale whenever the top wallet drops out of HyperTracker's
   *  top-100 even though the worker is running fine. */
  dataLastSyncedAt: string | null;
  wallets: LeaderboardWallet[];
}

export interface CohortDef {
  id: number;
  slug: string;
  name: string;
  category: 'size' | 'pnl';
  emoji: string;
}

export const useLeaderboardState = createGlobalState(() => {
  const wallets = ref<LeaderboardWallet[]>([]);
  const total = ref(0);
  const excludedCount = ref(0);
  const boutiqueCount = ref(0);
  const gamblersExcludedCount = ref(0);
  const cohorts = ref<CohortDef[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const dataLastSyncedAt = ref<string | null>(null);
  const kols = ref<KolLiveEntry[]>([]);
  const kolUpdatedAt = ref<string | null>(null);
  const kolLoading = ref(false);
  const kolError = ref<string | null>(null);
  return {
    wallets,
    total,
    excludedCount,
    boutiqueCount,
    gamblersExcludedCount,
    cohorts,
    loading,
    error,
    dataLastSyncedAt,
    kols,
    kolUpdatedAt,
    kolLoading,
    kolError,
  };
});

export default function useLeaderboard() {
  const { api } = useApi();
  const {
    wallets,
    total,
    excludedCount,
    boutiqueCount,
    gamblersExcludedCount,
    cohorts,
    loading,
    error,
    dataLastSyncedAt,
    kols,
    kolUpdatedAt,
    kolLoading,
    kolError,
  } = useLeaderboardState();

  async function fetchLeaderboard(opts: {
    limit?: number;
    offset?: number;
    mode?: LeaderboardMode;
    sector?: RwaSector;
    orderBy?: 'pnlDay' | 'pnlWeek' | 'pnlMonth' | 'pnlAllTime' | 'steadyAlpha' | 'copyableAlpha' | 'rwaAlpha';
    cohort?: string | null;
    /** When true (default): backend applies the daily-curation quality
     *  filter so we get ~30 followable wallets. When false: the full
     *  unfiltered list for power users. */
    curated?: boolean;
    /** v3.3: true = Boutique Steady-Profit filter (anti-gambler). */
    boutique?: boolean;
  } = {}): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const params = new URLSearchParams();
      params.set('limit', String(opts.limit ?? 30));
      params.set('offset', String(opts.offset ?? 0));
      if (opts.mode) params.set('mode', opts.mode);
      if (opts.sector && opts.sector !== 'all') params.set('sector', opts.sector);
      if (opts.orderBy) params.set('orderBy', opts.orderBy);
      if (opts.cohort) params.set('cohort', opts.cohort);
      if (opts.curated !== undefined) params.set('curated', String(opts.curated));
      if (opts.boutique !== undefined) params.set('boutique', String(opts.boutique));
      let res: LeaderboardResponse;
      try {
        res = await api.get<LeaderboardResponse>(`/api/leads/leaderboard?${params}`, { auth: false });
        if (
          (opts.orderBy === 'rwaAlpha' || opts.orderBy === 'copyableAlpha' || opts.orderBy === 'steadyAlpha')
          && res.wallets.length === 0
          && !opts.boutique
          && opts.mode !== 'verified_leads'
          && (!opts.sector || opts.sector === 'all')
        ) {
          throw new Error('empty alpha feed');
        }
      } catch (primaryErr) {
        // Never silently strip `boutique=true` and return unfiltered gamblers under a Boutique view.
        if (opts.boutique) throw primaryErr;
        // rwaAlpha / copyableAlpha ranking may not be deployed/warm yet — degrade gracefully.
        if (opts.orderBy !== 'rwaAlpha' && opts.orderBy !== 'copyableAlpha' && opts.orderBy !== 'steadyAlpha') throw primaryErr;
        params.delete('mode');
        params.delete('sector');
        params.delete('boutique');
        params.set('orderBy', 'pnlMonth');
        params.set('curated', 'false');
        res = await api.get<LeaderboardResponse>(`/api/leads/leaderboard?${params}`, { auth: false });
      }
      wallets.value = res.wallets;
      total.value = res.total;
      excludedCount.value = Number(res.excludedCount ?? 0);
      boutiqueCount.value = Number(res.boutiqueCount ?? res.wallets.length);
      gamblersExcludedCount.value = Number(res.gamblersExcludedCount ?? res.excludedCount ?? 0);
      dataLastSyncedAt.value = res.dataLastSyncedAt;
    } catch (e) {
      error.value = (e as Error).message;
    } finally {
      loading.value = false;
    }
  }

  async function fetchCohorts(): Promise<void> {
    if (cohorts.value.length > 0) return;
    try {
      const res = await api.get<{ cohorts: CohortDef[] }>('/api/leads/cohorts', { auth: false });
      cohorts.value = res.cohorts;
    } catch (e) {
      error.value = (e as Error).message;
    }
  }

  async function fetchKolPositions(): Promise<void> {
    if (kols.value.length === 0) kolLoading.value = true;
    kolError.value = null;
    try {
      const res = await api.get<KolPositionsResponse>('/api/leads/kol-positions', { auth: false });
      kols.value = res.kols ?? [];
      kolUpdatedAt.value = res.updatedAt ?? null;
    } catch (e) {
      if (kols.value.length === 0) {
        kolError.value = (e as Error).message;
      }
    } finally {
      kolLoading.value = false;
    }
  }

  async function fetchLeadPositions(address: string): Promise<LeadRichPositionsResponse | null> {
    if (!address) return null;
    return api.get<LeadRichPositionsResponse>(`/api/leads/${encodeURIComponent(address)}/positions`, { auth: false });
  }

  return {
    wallets,
    total,
    excludedCount,
    boutiqueCount,
    gamblersExcludedCount,
    cohorts,
    loading,
    error,
    dataLastSyncedAt,
    kols,
    kolUpdatedAt,
    kolLoading,
    kolError,
    fetchLeaderboard,
    fetchCohorts,
    fetchKolPositions,
    fetchLeadPositions,
  };
}
