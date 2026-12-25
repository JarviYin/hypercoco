import { ref } from 'vue';
import useApi from './useApi';

export interface CopyTradeItem {
  id: string;
  coin: string;
  side: string;
  triggerType: string; // open / close / modify
  orderActionStatus: string; // ok / skipped / failed / pending
  copyOid: string | null;
  filledSizeCoin: string | null;
  errorMessage: string | null;
  triggeredAt: string;
  executedAt: string | null;
  expectedPrice?: string | null;
  fillPrice?: string | null;
  feeUsd?: string | null;
  slippageUsd?: string | null;
  realizedPnlUsd?: string | null;
  netPnlUsd?: string | null;
  reasonCode?: string | null;
  requestId?: string | null;
  submittedAt?: string | null;
}

export type AssetScope = 'hip3_rwa' | 'all';

export interface WsMirrorStatus {
  connected: boolean;
  subscribedLeads: number;
  latencyMode: 'realtime_ws' | 'polling';
  lastEventAt: string | null;
}

export interface FollowOpenPosition {
  coin: string;
  side: 'long' | 'short';
  size: number;
  entryPx: number;
  markPx: number;
  exposureUsd: number;
  unrealizedPnlUsd: number;
  roePct: number;
  fundingUsd: number;
  leverage: number;
}

export interface FollowSkipBreakdownItem {
  code: string;
  count: number;
  lastAt: string;
}

export interface FollowRiskStatus {
  health: 'healthy' | 'warning' | 'at_risk' | 'degraded';
  drawdownPct: number;
  slLimitPct: number | null;
  openPositions: number;
  maxOpenPositions: number;
  warnings: string[];
}

export interface FollowCounts {
  ok: number;
  skipped: number;
  failed: number;
}

export interface FollowV21Config {
  sizingMode?: 'fixed_notional' | 'proportional';
  fixedOrderUsd?: number | null;
  maxOpenPositions?: number | null;
  syncFreshPositions?: boolean;
  freshSyncedAt?: string | null;
  assetScope?: AssetScope;
  maxEntryDriftPct?: number;
  slCooldownMinutes?: number;
  maxDailyLossUsd?: number | null;
  autoPauseOnLeadDrift?: boolean;
  lastAutoPauseReason?: string | null;
}

export interface FollowLeadHealth {
  maxDrawdown30d: number | null;
  staleHours: number | null;
  autoPausedReason: string | null;
}

export interface FollowPortfolioSummary {
  activeFollowsCount: number;
  pausedFollowsCount: number;
  totalExposureUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  totalFeesUsd: number;
  fundingUsd: number;
  netPnlUsd: number;
  counts: FollowCounts;
}

export interface FollowGuardrailParams {
  takeProfitPct?: number | null;
  maxEntryDriftPct?: number;
  slCooldownMinutes?: number;
  maxDailyLossUsd?: number | null;
  autoPauseOnLeadDrift?: boolean;
}

