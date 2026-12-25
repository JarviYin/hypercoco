import {
  type FillView,
  type PositionView,
  getAccountSummary,
  getOpenOrders,
  getPositions,
  getRecentFills,
} from '../hyperliquid/account.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';

export interface TraderEntryFillItem {
  px: number;
  size: number;
  time: string;
  direction: string;
}

export interface TraderPositionDetail {
  coin: string;
  side: 'long' | 'short';
  size: number;
  entryPx: number;
  markPx: number;
  liquidationPx: number | null;
  positionValueUsd: number;
  marginUsedUsd: number;
  leverage: number;
  marginMode: 'cross' | 'isolated';
  unrealizedPnlUsd: number;
  roePct: number;
  fundingUsd: number;
  openedAt: string | null;
  holdDurationMs: number | null;
  recentEntryFills: TraderEntryFillItem[];
}

export interface TraderOpenOrderDetail {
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

export interface TraderPositionsResponse {
  address: string;
  updatedAt: string;
  equityUsd: number;
  marginUsedUsd: number;
  totalExposureUsd: number;
  totalUnrealizedPnlUsd: number;
  positions: TraderPositionDetail[];
  openOrders: TraderOpenOrderDetail[];
}

const CACHE_TTL_SEC = 45;
const WAVE_CACHE_TTL_MS = 15 * 60_000;
const FAST_WAVE_WAIT_MS = 1_200;
const TRADER_FILLS_FETCH_LIMIT = 2_000;
const MAX_CACHE_ENTRIES = 500;

interface CachedWaveMeta {
  openedAt: string | null;
  holdDurationMs: number | null;
  recentEntryFills: TraderEntryFillItem[];
}

const memCache = new Map<string, { at: number; data: TraderPositionsResponse }>();
const inflightByAddr = new Map<string, Promise<TraderPositionsResponse>>();
const waveCacheByAddr = new Map<string, { at: number; waves: Map<string, CachedWaveMeta> }>();
const waveRefreshInflight = new Map<string, Promise<Map<string, CachedWaveMeta>>>();

function waveSideKey(coin: string, side: string): string {
  return `${coin}:${side}`;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

const round2 = (n: number) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);
const round4 = (n: number) => (Number.isFinite(n) ? Number(n.toFixed(4)) : 0);

/**
 * Walk backwards through fills for each open (coin, side) to locate the start
 * of the current open wave (stopping when hitting a closing/flipping fill).
 */
export function deriveOpenedAtByCoin(
  positions: ReadonlyArray<{ coin: string; side: 'long' | 'short' }>,
  fills: readonly FillView[],
  now = Date.now(),
): Map<
  string,
  {
    openedAt: string | null;
    holdDurationMs: number | null;
    recentEntryFills: TraderEntryFillItem[];
  }
> {
  const result = new Map<
    string,
    {
      openedAt: string | null;
      holdDurationMs: number | null;
      recentEntryFills: TraderEntryFillItem[];
    }
  >();

  const fillsByCoin = new Map<string, FillView[]>();
  for (const f of fills) {
    const list = fillsByCoin.get(f.coin) ?? [];
    list.push(f);
    fillsByCoin.set(f.coin, list);
  }
  for (const list of fillsByCoin.values()) {
    list.sort((a, b) => b.time - a.time || (b.tid ?? 0) - (a.tid ?? 0));
  }

  for (const pos of positions) {
    const coinFills = fillsByCoin.get(pos.coin) ?? [];
    let openedAtMs: number | null = null;
    const recentEntryFills: TraderEntryFillItem[] = [];

    for (const f of coinFills) {
      const dir = (f.direction ?? '').toLowerCase();
      const isLongEntry =
        dir.includes('open long') || dir.includes('short > long') || (!dir && f.side === 'buy');
      const isShortEntry =
        dir.includes('open short') || dir.includes('long > short') || (!dir && f.side === 'sell');
      const isLongClose = dir.includes('close long') || dir.includes('long > short');
      const isShortClose = dir.includes('close short') || dir.includes('short > long');

      if (pos.side === 'long') {
        if (isLongEntry) {
          openedAtMs = f.time;
          if (recentEntryFills.length < 5) {
            recentEntryFills.push({
              px: round4(Number(f.px) || 0),
              size: round4(Math.abs(Number(f.size) || 0)),
              time: new Date(f.time).toISOString(),
              direction: f.direction || 'Open Long',
            });
          }
          if (dir.includes('short > long')) break;
          continue;
        }
        if (isLongClose) {
          break;
        }
      } else {
        if (isShortEntry) {
          openedAtMs = f.time;
          if (recentEntryFills.length < 5) {
            recentEntryFills.push({
              px: round4(Number(f.px) || 0),
              size: round4(Math.abs(Number(f.size) || 0)),
              time: new Date(f.time).toISOString(),
              direction: f.direction || 'Open Short',
            });
          }
          if (dir.includes('long > short')) break;
          continue;
        }
        if (isShortClose) {
          break;
        }
      }
    }

    result.set(pos.coin, {
      openedAt: openedAtMs != null ? new Date(openedAtMs).toISOString() : null,
      holdDurationMs: openedAtMs != null ? Math.max(0, now - openedAtMs) : null,
      recentEntryFills,
    });
  }

  return result;
}

export function mapRichPosition(
  p: PositionView,
  wave?: {
    openedAt: string | null;
    holdDurationMs: number | null;
    recentEntryFills: TraderEntryFillItem[];
  },
): TraderPositionDetail | null {
  const size = Math.abs(Number(p.size));
  const entryPx = Number(p.entryPx);
  const positionValueUsd = Math.abs(Number(p.positionValue));
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(positionValueUsd)) return null;
  const markPx =
    size > 0 && Number.isFinite(positionValueUsd) && positionValueUsd > 0
      ? positionValueUsd / size
      : entryPx;
  const liqRaw = p.liquidationPx != null ? Number(p.liquidationPx) : Number.NaN;
  const liquidationPx = Number.isFinite(liqRaw) && liqRaw > 0 ? round4(liqRaw) : null;
  const marginUsedRaw = Number(p.marginUsed);
  const marginUsedUsd = Number.isFinite(marginUsedRaw) ? round2(marginUsedRaw) : 0;
  const unrealizedPnlUsd = Number(p.unrealizedPnl);
  const roePct = Number(p.returnOnEquity) * 100;
  const rawFunding = Number(p.funding?.sinceOpen ?? 0);
  const marginMode = p.leverage?.type === 'isolated' ? 'isolated' : 'cross';

