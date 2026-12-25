import type { Prisma } from '@prisma/client';
import { getFillsByTimeWindow, getPositions } from '../hyperliquid/account.js';
import { classify } from '../hyperliquid/cohort.js';
import { fetchHlStatsCandidateWallets } from '../hyperliquid/hl-stats-source.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { computeSpecialtyMetrics, scoreSpecialtyGroup } from '../specialists/metrics.js';

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
const SPECIALTY_FRESHNESS_MS = 24 * 60 * 60 * 1000;
// Historical fill pages are expensive (up to ~120 REST weight each). Process
// one wallet per tick through the background budget instead of a 25-wallet
// burst that can starve Telegram and live execution reads on the shared IP.
const DEFAULT_BATCH_SIZE = 1;

export async function runSpecialtyCandidateSync(limit = 500): Promise<void> {
  const wallets = await fetchHlStatsCandidateWallets(limit);
  const now = new Date();
  for (const wallet of wallets) {
    const { pnlCohort } = classify({
      perpEquity: wallet.perpEquity,
      pnlAllTime: wallet.pnlAllTime,
    });
    const common = {
      source: 'hl-stats-candidate',
      cohort: pnlCohort.slug,
      perpEquity: wallet.perpEquity,
      pnlDay: wallet.pnlDay,
      pnlWeek: wallet.pnlWeek,
      pnlMonth: wallet.pnlMonth,
      pnlAllTime: wallet.pnlAllTime,
      volumeDay: wallet.volumeDay,
      volumeWeek: wallet.volumeWeek,
      volumeMonth: wallet.volumeMonth,
      volumeAllTime: wallet.volumeAllTime,
      pnlPercentAllTime: wallet.pnlPercentAllTime,
      isActive: true,
      lastSyncedAt: now,
    };
    await prisma.smartMoney.upsert({
      where: { address: wallet.address },
      create: { address: wallet.address, ...common },
      update: common,
    });
  }
  logger.info({ candidates: wallets.length }, 'specialty candidates: synchronized');
}

function decimalOrNull(value: number | null): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