export interface FollowItem {
  id: string;
  notionalRatio: string;
  maxLeverage: number;
  stopLossPct: string | null;
  takeProfitPct?: string | number | null;
  sizingMode?: 'fixed_notional' | 'proportional' | null;
  fixedOrderUsd?: number | string | null;
  maxOpenPositions?: number | null;
  syncFreshPositions?: boolean | null;
  assetScope?: AssetScope | null;
  maxEntryDriftPct?: number | null;
  slCooldownMinutes?: number | null;
  maxDailyLossUsd?: number | null;
  autoPauseOnLeadDrift?: boolean | null;
  lastAutoPauseReason?: string | null;
  v21Config?: FollowV21Config | null;
  counts?: FollowCounts | null;
  leadHealth?: FollowLeadHealth | null;
  fundingUsd?: number | string | null;
  enabled: boolean;
  createdAt: string;
  stoppedAt: string | null;
  liveAuthorizedAt: string | null;
  liveAuthorizationVersion: number | null;
  riskConfigAvailable?: boolean;
  copyRiskPauseCode?: string | null;
  scopeType: string | null;
  scopeKey: string | null;
  scopeSymbols: string[] | null;
  scopeCatalogVersion: string | null;
  smartMoney: {
    address: string;
    cohort: string | null;
    perpEquity: string | null;
    pnlAllTime: string | null;
  };
  copyTrades: CopyTradeItem[];
  state?: 'active' | 'paused' | 'close_requested' | 'stopped';
  pausedAt?: string | null;
  closeRequestId?: string | null;
  closeManagedRequestedAt?: string | null;
  closeManagedCompletedAt?: string | null;
  exposureUsd?: number | string | null;
  realizedPnlUsd?: number | string | null;
  netPnlUsd?: number | string | null;
  unrealizedPnlUsd?: number | string | null;
  totalFeesUsd?: number | string | null;
  feesUsd?: number | string | null;
  openPositionsCount?: number;
  openPositions?: FollowOpenPosition[];
  skipBreakdown?: FollowSkipBreakdownItem[];
  riskStatus?: FollowRiskStatus | null;
  lastTickAt?: string | null;
  lastSignalAt?: string | null;
  wsConnected?: boolean;
  syncMode?: 'realtime_ws' | 'polling';
  slippageBps?: string | null;
  nextCheckAt?: string | null;
  executionPollSeconds?: number | null;
  executionSuccessRate?: number | null;
  closeProgress?: {
    status: 'requested' | 'processing' | 'blocked' | 'failed' | 'completed';
    requestId: string | null;
    requestedAt: string | null;
    lastAttemptAt: string | null;
    completedAt: string | null;
    attemptCount: number;
    remainingPositions: Array<{ coin: string; side: 'long' | 'short'; size: number }>;
    blockerCode: string | null;
    errorMessage: string | null;
    worker?: {
      status: 'healthy' | 'degraded' | 'starting' | 'stale' | 'disabled' | 'blocked';
      updatedAt: string | null;
      message: string | null;
    };
  } | null;
}

export interface FollowPreflight {
  ready?: boolean;
  canAuthorize?: boolean;
  executionMode?: 'shadow' | 'live';
  reasons?: Array<string | { code: string; message?: string; action?: string }>;
  blockers?: string[];
  totalEquityUsd?: number | null;
  followerEquityUsd?: number | null;
  availableEquityUsd?: number | null;
  leadEquityUsd?: number | null;
  leadThemeExposurePct?: number | null;
  leadThemeExposure?: {
    notionalUsd: number;
    positions: Array<{ coin: string; side: string; notionalUsd: number; leverage: number }>;
    fetchedAt?: string;
  };
  readiness?: {
    funded?: boolean;
    canConfirm?: boolean;
    permissions?: { agentApproved: boolean; builderApproved: boolean };
    agentAuthIssue?: 'EXPIRED' | 'MISSING';
  } | null;
  estimatedNotionalUsd?: number | null;
  estimatedMarginUsd?: number | null;
  executionPollSeconds?: number | null;
  pollIntervalSeconds?: number | null;
  futureChangesOnly?: boolean;
  maxLeverage?: number | null;
  estimate?: {
    shouldCopy: boolean;
    notionalUsd: number;
    marginUsd: number;
    effectiveLeverage: number;
    leadExposureFraction: number;
    reason: string;
  } | null;
}