  return {
    coin: p.coin,
    side: p.side,
    size: round4(size),
    entryPx: round4(entryPx),
    markPx: round4(markPx),
    liquidationPx,
    positionValueUsd: round2(positionValueUsd),
    marginUsedUsd,
    leverage: p.leverage?.value ?? 1,
    marginMode,
    unrealizedPnlUsd: round2(Number.isFinite(unrealizedPnlUsd) ? unrealizedPnlUsd : 0),
    roePct: round2(Number.isFinite(roePct) ? roePct : 0),
    fundingUsd: round2(Number.isFinite(rawFunding) ? -rawFunding : 0),
    openedAt: wave?.openedAt ?? null,
    holdDurationMs: wave?.holdDurationMs ?? null,
    recentEntryFills: wave?.recentEntryFills ?? [],
  };
}

function startBackgroundWaveRefresh(
  addr: string,
  positionsRaw: readonly PositionView[],
): Promise<Map<string, CachedWaveMeta>> {
  const existing = waveRefreshInflight.get(addr);
  if (existing) return existing;

  const task = (async () => {
    const fillsRaw = await getRecentFills(addr, TRADER_FILLS_FETCH_LIMIT, undefined, {
      traffic: 'background',
    }).catch(() => null);
    // Do NOT poison the 15-minute wave cache on transient upstream failure.
    if (fillsRaw === null) {
      return waveCacheByAddr.get(addr)?.waves ?? new Map<string, CachedWaveMeta>();
    }
    const waveNow = Date.now();
    const byCoin = deriveOpenedAtByCoin(
      positionsRaw.map((p) => ({ coin: p.coin, side: p.side })),
      fillsRaw,
      waveNow,
    );
    const waves = new Map<string, CachedWaveMeta>();
    for (const p of positionsRaw) {
      const derived = byCoin.get(p.coin);
      if (derived) waves.set(waveSideKey(p.coin, p.side), derived);
    }
    setBounded(waveCacheByAddr, addr, { at: waveNow, waves });

    // If a fast-path response was already cached without wave metadata, enrich
    // it in-place so the next read gets openedAt/recentEntryFills immediately.
    const cached = memCache.get(addr);
    if (cached) {
      const enrichedPositions = cached.data.positions.map((pos) => {
        const w = waves.get(waveSideKey(pos.coin, pos.side));
        if (!w || pos.openedAt) return pos;
        return {
          ...pos,
          openedAt: w.openedAt,
          holdDurationMs: w.openedAt != null ? Math.max(0, waveNow - Date.parse(w.openedAt)) : null,
          recentEntryFills: w.recentEntryFills,
        };
      });
      const updated: TraderPositionsResponse = { ...cached.data, positions: enrichedPositions };
      setBounded(memCache, addr, { at: cached.at, data: updated });
      void redis
        .set(`leads:trader-positions:${addr}`, JSON.stringify(updated), 'EX', CACHE_TTL_SEC)
        .catch(() => {});
    }
    return waves;
  })().finally(() => {
    waveRefreshInflight.delete(addr);
  });

  waveRefreshInflight.set(addr, task);
  return task;
}

