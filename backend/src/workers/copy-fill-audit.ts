import { type CopyFillAuditInput, aggregateCopyExecution } from '../follows/execution-audit.js';
import { HlAccountClient } from '../hyperliquid/account-client.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { withRetry429 } from '../lib/retry.js';
import { recordRuntimeHealth } from '../lib/runtime-health.js';

interface CopyAuditFill {
  oid: number;
  coin?: string;
  dir?: string;
  side?: string;
  px: string;
  sz: string;
  fee: string;
  feeToken: string;
  closedPnl: string;
  time: number;
}

export interface CopyAuditInfoClient {
  userFillsByTime(input: {
    user: `0x${string}`;
    startTime: number;
    endTime?: number;
  }): Promise<CopyAuditFill[]>;
}

// Stop re-polling unresolved rows older than 72h so stale/unmatchable rows
// cannot loop forever every minute.
const AUDIT_WINDOW_MS = 72 * 3_600_000;
// Widen lookback to 24h so follower SL exits firing hours before the lead closes
// still reconcile accurately against the follower's closing fill.
const RECONCILE_WINDOW_BEFORE_MS = 24 * 3_600_000;
const RECONCILE_WINDOW_AFTER_MS = 5 * 60_000;

function matchesReconciledCloseFill(
  fill: CopyAuditFill,
  row: { coin: string; side: string; triggeredAt: Date },
): boolean {
  if (fill.coin && fill.coin !== row.coin) return false;
  const t = row.triggeredAt.getTime();
  if (fill.time < t - RECONCILE_WINDOW_BEFORE_MS || fill.time > t + RECONCILE_WINDOW_AFTER_MS) {
    return false;
  }
  const dir = (fill.dir ?? '').toLowerCase();
  if (dir.includes('close')) {
    if (row.side === 'long' && !dir.includes('long')) return false;
    if (row.side === 'short' && !dir.includes('short')) return false;
    return true;
  }
  // Fallback when `dir` is omitted in mock/minimal fill payloads:
  // closing a long is a sell ('A'), closing a short is a buy ('B'), or has non-zero closedPnl.
  if (fill.side === 'A' && row.side === 'long') return true;
  if (fill.side === 'B' && row.side === 'short') return true;
  return Number(fill.closedPnl) !== 0;
}

/**
 * Select the closest closing fill (and any sibling partial fills of that same
 * closing order) prior to `row.triggeredAt`, falling back to fills within the
 * short post-trigger grace window if none occurred before `triggeredAt`.
 */
function selectClosestReconciledCloseFills(
  fills: readonly CopyAuditFill[],
  row: { coin: string; side: string; triggeredAt: Date },
): CopyAuditFill[] {
  const candidates = fills.filter((fill) => matchesReconciledCloseFill(fill, row));
  if (candidates.length <= 1) return candidates;
  const t = row.triggeredAt.getTime();
  const prior = candidates.filter((fill) => fill.time <= t);
  const pool = prior.length > 0 ? prior : candidates;
  let closest = pool[0] as CopyAuditFill;
  let minDist = Math.abs(t - closest.time);
  for (let i = 1; i < pool.length; i++) {
    const candidate = pool[i] as CopyAuditFill;
    const dist = Math.abs(t - candidate.time);
    if (dist < minDist) {
      closest = candidate;
      minDist = dist;
    }
  }
  if (Number.isFinite(closest.oid) && closest.oid > 0) {
    return candidates.filter((fill) => fill.oid === closest.oid);
  }
  return candidates.filter((fill) => Math.abs(fill.time - closest.time) <= 5_000);
}

/**
 * Read-only exchange reconciliation for successful copy orders (both direct
 * copyOid executions and EXTERNAL_FLAT_RECONCILED SL/manual exits). Attaches
 * authoritative weighted fill price, fee, slippage and realized PnL.
 */
