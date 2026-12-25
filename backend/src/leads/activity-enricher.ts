import { HlAccountClient } from '../hyperliquid/account-client.js';
import {
  USER_FILLS_PAGE_SIZE,
  getAccountSummary,
  getPortfolio,
  getPositions,
} from '../hyperliquid/account.js';
import { prisma } from '../lib/db.js';
import { hlUserFillsWeight } from '../lib/hl-request-gate.js';
import { logger } from '../lib/logger.js';
import { withRetry429 } from '../lib/retry.js';
import { simulate30dFollowerBacktest } from './copyable-alpha.js';
import { computeRwaStats } from './hip3-rwa.js';
import { KOL_REGISTRY, getKolEntry } from './kol-registry.js';
import { readLeadMetas, writeLeadMeta } from './lead-meta.js';
import {
  type FillLike,
  type LeadMeta,
  type LeadPositionMeta,
  type PortfolioPeriods,
  computeReturnStats,
  deriveSignals,
  isPerpCoin,
  summarizeFillActivity,
} from './steady-alpha.js';

const DAY_MS = 86_400_000;
const FULL_REFRESH_MS = 12 * 3_600_000;
const LIGHT_REFRESH_MS = 10 * 60_000;
const HOT_RANK = 15;
const CANDIDATE_POOL = 200;
const MIN_ENRICH_EQUITY_USD = 10_000;

const sharedClient = new HlAccountClient();

async function loadPositionsMeta(
  address: string,
): Promise<{ positions: LeadPositionMeta[]; positionCount: number }> {
  const raw = await getPositions(address, undefined, { traffic: 'background' });
  const positions = raw.map((p): LeadPositionMeta => {
    const size = Math.abs(Number(p.size));
    const notional = Math.abs(Number(p.positionValue));
    return {
      coin: p.coin,
      side: p.side === 'long' ? 'LONG' : 'SHORT',
      notionalUsd: notional,
      leverage: p.leverage.value,
      entryPx: Number(p.entryPx),
      markPx: size > 0 ? notional / size : Number(p.entryPx),
    };
  });
  positions.sort((a, b) => b.notionalUsd - a.notionalUsd);
  return { positions, positionCount: positions.length };
}

export function positionShape(
  positions: readonly LeadPositionMeta[],
  equity: number | null,
): { effectiveLeverage: number | null; minPositionFraction: number | null } {
  if (!equity || equity <= 0) return { effectiveLeverage: null, minPositionFraction: null };
  // Flat wallets (0 open positions) have unknown effective leverage (null), never 0x.
  if (positions.length === 0) return { effectiveLeverage: null, minPositionFraction: null };
  const total = positions.reduce((sum, p) => sum + p.notionalUsd, 0);
  const smallest = Math.min(...positions.map((p) => p.notionalUsd));
  return { effectiveLeverage: total / equity, minPositionFraction: smallest / equity };
}

/** Full refresh: portfolio series, unified equity, 7D/30D activity, signals. */
async function fullEnrich(address: string, now: number): Promise<LeadMeta> {
  const user = address.toLowerCase() as `0x${string}`;
  // `getAccountSummary(..., { lightweight: true, includePortfolio: true })` and
  // `getPortfolio` coalesce on the same `account:<user>:portfolio` read-cache
  // key (single 20w HL call) while skipping unused vault/userAbstraction reads.
  const [summary, portfolio, fillRows, positionInfo] = await Promise.all([
    getAccountSummary(address, undefined, {
      traffic: 'background',
      lightweight: true,
      includePortfolio: true,
    }),
    getPortfolio(address, undefined, { traffic: 'background' }),
    withRetry429(() => sharedClient.info.userFills({ user, aggregateByTime: false }), {
      label: 'lead-enrich.fills',
      traffic: 'background',
      weight: 20,
      actualWeight: hlUserFillsWeight,
      retryTimeout: true,
    }),
    loadPositionsMeta(address),
  ]);
  const truncated = fillRows.length >= USER_FILLS_PAGE_SIZE;
  const fills = fillRows
    .filter((f) => isPerpCoin(f.coin))
    .map(
      (f): FillLike => ({
        coin: f.coin,
        px: f.px,
        size: f.sz,
        closedPnl: f.closedPnl,
        direction: f.dir,
        time: f.time,
        oid: f.oid,
      }),
    );
  const a7 = summarizeFillActivity(fills, now, 7, { truncated });
  const a30 = summarizeFillActivity(fills, now, 30, { truncated });
  const returns = computeReturnStats(portfolio as unknown as PortfolioPeriods);
  const equity = Number.isFinite(summary.totalEquity) ? summary.totalEquity : null;
  const shape = positionShape(positionInfo.positions, equity);
  const backtest = simulate30dFollowerBacktest(fills, equity ?? 10_000, now);
  const rwa = computeRwaStats({
    fills,
    positions: positionInfo.positions,
    equityUsd: equity ?? 10_000,
    now,
  });
  return {
    version: 2,
    updatedAt: now,
    fullAt: now,
    totalEquity: equity,
    lastActiveAt: a30.lastActiveAt,
    tradesPerDay7d: a7.tradesPerDay,
    tradesPerDay30d: a30.tradesPerDay,
    openFrequency7d: a7.openFrequency,
    orders7d: a7.orders,
    positionCount: positionInfo.positionCount,
    effectiveLeverage: shape.effectiveLeverage,
    minPositionFraction: shape.minPositionFraction,
    topCoins: a7.topCoins.length ? a7.topCoins : a30.topCoins,
    roi30dPct: returns.roi30dPct,
    sharpeRatio: returns.sharpeRatio,
    maxDrawdown30d: returns.maxDrawdown,
    winRate30d: a30.winRate,
    avgHoldMinutes: backtest.avgHoldMinutes,
    profitFactor30d: backtest.profitFactor30d,
    singleTradeOutlier: backtest.singleTradeOutlier,
    followerSimRoi30dPct: backtest.followerSimRoi30dPct,
    followerSimWinRatePct: backtest.followerSimWinRatePct,
    followerSimTrades30d: backtest.followerSimTrades30d,
    rwaVolumeSharePct: rwa.rwaVolumeSharePct,
    rwaSimRoi30dPct: rwa.rwaSimRoi30dPct,
    rwaTrades30d: rwa.rwaTrades30d,
    rwaPositionCount: rwa.rwaPositionCount,
    rwaTopCoins: rwa.rwaTopCoins,
    rwaSectors: rwa.rwaSectors,
    positions: positionInfo.positions.slice(0, 6),
    signals: deriveSignals(
      fills.filter((f) => f.time >= now - 2 * DAY_MS),
      positionInfo.positions,
    ),
  };
}