export async function runSpecialtyMetricsSync(
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<{ processed: number; acted: boolean }> {
  if (!env.SPECIALTY_METRICS_ENABLED) {
    logger.info('specialty-metrics: disabled (SPECIALTY_METRICS_ENABLED=false), skipping');
    return { processed: 0, acted: false };
  }
  const cutoff = new Date(Date.now() - SPECIALTY_FRESHNESS_MS);
  // Prioritize unsynced wallets (`specialtiesSyncedAt: null`, including manual
  // `/api/leads/watch` entries) first — PostgreSQL `ORDER BY ... ASC` defaults
  // to NULLS LAST, which previously starved unsynced wallets indefinitely.
  const unsynced = await prisma.smartMoney.findMany({
    where: { isActive: true, specialtiesSyncedAt: null },
    orderBy: [{ pnlMonth: 'desc' }],
    take: batchSize,
    select: { id: true, address: true },
  });
  const remaining = Math.max(0, batchSize - unsynced.length);
  const stale =
    remaining > 0
      ? await prisma.smartMoney.findMany({
          where: { isActive: true, specialtiesSyncedAt: { lt: cutoff } },
          orderBy: [{ specialtiesSyncedAt: 'asc' }, { pnlMonth: 'desc' }],
          take: remaining,
          select: { id: true, address: true },
        })
      : [];
  const leads = [...unsynced, ...stale];

  for (const lead of leads) {
    try {
      const requestedStartTime = Date.now() - NINETY_DAYS_MS;
      const [fillWindow, positions] = await Promise.all([
        getFillsByTimeWindow(lead.address, requestedStartTime, undefined, {
          traffic: 'background',
        }),
        getPositions(lead.address, undefined, { strictStock: true, traffic: 'background' }),
      ]);
      const syncedAt = new Date();
      const metrics = computeSpecialtyMetrics({
        fills: fillWindow.fills,
        positions,
        partialSample: !fillWindow.fullWindow,
        positionSnapshotAt: syncedAt,
        fillWindow,
      });
      for (const metric of metrics) {
        const data = {
          catalogVersion: metric.catalogVersion,
          status: metric.status,
          metricVersion: metric.metricVersion,
          scoreStatus: metric.scoreStatus,
          score: metric.score,
          confidence: metric.confidence,
          realizedPnl90d: metric.realizedPnl90d,
          netRealizedPnl90d: metric.netRealizedPnl90d,
          fees90d: metric.fees90d,
          grossProfit90d: metric.grossProfit90d,
          grossLoss90d: metric.grossLoss90d,
          profitFactor: decimalOrNull(metric.profitFactor),
          winRate90d: metric.winRate90d,
          payoffRatio90d: decimalOrNull(metric.payoffRatio90d),
          maxDrawdownUsd90d: metric.maxDrawdownUsd90d,
          activeDays90d: metric.activeDays90d,
          closedTrades90d: metric.closedTrades90d,
          roundTripTrades90d: metric.roundTripTrades90d,
          avgHoldingMinutes: metric.avgHoldingMinutes,
          avgLeverage: decimalOrNull(metric.avgLeverage),
          longBias90d: decimalOrNull(metric.longBias90d),
          themeVolumeUsd90d: metric.themeVolumeUsd90d,
          themeVolumeShare90d: metric.themeVolumeShare90d,
          weeklyConsistency90d: metric.weeklyConsistency90d,
          sampledFills: metric.sampledFills,
          partialSample: metric.partialSample,
          currentThemePositions: metric.currentThemePositions,
          coverageFrom: metric.coverageFrom,
          coverageTo: metric.coverageTo,
          positionSnapshotAt: metric.positionSnapshotAt,
          sourceMetadata: metric.sourceMetadata as Prisma.InputJsonValue,
          performanceSeries: metric.performanceSeries as Prisma.InputJsonValue,
          assetContributions: metric.assetContributions as Prisma.InputJsonValue,
          recentRoundTrips: metric.recentRoundTrips as unknown as Prisma.InputJsonValue,
          agentDiligence: metric.agentDiligence as Prisma.InputJsonValue,
          lastSyncedAt: syncedAt,
        };
        await prisma.traderSpecialty.upsert({
          where: {
            smartMoneyId_themeKey: { smartMoneyId: lead.id, themeKey: metric.themeKey },
          },
          create: { smartMoneyId: lead.id, themeKey: metric.themeKey, ...data },
          update: data,
        });
      }
      await prisma.smartMoney.update({
        where: { id: lead.id },
        data: { specialtiesSyncedAt: syncedAt },
      });
    } catch (error) {
      logger.warn(
        { address: lead.address, err: (error as Error).message },
        'specialty metrics: wallet sync failed; prior metrics preserved',
      );
    }
  }
  await recomputeAllSpecialtyScores();
  logger.info({ processed: leads.length }, 'specialty metrics: batch complete');
  return { processed: leads.length, acted: leads.length > 0 };
}

async function recomputeAllSpecialtyScores(): Promise<void> {
  const rows = await prisma.traderSpecialty.findMany();
  const byTheme = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = byTheme.get(row.themeKey) ?? [];
    group.push(row);
    byTheme.set(row.themeKey, group);
  }
  for (const group of byTheme.values()) {
    const scored = scoreSpecialtyGroup(
      group.map((row) => ({
        ...row,
        catalogVersion: row.catalogVersion,
        status: row.status as 'qualified' | 'observing' | 'insufficient',
        scoreStatus: row.scoreStatus as 'eligible' | 'observing' | 'insufficient' | 'anomaly',
        metricVersion: row.metricVersion,
        score: row.score,
        confidence: row.confidence,
        realizedPnl90d: Number(row.realizedPnl90d),
        netRealizedPnl90d: Number(row.netRealizedPnl90d),
        fees90d: Number(row.fees90d),
        grossProfit90d: Number(row.grossProfit90d),
        grossLoss90d: Number(row.grossLoss90d),
        profitFactor: row.profitFactor == null ? null : Number(row.profitFactor),
        winRate90d: Number(row.winRate90d),
        payoffRatio90d: row.payoffRatio90d == null ? null : Number(row.payoffRatio90d),
        maxDrawdownUsd90d: Number(row.maxDrawdownUsd90d),
        activeDays90d: row.activeDays90d,
        closedTrades90d: row.closedTrades90d,
        roundTripTrades90d: row.roundTripTrades90d,
        avgHoldingMinutes: row.avgHoldingMinutes,
        avgLeverage: row.avgLeverage == null ? null : Number(row.avgLeverage),
        longBias90d: row.longBias90d == null ? null : Number(row.longBias90d),
        themeVolumeUsd90d: Number(row.themeVolumeUsd90d),
        themeVolumeShare90d: Number(row.themeVolumeShare90d),
        weeklyConsistency90d: Number(row.weeklyConsistency90d),
        sampledFills: row.sampledFills,
        partialSample: row.partialSample,
        coverageFrom: row.coverageFrom,
        coverageTo: row.coverageTo,
        positionSnapshotAt: row.positionSnapshotAt,
        sourceMetadata: row.sourceMetadata as Record<string, unknown>,
        performanceSeries: Array.isArray(row.performanceSeries)
          ? (row.performanceSeries as never[])
          : [],
        assetContributions: Array.isArray(row.assetContributions)
          ? (row.assetContributions as never[])
          : [],
        recentRoundTrips: Array.isArray(row.recentRoundTrips)
          ? (row.recentRoundTrips as never[])
          : [],
        agentDiligence: (row.agentDiligence ?? {}) as Record<string, unknown>,
        currentThemePositions: Array.isArray(row.currentThemePositions)
          ? (row.currentThemePositions as never[])
          : [],
      })),
    );
    for (const row of scored) {
      if (row.score === group.find((candidate) => candidate.id === row.id)?.score) continue;
      await prisma.traderSpecialty.update({ where: { id: row.id }, data: { score: row.score } });
    }
  }
}
