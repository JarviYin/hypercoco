import { getAccountSummary, getPortfolio } from '../hyperliquid/account.js';
import { classify } from '../hyperliquid/cohort.js';
import { type HlStatsWallet, fetchHlStatsUniverse } from '../hyperliquid/hl-stats-source.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { VERIFIED_KOL_WALLETS } from './kol-registry.js';
import { writeDisplayNames } from './lead-meta.js';
import type { PortfolioPeriods } from './steady-alpha.js';

/**
 * Lead universe sync. The legacy sync keeps only the top 100 wallets by
 * all-time PnL, which starves active mid-size compounders and every KOL that is
 * not an all-time whale. This keeps three pools:
 *   1. top all-time PnL        (legacy behaviour, trust anchor)
 *   2. steady compounders      (active, green on 1W + 1M, size-neutral by ROI)
 *   3. verified KOL registry   (always ingested, hydrated live if hidden)
 */

const TOP_PNL = 100;
const COMPOUNDER_POOL = 120;
const KOL_REHYDRATE_MS = 6 * 3_600_000;

export interface UniverseSelection {
  topPnl: HlStatsWallet[];
  compounders: HlStatsWallet[];
  kols: HlStatsWallet[];
  union: HlStatsWallet[];
}

export function selectUniverse(
  wallets: readonly HlStatsWallet[],
  kolAddresses: readonly string[] = VERIFIED_KOL_WALLETS,
): UniverseSelection {
  const topPnl = [...wallets].sort((a, b) => b.pnlAllTime - a.pnlAllTime).slice(0, TOP_PNL);
  const compounders = wallets
    .filter(
      (w) =>
        w.perpEquity >= 10_000 &&
        w.perpEquity <= 15_000_000 &&
        w.pnlMonth > 0 &&
        w.pnlWeek > 0 &&
        w.volumeWeek > 50_000 &&
        w.volumeMonth >= 250_000 &&
        w.roiMonth > 0 &&
        w.roiMonth < 20,
    )
    .sort((a, b) => b.roiMonth - a.roiMonth)
    .slice(0, COMPOUNDER_POOL);
  const kolSet = new Set(kolAddresses.map((a) => a.toLowerCase()));
  const kols = wallets.filter((w) => kolSet.has(w.address));
  const byAddress = new Map<string, HlStatsWallet>();
  for (const w of [...topPnl, ...compounders, ...kols]) byAddress.set(w.address, w);
  return { topPnl, compounders, kols, union: [...byAddress.values()] };
}

function hasWindow(periods: PortfolioPeriods, name: string) {
  return periods.find((entry) => entry[0] === name)?.[1];
}

function windowPnl(periods: PortfolioPeriods, name: string): number {
  const history = hasWindow(periods, name)?.pnlHistory;
  if (!history?.length) return 0;
  const last = Number(history[history.length - 1]?.[1]);
  const first = Number(history[0]?.[1]);
  if (name === 'allTime') return Number.isFinite(last) ? last : 0;
  return Number.isFinite(last) && Number.isFinite(first) ? last - first : 0;
}

function windowVolume(periods: PortfolioPeriods, name: string): number {
  const v = Number(hasWindow(periods, name)?.vlm);
  return Number.isFinite(v) ? v : 0;
}

type UpsertData = {
  cohort: string;
  perpEquity: number;
  pnlDay: number;
  pnlWeek: number;
  pnlMonth: number;
  pnlAllTime: number;
  volumeDay: number;
  volumeWeek: number;
  volumeMonth: number;
  volumeAllTime: number;
  pnlPercentAllTime: number;
  isActive: true;
  lastSyncedAt: Date;
};

function upsertData(w: HlStatsWallet, now: Date): UpsertData {
  const { pnlCohort } = classify({ perpEquity: w.perpEquity, pnlAllTime: w.pnlAllTime });
  return {
    cohort: pnlCohort.slug,
    perpEquity: w.perpEquity,
    pnlDay: w.pnlDay,
    pnlWeek: w.pnlWeek,
    pnlMonth: w.pnlMonth,
    pnlAllTime: w.pnlAllTime,
    volumeDay: w.volumeDay,
    volumeWeek: w.volumeWeek,
    volumeMonth: w.volumeMonth,
    volumeAllTime: w.volumeAllTime,
    pnlPercentAllTime: w.pnlPercentAllTime,
    isActive: true,
    lastSyncedAt: now,
  };
}

