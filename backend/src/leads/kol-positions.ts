import {
  type PositionView,
  getAccountSummary,
  getPositions,
  getRecentFills,
} from '../hyperliquid/account.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import { KOL_REGISTRY, type KolRiskTier } from './kol-registry.js';
import { readLeadMetas } from './lead-meta.js';
import { deriveOpenedAtByCoin } from './trader-positions.js';

export interface KolLivePositionItem {
  coin: string;
  side: 'long' | 'short';
  size: number;
  entryPx: number;
  markPx: number;
  liquidationPx: number | null;
  positionValueUsd: number;
  marginUsedUsd: number;
  unrealizedPnlUsd: number;
  roePct: number;
  leverage: number;
  marginMode: 'cross' | 'isolated';
  fundingUsd: number;
  openedAt: string | null;
  holdDurationMs: number | null;
}

export interface KolLiveEntry {
  address: string;
  handle: string;
  displayName: string;
  xHandle?: string;
  twitterUrl?: string;
  tier: string;
  style: string;
  riskTier: KolRiskTier;
  note?: string;
  equityUsd: number;
  pnl7d: number | null;
  pnl30d: number | null;
  roi30d: number | null;
  openPositionsCount: number;
  totalExposureUsd: number;
  totalUnrealizedPnlUsd: number;
  inactive: boolean;
  positions: KolLivePositionItem[];
}

export interface KolPositionsResponse {
  updatedAt: string;
  totalKols: number;
  activeKols: number;
  kols: KolLiveEntry[];
}

const REDIS_CACHE_KEY = 'leads:kol-positions:v1';
const FRESH_TTL_MS = 330_000;
const STALE_TTL_SEC = 1800;
const CONCURRENCY = 2;
const WAVE_CACHE_TTL_MS = 24 * 60 * 60_000;
const NULL_WAVE_RETRY_MS = 6 * 60 * 60_000;
const MAX_FILLS_FETCHES_PER_TICK = 4;
const KOL_FILLS_FETCH_LIMIT = 2_000;
const MIN_ROI_EQUITY_USD = 100;

interface CachedOpenedWave {
  entryPx: number;
  openedAt: string | null;
  at: number;
}

let memCache: { at: number; data: KolPositionsResponse } | null = null;
let inflightRefresh: Promise<KolPositionsResponse> | null = null;
const openedWaveCache = new Map<string, CachedOpenedWave>();

function waveKey(address: string, coin: string, side: string): string {
  return `${address.toLowerCase()}:${coin}:${side}`;
}

