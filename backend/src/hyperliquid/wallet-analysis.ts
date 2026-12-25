import type { HlTrafficClass } from '../lib/hl-request-gate.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import {
  type AccountSummary,
  type FillView,
  type PositionView,
  getAccountSummary,
  getFillsByTime,
  getPositions,
} from './account.js';

/**
 * Deterministic 7-day Hyperliquid wallet behaviour analysis.
 * Pure on-chain stats + merged close-wave win rate + directional bias, cached in Redis.
 */

const CACHE_TTL_SECONDS = 3600;
const CACHE_PREFIX = 'wallet-analysis:v2:';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const CLOSE_WAVE_MERGE_MS = 15 * 60 * 1000;

export interface WalletAnalysisStats {
  recent7d: {
    fillCount: number;
    closeEventCount?: number;
    pnl: number;
    winRate: number | null;
    fees: number;
    longBias: number;
    topCoins: Array<{ coin: string; volumeUsd: number }>;
  };
  current: {
    equity: number;
    marginUsageRatio: number | null;
    positionCount: number;
    positions: Array<{
      coin: string;
      side: 'long' | 'short';
      sizeUsd: number;
      uPnl: number;
      leverage: number;
      liqPx: number | null;
    }>;
  };
}

export interface WalletAnalysis {
  address: string;
  analysis: string;
  stats: WalletAnalysisStats;
  generatedAt: number;
}

export interface WalletAnalysisResponse extends WalletAnalysis {
  cached: boolean;
}

export function computeDirectionalBias(fills: FillView[]): number {
  let openLongUsd = 0;
  let openShortUsd = 0;
  let closeLongUsd = 0;
  let closeShortUsd = 0;
  let fallbackLongUsd = 0;
  let fallbackShortUsd = 0;

  for (const f of fills) {
    const px = Number(f.px);
    const sz = Number(f.size);
    const vol = Number.isFinite(px * sz) && px * sz > 0 ? px * sz : 1;
    const dir = (f.direction || '').trim().toLowerCase();

    if (dir === 'open long' || dir === 'short > long' || dir === 'buy') {
      openLongUsd += vol;
    } else if (dir === 'open short' || dir === 'long > short' || dir === 'sell') {
      openShortUsd += vol;
    } else if (dir === 'close long') {
      closeLongUsd += vol;
    } else if (dir === 'close short') {
      closeShortUsd += vol;
    } else if (f.side === 'buy') {
      fallbackLongUsd += vol;
    } else {
      fallbackShortUsd += vol;
    }
  }

  const openTotal = openLongUsd + openShortUsd;
  if (openTotal > 0) return (openLongUsd - openShortUsd) / openTotal;

  const closeTotal = closeLongUsd + closeShortUsd;
  if (closeTotal > 0) return (closeLongUsd - closeShortUsd) / closeTotal;

  const fallbackTotal = fallbackLongUsd + fallbackShortUsd;
  if (fallbackTotal > 0) return (fallbackLongUsd - fallbackShortUsd) / fallbackTotal;
  return 0;
}

export function mergeCloseEvents(closeFills: FillView[]): Array<{ coin: string; pnl: number }> {
  if (closeFills.length === 0) return [];
  const sorted = [...closeFills].sort((a, b) => a.time - b.time);
  const clusters = new Map<
    string,
    Array<{ lastTime: number; oids: Set<number>; pnl: number; coin: string }>
  >();

  for (const f of sorted) {
    const pnl = Number(f.closedPnl) || 0;
    const dirKey = (f.direction || f.side || '').trim().toLowerCase();
    const bucketKey = `${f.coin}::${dirKey}`;
    const list = clusters.get(bucketKey) ?? [];
    const last = list[list.length - 1];
    const sameOid = Boolean(last && f.oid > 0 && last.oids.has(f.oid));
    const withinWindow = Boolean(last && f.time - last.lastTime <= CLOSE_WAVE_MERGE_MS);

    if (last && (sameOid || withinWindow)) {
      last.pnl += pnl;
      if (f.time > last.lastTime) last.lastTime = f.time;
      if (f.oid > 0) last.oids.add(f.oid);
    } else {
      const oids = new Set<number>();
      if (f.oid > 0) oids.add(f.oid);
      list.push({ lastTime: f.time, oids, pnl, coin: f.coin });
      clusters.set(bucketKey, list);
    }
  }

  const events: Array<{ coin: string; pnl: number }> = [];
  for (const list of clusters.values()) {
    for (const ev of list) {
      events.push({ coin: ev.coin, pnl: ev.pnl });
    }
  }
  return events;
}