/** Light refresh: last 48h of fills + live positions only. */
async function lightEnrich(address: string, prev: LeadMeta, now: number): Promise<LeadMeta> {
  const user = address.toLowerCase() as `0x${string}`;
  const [fillRows, positionInfo] = await Promise.all([
    withRetry429(
      () =>
        sharedClient.info.userFillsByTime({
          user,
          startTime: now - 2 * DAY_MS,
          aggregateByTime: false,
        }),
      {
        label: 'lead-enrich.light-fills',
        traffic: 'background',
        weight: 20,
        actualWeight: hlUserFillsWeight,
        retryTimeout: true,
      },
    ),
    loadPositionsMeta(address),
  ]);
  const fills = fillRows
    .filter((f) => isPerpCoin(f.coin))
    .map(
      (f): FillLike => ({
        coin: f.coin,
        px: f.px,
        size: f.sz,
        closedPnl: f.closedPnl,
        direction: f.dir,
        time: f.time,
        oid: f.oid,
      }),
    );
  const newest = fills.length ? Math.max(...fills.map((f) => f.time)) : null;
  const shape = positionShape(positionInfo.positions, prev.totalEquity);
  return {
    ...prev,
    updatedAt: now,
    lastActiveAt: Math.max(prev.lastActiveAt ?? 0, newest ?? 0) || null,
    positionCount: positionInfo.positionCount,
    effectiveLeverage: shape.effectiveLeverage,
    minPositionFraction: shape.minPositionFraction,
    positions: positionInfo.positions.slice(0, 6),
    signals: fills.length ? deriveSignals(fills, positionInfo.positions) : prev.signals,
  };
}

function decimalOrNull(value: number | null): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

async function mirrorToDatabase(address: string, meta: LeadMeta): Promise<void> {
  try {
    await prisma.smartMoney.updateMany({
      where: { address: address.toLowerCase() },
      data: {
        sharpe30d: decimalOrNull(meta.sharpeRatio),
        maxDrawdown30d: decimalOrNull(meta.maxDrawdown30d),
        winRate30d: decimalOrNull(meta.winRate30d),
      },
    });
  } catch (err) {
    // The Redis meta is authoritative for the API; the mirror is best-effort.
    logger.warn({ address, err: (err as Error).message }, 'lead-enrich: DB mirror failed');
  }
}

export interface EnrichmentPlanItem {
  address: string;
  mode: 'full' | 'light';
}

/** Pure scheduling decision so the cadence rules are unit-testable. */
export function planEnrichment(
  candidates: readonly string[],
  metas: ReadonlyMap<string, LeadMeta>,
  now: number,
  opts: { hotRank?: number; maxFull?: number; maxLight?: number } = {},
): EnrichmentPlanItem[] {
  const hotRank = opts.hotRank ?? HOT_RANK;
  // Cap per-tick full enrichment so lead-activity refreshes ~48 wallets/hr
  // (576 per 12h cycle > 2.5x the 216-wallet pool) without saturating 100% of
  // the shared HL background gate and starving kol-positions-warm / rebate-sync.
  const maxFull = opts.maxFull ?? 4;
  const maxLight = opts.maxLight ?? Math.min(6, hotRank);
  const full: EnrichmentPlanItem[] = [];
  const light: EnrichmentPlanItem[] = [];
  candidates.forEach((address, rank) => {
    const meta = metas.get(address);
    const missingBacktest = meta != null && meta.followerSimTrades30d === undefined;
    const missingRwa = meta != null && meta.rwaVolumeSharePct === undefined;
    if (
      !meta ||
      meta.fullAt == null ||
      missingBacktest ||
      missingRwa ||
      now - meta.fullAt > FULL_REFRESH_MS
    ) {
      full.push({ address, mode: 'full' });
    } else if (rank < hotRank && now - meta.updatedAt > LIGHT_REFRESH_MS) {
      light.push({ address, mode: 'light' });
    }
  });
  return [...full.slice(0, maxFull), ...light.slice(0, maxLight)];
}