function round2(n: number): number {
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function round4(n: number): number {
  return Number.isFinite(n) ? Number(n.toFixed(4)) : 0;
}

/**
 * Truthful 30D ROI calculation for KOL cards:
 * - Prefer deposit-adjusted 30D ROI from enriched portfolio history when present.
 * - Never substitute all-time PnL% (`pnlPercentAllTime`) for `roi30d`.
 * - Guard near-zero / emptied equity denominators (< $100) so liquidated or
 *   withdrawn accounts never print absurd `-48,755,646%` values.
 */
export function computeKolRoi30d(input: {
  pnl30d: number | null;
  equityUsd: number;
  metaRoi30dPct?: number | null;
}): number | null {
  if (input.metaRoi30dPct != null && Number.isFinite(input.metaRoi30dPct)) {
    return round2(Math.max(-100, Math.min(5000, input.metaRoi30dPct)));
  }
  if (input.pnl30d == null || !Number.isFinite(input.pnl30d)) return null;
  if (!Number.isFinite(input.equityUsd) || input.equityUsd < MIN_ROI_EQUITY_USD) return null;
  const startingBase = Math.max(
    input.equityUsd - input.pnl30d,
    input.equityUsd * 0.25,
    MIN_ROI_EQUITY_USD,
  );
  const pct = (input.pnl30d / startingBase) * 100;
  return round2(Math.max(-100, Math.min(5000, pct)));
}

export async function refreshKolLivePositions(): Promise<KolPositionsResponse> {
  if (inflightRefresh) return inflightRefresh;
  inflightRefresh = (async () => {
    const publicKols = KOL_REGISTRY.filter((k) => !k.isInstitutionalMm);
    const [dbRows, leadMetas, redisPriorRaw] = await Promise.all([
      prisma.smartMoney
        .findMany({
          where: { address: { in: publicKols.map((k) => k.address) } },
          select: {
            address: true,
            perpEquity: true,
            pnlWeek: true,
            pnlMonth: true,
            pnlPercentAllTime: true,
          },
        })
        .catch(() => []),
      readLeadMetas(publicKols.map((k) => k.address)).catch(() => new Map()),
      memCache ? Promise.resolve(null) : redis.get(REDIS_CACHE_KEY).catch(() => null),
    ]);
    const dbByAddr = new Map(dbRows.map((r) => [r.address.toLowerCase(), r] as const));
    let priorKols = memCache?.data.kols ?? [];
    let priorAt = memCache?.at ?? Date.now();
    if (priorKols.length === 0 && redisPriorRaw) {
      try {
        const parsed = JSON.parse(redisPriorRaw) as
          | Partial<KolPositionsResponse>
          | { at?: number; data?: Partial<KolPositionsResponse> };
        const payload =
          'data' in parsed && parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        if (Array.isArray((payload as Partial<KolPositionsResponse>).kols)) {
          priorKols = (payload as Partial<KolPositionsResponse>).kols!;
          if ('at' in parsed && typeof parsed.at === 'number' && Number.isFinite(parsed.at)) {
            priorAt = parsed.at;
          } else if (typeof (payload as Partial<KolPositionsResponse>).updatedAt === 'string') {
            const ts = Date.parse((payload as Partial<KolPositionsResponse>).updatedAt!);
            if (Number.isFinite(ts)) priorAt = ts;
          }
        }
      } catch {
        // ignore corrupted redis cache
      }
    }
    const prevByAddr = new Map(priorKols.map((k) => [k.address.toLowerCase(), k] as const));

    // Hydrate openedWaveCache from the prior Redis snapshot on cold boot so
    // container deploys/restarts do not trigger an 18 x 120-weight fill storm
    // for positions whose wave open timestamps were already derived minutes ago.
    if (openedWaveCache.size === 0 && priorKols.length > 0) {
      for (const k of priorKols) {
        if (!Array.isArray(k.positions) || k.positions.length === 0) continue;
        for (const p of k.positions) {
          if (!p?.coin || !p?.side) continue;
          openedWaveCache.set(waveKey(k.address, p.coin, p.side), {
            entryPx: Number(p.entryPx) || 0,
            openedAt: typeof p.openedAt === 'string' ? p.openedAt : null,
            at: priorAt,
          });
        }
      }
    }

    let fillsFetchesThisTick = 0;
    const results: KolLiveEntry[] = [];
    for (let i = 0; i < publicKols.length; i += CONCURRENCY) {
      const batch = publicKols.slice(i, i + CONCURRENCY);
      const settled = await Promise.all(
        batch.map(async (entry): Promise<KolLiveEntry> => {
          const addrLower = entry.address.toLowerCase();
          const dbRow = dbByAddr.get(addrLower);
          const leadMeta = leadMetas.get(addrLower);
          // Always classify KOL warmup as `background` traffic so it is paced by
          // hlRequestGate's background budget and NEVER starves copy-engine or
          // interactive trading orders. Run positions + lightweight summary in
          // parallel so perp + stock reads coalesce on withHlReadCache in one
          // queue turn instead of re-entering the background queue twice.
          const [positionsResult, summaryRaw] = await Promise.all([
            getPositions(entry.address, undefined, { traffic: 'background' }).then(
              (value) => ({ ok: true as const, value }),
              (err: unknown) => ({ ok: false as const, err }),
            ),
            getAccountSummary(entry.address, undefined, {
              traffic: 'background',
              lightweight: true,
            }).catch(() => null),
          ]);

          let positionsRaw: PositionView[] | null = null;
          if (positionsResult.ok) {
            positionsRaw = positionsResult.value;
          } else {
            logger.warn(
              { address: entry.address, err: (positionsResult.err as Error).message },
              'kol-positions: getPositions failed; preserving prior snapshot',
            );
          }

          // Preserve previous KOL snapshot on transient fetch failure instead of
          // silently wiping active positions to [].
          if (positionsRaw === null) {
            const prev = prevByAddr.get(addrLower);
            if (prev) {
              return {
                ...prev,
                inactive:
                  prev.inactive ??
                  (prev.equityUsd < MIN_ROI_EQUITY_USD && prev.openPositionsCount === 0),
              };
            }
            positionsRaw = [];
          }

          // Prune wave-cache entries for coins this KOL no longer holds so a
          // subsequent reopen at a similar price triggers fresh openedAt derivation.
          const activeKeys = new Set(
            positionsRaw.map((p) => waveKey(entry.address, p.coin, p.side)),
          );
          const addrPrefix = `${addrLower}:`;
          for (const k of openedWaveCache.keys()) {
            if (k.startsWith(addrPrefix) && !activeKeys.has(k)) {
              openedWaveCache.delete(k);
            }
          }

          const dbEquity =
            dbRow?.perpEquity != null && Number.isFinite(Number(dbRow.perpEquity))
              ? Number(dbRow.perpEquity)
              : 0;

          const walletNow = Date.now();
          const needsFillsFetch = positionsRaw.some((p) => {
            const hit = openedWaveCache.get(waveKey(entry.address, p.coin, p.side));
            if (!hit) return true;
            const ttl = hit.openedAt != null ? WAVE_CACHE_TTL_MS : NULL_WAVE_RETRY_MS;
            return walletNow - hit.at > ttl;
          });

          if (
            positionsRaw.length > 0 &&
            needsFillsFetch &&
            fillsFetchesThisTick < MAX_FILLS_FETCHES_PER_TICK
          ) {
            fillsFetchesThisTick += 1;
            const fillsRaw = await getRecentFills(entry.address, KOL_FILLS_FETCH_LIMIT, undefined, {
              traffic: 'background',
            }).catch(() => null);
            const waveNow = Date.now();
            if (fillsRaw !== null) {
              const freshWaves = deriveOpenedAtByCoin(
                positionsRaw.map((p) => ({ coin: p.coin, side: p.side })),
                fillsRaw,
                waveNow,
              );
              for (const p of positionsRaw) {
                const w = freshWaves.get(p.coin);
                openedWaveCache.set(waveKey(entry.address, p.coin, p.side), {
                  entryPx: Number(p.entryPx),
                  openedAt: w?.openedAt ?? null,
                  at: waveNow,
                });
              }
            }
          }

          const hasLiveEquity =
            summaryRaw != null && Number.isFinite(Number(summaryRaw.totalEquity));
          const equityUsd = round2(
            hasLiveEquity ? Math.max(0, Number(summaryRaw.totalEquity)) : Math.max(0, dbEquity),
          );
          const pnl7d = dbRow?.pnlWeek != null ? round2(Number(dbRow.pnlWeek)) : null;
          const pnl30d = dbRow?.pnlMonth != null ? round2(Number(dbRow.pnlMonth)) : null;
          const roi30d = computeKolRoi30d({
            pnl30d,
            equityUsd,
            metaRoi30dPct: leadMeta?.roi30dPct ?? null,
          });

          const holdNow = Date.now();
          const positions: KolLivePositionItem[] = positionsRaw
            .map((p) => {
              const size = Math.abs(Number(p.size));
              const entryPx = Number(p.entryPx);
              const positionValueUsd = Math.abs(Number(p.positionValue));
              const markPx =
                size > 0 && Number.isFinite(positionValueUsd) && positionValueUsd > 0
                  ? positionValueUsd / size
                  : entryPx;
              const unrealizedPnlUsd = Number(p.unrealizedPnl);
              const roePct = Number(p.returnOnEquity) * 100;
              const rawFunding = Number(p.funding?.sinceOpen ?? 0);
              const liqRaw = p.liquidationPx != null ? Number(p.liquidationPx) : Number.NaN;
              const marginRaw = Number(p.marginUsed);
              const cachedWave = openedWaveCache.get(waveKey(entry.address, p.coin, p.side));
              const openedAt = cachedWave?.openedAt ?? null;
              const holdDurationMs =
                openedAt != null ? Math.max(0, holdNow - Date.parse(openedAt)) : null;
              return {
                coin: p.coin,
                side: p.side,
                size: round4(size),
                entryPx: round4(entryPx),
                markPx: round4(markPx),
                liquidationPx: Number.isFinite(liqRaw) && liqRaw > 0 ? round4(liqRaw) : null,
                positionValueUsd: round2(Number.isFinite(positionValueUsd) ? positionValueUsd : 0),
                marginUsedUsd: Number.isFinite(marginRaw) ? round2(marginRaw) : 0,
                unrealizedPnlUsd: round2(Number.isFinite(unrealizedPnlUsd) ? unrealizedPnlUsd : 0),
                roePct: round2(Number.isFinite(roePct) ? roePct : 0),
                leverage: p.leverage?.value ?? 1,
                marginMode: (p.leverage?.type === 'isolated' ? 'isolated' : 'cross') as
                  | 'cross'
                  | 'isolated',
                fundingUsd: round2(Number.isFinite(rawFunding) ? -rawFunding : 0),
                openedAt,
                holdDurationMs,
              };
            })
            .filter((p) => p.size > 0 && p.positionValueUsd > 0)
            .sort((a, b) => b.positionValueUsd - a.positionValueUsd);

          const totalExposureUsd = round2(
            positions.reduce((sum, p) => sum + p.positionValueUsd, 0),
          );
          const totalUnrealizedPnlUsd = round2(
            positions.reduce((sum, p) => sum + p.unrealizedPnlUsd, 0),
          );

          const inactive = equityUsd < MIN_ROI_EQUITY_USD && positions.length === 0;

          return {
            address: entry.address,
            handle: entry.kolHandle ?? entry.kolName,
            displayName: entry.kolName,
            ...(entry.kolHandle
              ? { xHandle: entry.kolHandle, twitterUrl: `https://x.com/${entry.kolHandle}` }
              : {}),
            tier: entry.tier,
            style: entry.style,
            riskTier: entry.riskTier,
            ...(entry.note ? { note: entry.note } : {}),
            equityUsd,
            pnl7d,
            pnl30d,
            roi30d,
            openPositionsCount: positions.length,
            totalExposureUsd,
            totalUnrealizedPnlUsd,
            inactive,
            positions,
          };
        }),
      );
      results.push(...settled);
    }

    results.sort((a, b) => {
      if (a.inactive !== b.inactive) return a.inactive ? 1 : -1;
      const aActive = a.openPositionsCount > 0 ? 1 : 0;
      const bActive = b.openPositionsCount > 0 ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      if (a.totalExposureUsd !== b.totalExposureUsd) return b.totalExposureUsd - a.totalExposureUsd;
      return b.equityUsd - a.equityUsd;
    });

    const payload: KolPositionsResponse = {
      updatedAt: new Date().toISOString(),
      totalKols: results.length,
      activeKols: results.filter((k) => k.openPositionsCount > 0).length,
      kols: results,
    };

    memCache = { at: Date.now(), data: payload };
    try {
      await redis.set(
        REDIS_CACHE_KEY,
        JSON.stringify({ at: memCache.at, data: payload }),
        'EX',
        STALE_TTL_SEC,
      );
    } catch (err) {
      logger.debug({ err: (err as Error).message }, 'kol-positions: redis cache set failed');
    }
    return payload;
  })().finally(() => {
    inflightRefresh = null;
  });
  return inflightRefresh;
}

export async function getKolLivePositions(): Promise<KolPositionsResponse> {
  const now = Date.now();
  if (memCache) {
    if (now - memCache.at < FRESH_TTL_MS) {
      return memCache.data;
    }
    // Stale-While-Revalidate: return immediately and refresh in background
    void refreshKolLivePositions().catch(() => {});
    return memCache.data;
  }

  try {
    const cached = await redis.get(REDIS_CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached) as
        | KolPositionsResponse
        | { at: number; data: KolPositionsResponse };
      const data = 'data' in parsed ? parsed.data : parsed;
      const at = 'at' in parsed && typeof parsed.at === 'number' ? parsed.at : now;
      memCache = { at, data };
      if (now - at >= FRESH_TTL_MS) {
        void refreshKolLivePositions().catch(() => {});
      }
      return data;
    }
  } catch {
    // ignore redis cache read errors
  }

  return refreshKolLivePositions();
}

export function clearKolPositionsCache(): void {
  memCache = null;
  inflightRefresh = null;
  openedWaveCache.clear();
}