export function aggregateStats(
  fills: FillView[],
  positions: PositionView[],
  summary: AccountSummary,
  nowMs: number = Date.now(),
): WalletAnalysisStats {
  const cutoff = nowMs - SEVEN_DAYS_MS;
  const recent = fills.filter((f) => f.time >= cutoff);
  const closeFills = recent.filter((f) => {
    const p = Number(f.closedPnl);
    return Number.isFinite(p) && p !== 0;
  });
  const closeEvents = mergeCloseEvents(closeFills);
  const winEvents = closeEvents.filter((e) => e.pnl > 0).length;
  const winRate = closeEvents.length > 0 ? winEvents / closeEvents.length : null;
  const pnl = closeFills.reduce((s, f) => s + (Number(f.closedPnl) || 0), 0);
  const fees = recent.reduce((s, f) => s + (Number(f.fee) || 0), 0);
  const longBias = computeDirectionalBias(recent);

  const byCoin = new Map<string, number>();
  for (const f of recent) {
    const vol = Number(f.px) * Number(f.size);
    if (!Number.isFinite(vol)) continue;
    byCoin.set(f.coin, (byCoin.get(f.coin) ?? 0) + vol);
  }
  const topCoins = [...byCoin.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([coin, volumeUsd]) => ({ coin, volumeUsd }));

  return {
    recent7d: {
      fillCount: recent.length,
      closeEventCount: closeEvents.length,
      pnl,
      winRate,
      fees,
      longBias,
      topCoins,
    },
    current: {
      equity: Number(summary.totalEquity) || 0,
      marginUsageRatio: summary.perp.marginUsageRatio,
      positionCount: summary.perp.positionCount,
      positions: positions.map((p) => ({
        coin: p.coin,
        side: p.side,
        sizeUsd: Number(p.positionValue) || 0,
        uPnl: Number(p.unrealizedPnl) || 0,
        leverage: p.leverage.value,
        liqPx: p.liquidationPx != null ? Number(p.liquidationPx) : null,
      })),
    },
  };
}

function buildDeterministicSummary(address: string, stats: WalletAnalysisStats): string {
  const r = stats.recent7d;
  const c = stats.current;
  const biasLabel =
    r.longBias > 0.2 ? 'long-biased' : r.longBias < -0.2 ? 'short-biased' : 'balanced';
  const pnlSign = r.pnl >= 0 ? '+' : '';
  const winRateLabel = r.winRate !== null ? `${(r.winRate * 100).toFixed(0)}%` : 'n/a';
  const topCoinsLabel = r.topCoins.map((t) => t.coin).join(' / ') || 'n/a';
  const marginUsage =
    c.marginUsageRatio !== null ? `${(c.marginUsageRatio * 100).toFixed(0)}%` : 'n/a';
  const closeWaves = r.closeEventCount ?? 0;

  const realizedLabel =
    r.winRate !== null
      ? `Realized PnL ${pnlSign}$${r.pnl.toFixed(2)} across ${closeWaves} merged close wave(s) (win rate ${winRateLabel})`
      : 'No realized close events in the past 7 days';
  return [
    `${address.slice(0, 8)} executed ${r.fillCount} fills over the past 7d (${biasLabel}; top coins: ${topCoinsLabel}).`,
    `${realizedLabel}.`,
    `Open positions: ${c.positionCount}, account equity $${c.equity.toFixed(0)} (margin usage ${marginUsage}).`,
  ].join(' ');
}

const inflightAnalysis = new Map<string, Promise<WalletAnalysisResponse>>();

async function buildAnalysis(
  address: string,
  traffic: HlTrafficClass = 'interactive',
): Promise<WalletAnalysis> {
  const [fills, positions, summary] = await Promise.all([
    getFillsByTime(address, Date.now() - SEVEN_DAYS_MS, undefined, { traffic }),
    getPositions(address, undefined, { traffic }),
    getAccountSummary(address, undefined, { traffic, lightweight: true, includePortfolio: true }),
  ]);
  const stats = aggregateStats(fills, positions, summary);
  return {
    address: address.toLowerCase(),
    analysis: buildDeterministicSummary(address, stats),
    stats,
    generatedAt: Date.now(),
  };
}

export async function analyzeWallet(address: string): Promise<WalletAnalysisResponse> {
  const addr = address.toLowerCase();
  const cacheKey = `${CACHE_PREFIX}${addr}`;
  try {
    const cached = await redis.get(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached) as WalletAnalysis;
      return { ...parsed, cached: true };
    }
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, address: addr },
      'analyzeWallet: cache read failed, proceeding without cache',
    );
  }

  const running = inflightAnalysis.get(addr);
  if (running) return running;

  const task = (async (): Promise<WalletAnalysisResponse> => {
    const result = await buildAnalysis(addr);
    try {
      await redis.set(cacheKey, JSON.stringify(result), 'EX', CACHE_TTL_SECONDS);
    } catch (err) {
      logger.warn(
        { err: (err as Error).message, address: addr },
        'analyzeWallet: cache write failed (analysis still returned)',
      );
    }
    return { ...result, cached: false };
  })().finally(() => {
    inflightAnalysis.delete(addr);
  });

  inflightAnalysis.set(addr, task);
  return task;
}