/** A registry KOL or actively followed lead missing from the public leaderboard. */
async function hydrateLeadFromHl(
  address: string,
  now: Date,
  source: 'kol-registry' | 'followed-lead' = 'kol-registry',
) {
  // Coalesce `portfolio` across summary + periods via `withHlReadCache` and
  // skip unused vault/userAbstraction endpoints (saves 60 HL weight per lead).
  const [summary, portfolio] = await Promise.all([
    getAccountSummary(address, undefined, {
      traffic: 'background',
      lightweight: true,
      includePortfolio: true,
    }),
    getPortfolio(address, undefined, { traffic: 'background' }),
  ]);
  const periods = portfolio as unknown as PortfolioPeriods;
  const pnlAllTime = windowPnl(periods, 'allTime');
  const volumeAllTime = windowVolume(periods, 'allTime');
  const wallet: HlStatsWallet = {
    address,
    perpEquity: summary.totalEquity,
    pnlDay: windowPnl(periods, 'day'),
    pnlWeek: windowPnl(periods, 'week'),
    pnlMonth: windowPnl(periods, 'month'),
    pnlAllTime,
    volumeDay: windowVolume(periods, 'day'),
    volumeWeek: windowVolume(periods, 'week'),
    volumeMonth: windowVolume(periods, 'month'),
    volumeAllTime,
    pnlPercentAllTime: 0,
    roiDay: 0,
    roiWeek: 0,
    roiMonth: 0,
    displayName: null,
  };
  const data = upsertData(wallet, now);
  await prisma.smartMoney.upsert({
    where: { address },
    create: { address, source, ...data },
    update: data,
  });
}

const FOLLOWED_REHYDRATE_MS = 60 * 60_000;

export async function syncLeadUniverse(): Promise<{
  universe: number;
  upserted: number;
  hydratedKols: number;
}> {
  const [wallets, followedRows] = await Promise.all([
    fetchHlStatsUniverse(),
    Promise.resolve()
      .then(() =>
        prisma.follow?.findMany?.({
          where: { state: { in: ['active', 'paused'] } },
          select: { smartMoney: { select: { address: true } } },
        }),
      )
      .then((rows) => rows ?? [])
      .catch(() => []),
  ]);
  const followedAddresses = [
    ...new Set(
      followedRows
        .map((r) => r.smartMoney?.address?.toLowerCase())
        .filter((a): a is string => typeof a === 'string' && a.length > 0),
    ),
  ];
  const priorityAddresses = [...new Set([...VERIFIED_KOL_WALLETS, ...followedAddresses])];
  const selection = selectUniverse(wallets, priorityAddresses);
  const now = new Date();
  let upserted = 0;
  const names = new Map<string, string>();
  for (const w of selection.union) {
    if (w.displayName) names.set(w.address, w.displayName);
    try {
      const data = upsertData(w, now);
      await prisma.smartMoney.upsert({
        where: { address: w.address },
        create: { address: w.address, source: 'hl-stats', ...data },
        update: data,
      });
      upserted += 1;
    } catch (err) {
      logger.warn(
        { address: w.address, err: (err as Error).message },
        'lead-universe: skipped wallet (upsert failed)',
      );
    }
  }
  await writeDisplayNames(names);

  const present = new Set(selection.union.map((w) => w.address.toLowerCase()));
  const followedSet = new Set(followedAddresses);
  const missing = priorityAddresses.filter((address) => !present.has(address.toLowerCase()));
  let hydratedKols = 0;
  if (missing.length > 0) {
    const existing = await prisma.smartMoney.findMany({
      where: { address: { in: [...missing] } },
      select: { address: true, lastSyncedAt: true },
    });
    const freshAt = new Map(
      existing.map((r) => [r.address.toLowerCase(), r.lastSyncedAt?.getTime() ?? 0]),
    );
    for (const address of missing) {
      const lower = address.toLowerCase();
      const isFollowed = followedSet.has(lower);
      const maxAgeMs = isFollowed ? FOLLOWED_REHYDRATE_MS : KOL_REHYDRATE_MS;
      if (Date.now() - (freshAt.get(lower) ?? 0) < maxAgeMs) continue;
      try {
        await hydrateLeadFromHl(lower, now, isFollowed ? 'followed-lead' : 'kol-registry');
        hydratedKols += 1;
      } catch (err) {
        logger.warn(
          { address: lower, isFollowed, err: (err as Error).message },
          'lead-universe: lead hydrate failed; will retry next sync',
        );
      }
    }
  }
  logger.info(
    {
      scanned: wallets.length,
      topPnl: selection.topPnl.length,
      compounders: selection.compounders.length,
      kolsInStats: selection.kols.length,
      followedAddresses: followedAddresses.length,
      hydratedKols,
      upserted,
    },
    'lead-universe: sync complete',
  );
  return { universe: selection.union.length, upserted, hydratedKols };
}