export default function useFollows() {
  const { api } = useApi();
  const follows = ref<FollowItem[]>([]);
  const portfolioSummary = ref<FollowPortfolioSummary | null>(null);
  const wsMirror = ref<WsMirrorStatus | null>(null);
  const lastTickAt = ref<string | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);

  async function fetchFollows(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const res = await api.get<{
        follows: FollowItem[];
        executionMode: 'shadow' | 'live';
        portfolioSummary?: FollowPortfolioSummary | null;
        wsMirror?: WsMirrorStatus | null;
        lastTickAt?: string | null;
      }>('/api/follows');
      follows.value = res.follows;
      portfolioSummary.value = res.portfolioSummary ?? null;
      wsMirror.value = res.wsMirror ?? null;
      lastTickAt.value = res.lastTickAt ?? null;
    } catch (e) {
      error.value = (e as Error).message;
    } finally {
      loading.value = false;
    }
  }

  function createFollow(
    leadAddress: string,
    notionalRatio: number,
    maxLeverage: number,
    stopLossPct: number,
    scope?: { type: 'theme'; key: string; symbols: string[]; catalogVersion: string },
    v21?: {
      sizingMode?: 'fixed_notional' | 'proportional';
      fixedOrderUsd?: number;
      maxOpenPositions?: number;
      syncFreshPositions?: boolean;
      assetScope?: AssetScope;
    } & FollowGuardrailParams,
  ): Promise<{ follow: FollowItem; executionMode: 'shadow' | 'live' }> {
    return api.post<{ follow: FollowItem; executionMode: 'shadow' | 'live' }>('/api/follows', {
      leadAddress,
      notionalRatio,
      maxLeverage,
      stopLossPct,
      confirmLiveExecution: true,
      ...(scope ? { scope, authorizationVersion: 2 } : { authorizationVersion: 1 }),
      ...(v21 ?? {}),
    });
  }

  function stopFollow(id: string): Promise<unknown> {
    return api.post(`/api/follows/${id}/stop`, { closeManagedPositions: false });
  }

  function preflightFollow(payload: {
    leadAddress: string;
    notionalRatio: number;
    maxLeverage: number;
    stopLossPct: number;
    sizingMode?: 'fixed_notional' | 'proportional';
    fixedOrderUsd?: number;
    maxOpenPositions?: number;
    assetScope?: AssetScope;
    scope?: { type: 'theme'; key: string; symbols: string[]; catalogVersion: string };
  } & FollowGuardrailParams): Promise<FollowPreflight> {
    const { scope, ...rest } = payload;
    return api.post<FollowPreflight>('/api/follows/preflight', {
      ...rest,
      ...(scope ? { scope, authorizationVersion: 2 } : { authorizationVersion: 1 }),
    });
  }

  function pauseFollow(id: string): Promise<unknown> {
    return api.post(`/api/follows/${id}/pause`, {});
  }
  function resumeFollow(id: string): Promise<unknown> {
    return api.post(`/api/follows/${id}/resume`, {});
  }
  function patchFollow(id: string, payload: {
    notionalRatio?: number;
    maxLeverage?: number;
    stopLossPct?: number | null;
    sizingMode?: 'fixed_notional' | 'proportional';
    fixedOrderUsd?: number | null;
    maxOpenPositions?: number | null;
    assetScope?: AssetScope;
    state?: 'active' | 'paused';
  } & FollowGuardrailParams): Promise<unknown> {
    return api.patch(`/api/follows/${id}`, payload);
  }
  function updateFollowAuthorization(id: string, payload: {
    notionalRatio: number;
    maxLeverage: number;
    stopLossPct: number;
    sizingMode?: 'fixed_notional' | 'proportional';
    fixedOrderUsd?: number | null;
    maxOpenPositions?: number | null;
    assetScope?: AssetScope;
  } & FollowGuardrailParams): Promise<unknown> {
    return api.post(`/api/follows/${id}/authorization`, {
      ...payload,
      confirmLiveExecution: true,
    });
  }
  function stopAndCloseFollow(id: string): Promise<unknown> {
    return api.post(`/api/follows/${id}/stop`, { closeManagedPositions: true });
  }
  function retryCloseFollow(id: string): Promise<unknown> {
    return api.post(`/api/follows/${id}/close-retry`, {});
  }

  return {
    follows, portfolioSummary, wsMirror, lastTickAt, loading, error, fetchFollows, createFollow, stopFollow,
    preflightFollow, pauseFollow, resumeFollow, patchFollow, updateFollowAuthorization, stopAndCloseFollow, retryCloseFollow,
  };
}