export async function candidateAddresses(): Promise<string[]> {
  const tierA = KOL_REGISTRY.filter((k) => k.tier === 'A').map((k) => k.address);
  const tierB = KOL_REGISTRY.filter((k) => k.tier === 'B').map((k) => k.address);
  const [followedRows, byPnl, byEquity] = await Promise.all([
    Promise.resolve()
      .then(() =>
        prisma.follow?.findMany?.({
          where: { state: { in: ['active', 'paused'] } },
          select: { smartMoney: { select: { address: true } } },
        }),
      )
      .then((rows) => rows ?? [])
      .catch(() => []),
    prisma.smartMoney.findMany({
      where: {
        isActive: true,
        perpEquity: { gte: MIN_ENRICH_EQUITY_USD, lte: 50_000_000 },
        pnlAllTime: { gt: 0 },
        pnlMonth: { gt: 0 },
        lastSyncedAt: { gte: new Date(Date.now() - 72 * 3_600_000) },
      },
      orderBy: { pnlMonth: 'desc' },
      take: CANDIDATE_POOL,
      select: { address: true },
    }),
    prisma.smartMoney.findMany({
      where: {
        isActive: true,
        perpEquity: { gte: MIN_ENRICH_EQUITY_USD, lte: 5_000_000 },
        pnlAllTime: { gt: 0 },
        pnlMonth: { gt: 0 },
        volumeWeek: { gt: 100_000 },
        lastSyncedAt: { gte: new Date(Date.now() - 72 * 3_600_000) },
      },
      orderBy: { pnlWeek: 'desc' },
      take: 40,
      select: { address: true },
    }),
  ]);
  const followed = followedRows
    .map((r) => r.smartMoney?.address)
    .filter((a): a is string => typeof a === 'string' && a.length > 0);
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const address of [
    ...followed,
    ...tierA,
    ...byEquity.map((r) => r.address),
    ...byPnl.map((r) => r.address),
    ...tierB,
  ]) {
    const lower = address.toLowerCase();
    if (seen.has(lower) || getKolEntry(lower)?.isInstitutionalMm) continue;
    seen.add(lower);
    ordered.push(lower);
  }
  return ordered;
}

let enrichmentInflight: Promise<{
  acted: boolean;
  full: number;
  light: number;
  failed: number;
}> | null = null;

export async function runLeadActivityEnrichment(
  opts: { maxFull?: number; deadlineMs?: number } = {},
): Promise<{ acted: boolean; full: number; light: number; failed: number }> {
  if (enrichmentInflight) return enrichmentInflight;
  enrichmentInflight = (async () => {
    const started = Date.now();
    // Bound each 5-min enrichment tick to 90s so the background HL gate stays
    // responsive for kol-positions-warm, fill-sync, rebate-sync, and specialty-metrics.
    const deadlineMs = opts.deadlineMs ?? 90_000;
    const candidates = await candidateAddresses();
    const metas = await readLeadMetas(candidates);
    const plan = planEnrichment(candidates, metas, started, { maxFull: opts.maxFull });
    let full = 0;
    let light = 0;
    let failed = 0;
    for (const item of plan) {
      if (Date.now() - started > deadlineMs) break;
      const now = Date.now();
      try {
        const prev = metas.get(item.address);
        const meta =
          item.mode === 'light' && prev
            ? await lightEnrich(item.address, prev, now)
            : await fullEnrich(item.address, now);
        await writeLeadMeta(item.address, meta);
        if (item.mode === 'full') {
          await mirrorToDatabase(item.address, meta);
          full += 1;
        } else {
          light += 1;
        }
      } catch (err) {
        failed += 1;
        logger.warn(
          { address: item.address, mode: item.mode, err: (err as Error).message },
          'lead-enrich: wallet failed; prior meta preserved',
        );
      }
    }
    logger.info(
      { candidates: candidates.length, planned: plan.length, full, light, failed },
      'lead-enrich: batch complete',
    );
    return { acted: full + light > 0, full, light, failed };
  })().finally(() => {
    enrichmentInflight = null;
  });
  return enrichmentInflight;
}

let startupWarmInflight = false;

/**
 * Fire-and-forget startup hydration for all 9 Tier-A KOLs + top 25 curated
 * steady-alpha wallets so cold boots never show `sharpeRatio: null` on the
 * top screen. Guarded against overlapping with itself.
 */
export async function warmLeadActivityOnStartup(): Promise<void> {
  if (startupWarmInflight) return;
  startupWarmInflight = true;
  try {
    await runLeadActivityEnrichment({ maxFull: 45, deadlineMs: 180_000 });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'lead-enrich: startup warm failed');
  } finally {
    startupWarmInflight = false;
  }
}