async function resolveWavesBounded(
  addr: string,
  positionsRaw: readonly PositionView[],
  now: number,
): Promise<Map<string, CachedWaveMeta>> {
  if (positionsRaw.length === 0) return new Map();

  const cachedWaves = waveCacheByAddr.get(addr);
  const hasFreshCoverage =
    cachedWaves != null &&
    now - cachedWaves.at < WAVE_CACHE_TTL_MS &&
    positionsRaw.every((p) => cachedWaves.waves.has(waveSideKey(p.coin, p.side)));
  if (hasFreshCoverage) {
    const adjusted = new Map<string, CachedWaveMeta>();
    for (const [key, w] of cachedWaves.waves.entries()) {
      adjusted.set(key, {
        openedAt: w.openedAt,
        holdDurationMs: w.openedAt != null ? Math.max(0, now - Date.parse(w.openedAt)) : null,
        recentEntryFills: w.recentEntryFills,
      });
    }
    return adjusted;
  }

  // Trigger a single deduplicated background fills refresh. Wait up to a short
  // bounded deadline so fast/idle requests return full wave metadata immediately
  // while busy background queues never stall the HTTP endpoint past ~1.5s.
  const refreshPromise = startBackgroundWaveRefresh(addr, positionsRaw);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fallbackWaves = cachedWaves?.waves ?? new Map<string, CachedWaveMeta>();
  const timeoutPromise = new Promise<Map<string, CachedWaveMeta>>((resolve) => {
    timer = setTimeout(() => resolve(fallbackWaves), FAST_WAVE_WAIT_MS);
  });
  try {
    return await Promise.race([refreshPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function getTraderLivePositions(address: string): Promise<TraderPositionsResponse> {
  const addr = address.toLowerCase();
  const cachedMem = memCache.get(addr);
  if (cachedMem && Date.now() - cachedMem.at < CACHE_TTL_SEC * 1000) {
    return cachedMem.data;
  }

  const redisKey = `leads:trader-positions:${addr}`;
  try {
    const raw = await redis.get(redisKey);
    if (raw) {
      const parsed = JSON.parse(raw) as TraderPositionsResponse;
      setBounded(memCache, addr, { at: Date.now(), data: parsed });
      return parsed;
    }
  } catch {
    // ignore redis cache read errors
  }

  const inflight = inflightByAddr.get(addr);
  if (inflight) return inflight;

  const task = (async (): Promise<TraderPositionsResponse> => {
    const now = Date.now();
    // Run all interactive lightweight reads in a single parallel round-trip
    // (perp + stock share withHlReadCache between getPositions & summary).
    const [positionsRaw, openOrdersRaw, summaryRaw] = await Promise.all([
      getPositions(addr, undefined, { traffic: 'interactive' }),
      getOpenOrders(addr, undefined, { traffic: 'interactive' }).catch(() => []),
      getAccountSummary(addr, undefined, { traffic: 'interactive', lightweight: true }).catch(
        () => null,
      ),
    ]);

    const waveMap = await resolveWavesBounded(addr, positionsRaw, now);

    const positions = positionsRaw
      .map((p) => mapRichPosition(p, waveMap.get(waveSideKey(p.coin, p.side))))
      .filter((p): p is TraderPositionDetail => p != null && p.size > 0 && p.positionValueUsd > 0)
      .sort((a, b) => b.positionValueUsd - a.positionValueUsd);

    const openOrders: TraderOpenOrderDetail[] = openOrdersRaw
      .map((o) => {
        const limitPx = Number(o.limitPx);
        const triggerRaw = o.triggerPx != null ? Number(o.triggerPx) : Number.NaN;
        const size = Math.abs(Number(o.remainingSize ?? o.origSize));
        return {
          oid: o.oid,
          coin: o.coin,
          side: o.side,
          limitPx: round4(Number.isFinite(limitPx) ? limitPx : 0),
          triggerPx: Number.isFinite(triggerRaw) && triggerRaw > 0 ? round4(triggerRaw) : null,
          size: round4(Number.isFinite(size) ? size : 0),
          orderType: o.orderType,
          reduceOnly: Boolean(o.reduceOnly),
          isTrigger: Boolean(o.isTrigger),
          timestamp: new Date(o.timestamp || now).toISOString(),
        };
      })
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

    const equityUsd =
      summaryRaw && Number.isFinite(Number(summaryRaw.totalEquity))
        ? round2(Number(summaryRaw.totalEquity))
        : 0;
    const marginUsedUsd = round2(positions.reduce((s, p) => s + p.marginUsedUsd, 0));
    const totalExposureUsd = round2(positions.reduce((s, p) => s + p.positionValueUsd, 0));
    const totalUnrealizedPnlUsd = round2(positions.reduce((s, p) => s + p.unrealizedPnlUsd, 0));

    const payload: TraderPositionsResponse = {
      address: addr,
      updatedAt: new Date(now).toISOString(),
      equityUsd,
      marginUsedUsd,
      totalExposureUsd,
      totalUnrealizedPnlUsd,
      positions,
      openOrders,
    };

    setBounded(memCache, addr, { at: now, data: payload });
    try {
      await redis.set(redisKey, JSON.stringify(payload), 'EX', CACHE_TTL_SEC);
    } catch (err) {
      logger.debug({ addr, err: (err as Error).message }, 'trader-positions: redis set failed');
    }

    return payload;
  })().finally(() => {
    inflightByAddr.delete(addr);
  });

  inflightByAddr.set(addr, task);
  return task;
}

export function clearTraderPositionsCache(): void {
  memCache.clear();
  inflightByAddr.clear();
  waveCacheByAddr.clear();
  waveRefreshInflight.clear();
}