export async function runCopyFillAudit(
  client?: CopyAuditInfoClient,
): Promise<{ inspected: number; reconciled: number; unresolved: number }> {
  const candidates = await prisma.copyTrade.findMany({
    where: {
      orderActionStatus: 'ok',
      fillPrice: null,
      triggeredAt: { gte: new Date(Date.now() - AUDIT_WINDOW_MS) },
      OR: [{ copyOid: { not: null } }, { reasonCode: 'EXTERNAL_FLAT_RECONCILED' }],
    },
    orderBy: { triggeredAt: 'asc' },
    take: 150,
    select: {
      id: true,
      coin: true,
      copyOid: true,
      reasonCode: true,
      expectedPrice: true,
      filledSizeCoin: true,
      side: true,
      triggerType: true,
      triggeredAt: true,
      follow: { select: { user: { select: { address: true } } } },
    },
  });
  if (candidates.length === 0) {
    recordRuntimeHealth('copy-fill-audit', 'healthy');
    return { inspected: 0, reconciled: 0, unresolved: 0 };
  }

  const info = client ?? (new HlAccountClient().info as unknown as CopyAuditInfoClient);
  const byAddress = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const address = candidate.follow.user.address.toLowerCase();
    const rows = byAddress.get(address) ?? [];
    rows.push(candidate);
    byAddress.set(address, rows);
  }

  let reconciled = 0;
  let unresolved = 0;
  let readFailures = 0;
  for (const [address, rows] of byAddress) {
    let fills: CopyAuditFill[];
    try {
      const startTime = Math.max(
        0,
        Math.min(...rows.map((row) => row.triggeredAt.getTime())) - RECONCILE_WINDOW_BEFORE_MS,
      );
      fills = await withRetry429(
        () =>
          info.userFillsByTime({
            user: address as `0x${string}`,
            startTime,
            endTime: Date.now(),
          }),
        { label: 'copy-fill-audit.userFillsByTime' },
      );
    } catch (error) {
      readFailures++;
      unresolved += rows.length;
      logger.warn(
        { address, err: (error as Error).message },
        'copy-fill-audit: exchange fills unavailable',
      );
      continue;
    }

    for (const row of rows) {
      if (
        (row.side !== 'long' && row.side !== 'short') ||
        !['open', 'close', 'modify'].includes(row.triggerType)
      ) {
        unresolved++;
        continue;
      }

      let matchedFills: CopyAuditFill[] = [];
      if (row.copyOid) {
        matchedFills = fills.filter((fill) => String(fill.oid) === row.copyOid);
      } else if (row.reasonCode === 'EXTERNAL_FLAT_RECONCILED') {
        matchedFills = selectClosestReconciledCloseFills(fills, row);
      } else {
        unresolved++;
        continue;
      }

      const matching = matchedFills.map(
        (fill): CopyFillAuditInput => ({
          px: fill.px,
          size: fill.sz,
          fee: fill.fee,
          feeToken: fill.feeToken,
          closedPnl: fill.closedPnl,
          time: fill.time,
        }),
      );
      const audit = aggregateCopyExecution({
        fills: matching,
        expectedPrice: row.expectedPrice == null ? null : Number(row.expectedPrice),
        side: row.side,
        triggerType: row.triggerType as 'open' | 'close' | 'modify',
      });
      if (!audit) {
        unresolved++;
        continue;
      }
      const updated = await prisma.copyTrade.updateMany({
        where: { id: row.id, fillPrice: null },
        data: audit,
      });
      if (updated.count > 0) reconciled++;
    }
  }

  if (readFailures > 0) {
    recordRuntimeHealth(
      'copy-fill-audit',
      'degraded',
      `${readFailures} account fill read(s) failed`,
    );
  } else {
    recordRuntimeHealth('copy-fill-audit', 'healthy');
  }
  logger.info({ inspected: candidates.length, reconciled, unresolved }, 'copy-fill-audit: done');
  return { inspected: candidates.length, reconciled, unresolved };
}
