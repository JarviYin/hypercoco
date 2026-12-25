import type { PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { classify } from './cohort.js';
import { fetchHlStatsTopWallets } from './hl-stats-source.js';
import { type GetPerpLeaderboardOptions, HyperTrackerClient } from './leaderboard-client.js';

export interface SyncOptions extends GetPerpLeaderboardOptions {
  client?: HyperTrackerClient;
  prisma?: PrismaClient;
}

export interface SyncResult {
  fetched: number;
  upserted: number;
  durationMs: number;
}

/**
 * Pull the HyperTracker perp PnL leaderboard and upsert into SmartMoney table.
 * Each wallet is classified into a PnL cohort slug for downstream filtering.
 */
export async function syncLeaderboardToDb(opts: SyncOptions = {}): Promise<SyncResult> {
  const started = Date.now();
  const client = opts.client ?? new HyperTrackerClient();
  const db = opts.prisma ?? defaultPrisma;

  const limit = opts.limit ?? 100;
  const orderBy = opts.orderBy ?? 'pnlAllTime';
  const offset = opts.offset ?? 0;

  logger.info({ limit, orderBy, offset }, 'leaderboard sync: fetching from HyperTracker');
  const response = await client.getPerpLeaderboard({ limit, orderBy, offset });

  const now = new Date();
  let upserted = 0;

  for (const entry of response.data) {
    const { pnlCohort } = classify({
      perpEquity: entry.perpEquity,
      pnlAllTime: entry.pnlAllTime,
    });

    await db.smartMoney.upsert({
      where: { address: entry.address.toLowerCase() },
      create: {
        address: entry.address.toLowerCase(),
        source: 'hypertracker',
        htRank: entry.rank,
        cohort: pnlCohort.slug,
        walletAgeAt: parseIso(entry.age),
        perpEquity: entry.perpEquity,
        openValue: entry.openValue,
        bias: entry.bias ?? null,
        pnlDay: entry.pnlDay,
        pnlWeek: entry.pnlWeek,
        pnlMonth: entry.pnlMonth,
        pnlAllTime: entry.pnlAllTime,
        volumeDay: entry.volumeDay,
        volumeWeek: entry.volumeWeek,
        volumeMonth: entry.volumeMonth,
        volumeAllTime: entry.volumeAllTime,
        pnlPercentAllTime: entry.pnlPercentAllTime,
        lastSyncedAt: now,
      },
      update: {
        source: 'hypertracker',
        htRank: entry.rank,
        cohort: pnlCohort.slug,
        walletAgeAt: parseIso(entry.age),
        perpEquity: entry.perpEquity,
        openValue: entry.openValue,
        bias: entry.bias ?? null,
        pnlDay: entry.pnlDay,
        pnlWeek: entry.pnlWeek,
        pnlMonth: entry.pnlMonth,
        pnlAllTime: entry.pnlAllTime,
        volumeDay: entry.volumeDay,
        volumeWeek: entry.volumeWeek,
        volumeMonth: entry.volumeMonth,
        volumeAllTime: entry.volumeAllTime,
        pnlPercentAllTime: entry.pnlPercentAllTime,
        isActive: true,
        lastSyncedAt: now,
      },
    });
    upserted++;
  }

  const durationMs = Date.now() - started;
  logger.info(
    { fetched: response.data.length, upserted, totalCount: response.totalCount, durationMs },
    'leaderboard sync: done',
  );

  return { fetched: response.data.length, upserted, durationMs };
}

/**
 * Fallback sync: pull Hyperliquid's own public leaderboard and upsert the top
 * wallets. Used when HyperTracker is rate-limited or down. Writes
 * source='hl-stats'; deliberately does NOT overwrite the richer
 * HyperTracker-only fields (htRank/bias/openValue/walletAge) on update, so a
 * wallet previously enriched by HyperTracker keeps those values and only its
 * volatile numbers (equity/pnl/volume) get refreshed.
 */
export async function syncLeaderboardFromHlStats(
  opts: { limit?: number; prisma?: PrismaClient } = {},
): Promise<SyncResult> {
  const started = Date.now();
  const db = opts.prisma ?? defaultPrisma;
  const limit = opts.limit ?? 100;

  logger.info({ limit }, 'leaderboard sync: fetching from HL stats-data (fallback)');
  const wallets = await fetchHlStatsTopWallets(limit);

  const now = new Date();
  let upserted = 0;

  for (const w of wallets) {
    const { pnlCohort } = classify({ perpEquity: w.perpEquity, pnlAllTime: w.pnlAllTime });
    const common = {
      source: 'hl-stats',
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
    try {
      await db.smartMoney.upsert({
        where: { address: w.address },
        create: { address: w.address, ...common },
        update: common,
      });
      upserted++;
    } catch (err) {
      // One malformed wallet (e.g. an out-of-range numeric) must not abort
      // the whole batch — skip it and keep going.
      logger.warn(
        { address: w.address, err: (err as Error).message },
        'hl-stats: skipped wallet (upsert failed)',
      );
    }
  }

  const durationMs = Date.now() - started;
  logger.info(
    { fetched: wallets.length, upserted, durationMs },
    'leaderboard sync: HL stats-data done',
  );

  return { fetched: wallets.length, upserted, durationMs };
}

function parseIso(input: string | null | undefined): Date | null {
  if (!input) return null;
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}
