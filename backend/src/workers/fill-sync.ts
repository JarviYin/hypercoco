import type { Prisma } from '@prisma/client';
import { HlAccountClient } from '../hyperliquid/account-client.js';
import { alertAdmins } from '../lib/admin-alert.js';
import { prisma } from '../lib/db.js';
import { hlUserFillsWeight } from '../lib/hl-request-gate.js';
import { logger } from '../lib/logger.js';
import { withRetry429 } from '../lib/retry.js';

/**
 * Fill ingestion — the keystone of revenue measurement.
 *
 * For each builder-relevant user, pull their Hyperliquid fills since the last
 * one we stored and upsert them. Routed volume = sum(size * price); HyperCoco's
 * gross take = sum(builderFee).
 *
 * Idempotent: `UserFill` is unique per (userId, hlFillTid) — HL fill tids are
 * only unique WITHIN a user's fill stream, so the dedup must be user-scoped.
 * Overlapping rescans never duplicate.
 *
 * Pagination: HL's userFillsByTime caps a response at PAGE_SIZE (2000) fills and
 * does NOT page internally. We loop, advancing an INCLUSIVE time cursor, until a
 * short page — otherwise a heavy trader silently loses every fill past #2000 and
 * builder-fee revenue is undercounted forever.
 *
 * Caveat for volume analytics only: HL exposes `builderFee` (fee to whatever builder
 * was on the order) but not the builder address, so a user who also trades via
 * another broker would over-count. Source is left 'manual'; classification is a
 * later enrichment (join on CopyTrade.copyOid).
 */
export interface HlFill {
  oid?: number;
  cloid?: string | null;
  tid: number;
  coin: string;
  side: string; // 'B' (buy/bid) | 'A' (sell/ask)
  px: string;
  sz: string;
  fee: string;
  builderFee?: string;
  time: number;
}

const PAGE_SIZE = 2000; // HL userFillsByTime hard cap per response
const MAX_PAGES = 50; // safety ceiling: 100k fills / user / run

/**
 * Page through every fill since `startTime` (inclusive). HL returns at most
 * PAGE_SIZE per call with no internal paging, so we re-request with the cursor
 * advanced to the page's max time. The cursor is inclusive (re-pulls the
 * boundary fills); per-user tid dedup drops the duplicates, which also fixes the
 * old +1ms cursor that skipped fills sharing the boundary millisecond.
 */
export async function fetchAllFills(
  client: HlAccountClient,
  user: `0x${string}`,
  startTime: number,
): Promise<HlFill[]> {
  const all: HlFill[] = [];
  let cursor = startTime;
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = (await withRetry429(
      () => client.info.userFillsByTime({ user, startTime: cursor }),
      {
        label: 'fill-sync.userFillsByTime',
        traffic: 'background',
        weight: 20,
        actualWeight: hlUserFillsWeight,
        retryTimeout: true,
      },
    )) as unknown as HlFill[];
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break; // last (partial) page
    const maxTime = batch.reduce((m, f) => Math.max(m, f.time ?? 0), cursor);
    if (maxTime <= cursor) {
      logger.warn(
        { user, cursor },
        'fill-sync: full page but time did not advance (>2000 same-ms fills?) — stopping to avoid a loop',
      );
      break;
    }
    cursor = maxTime; // inclusive — boundary fills re-pulled, dedup skips them
  }
  return all;
}

export async function runFillSync(): Promise<{ users: number; fills: number }> {
  const client = new HlAccountClient();
  // Builder-relevant users: those who can route fee-bearing volume — an agent
  // wallet (went through setup) OR an approved builder fee. Either alone missed
  // users (e.g. builder-approved without a synced agent), skewing sumBuilderFee.
  const users = await prisma.user.findMany({
    where: { OR: [{ agentAddress: { not: null } }, { builderApproved: true }] },
    select: { id: true, address: true, builderApproved: true },
  });

  let stored = 0;
  let builderFeeFills = 0;
  let builderApprovedFills = 0;
  for (const u of users) {
    try {
      const last = await prisma.userFill.findFirst({
        where: { userId: u.id },
        orderBy: { filledAt: 'desc' },
        select: { filledAt: true },
      });
      // Inclusive resume cursor (was +1ms, which skipped same-ms fills). The
      // (userId, hlFillTid) unique constraint drops the re-pulled boundary fill.
      const startTime = last ? last.filledAt.getTime() : 0;

      const fills = await fetchAllFills(client, u.address as `0x${string}`, startTime);

      const rows: Prisma.UserFillCreateManyInput[] = [];
      for (const f of fills) {
        if (f.tid == null || f.time == null) continue; // malformed — skip
        if (f.builderFee != null) builderFeeFills++;
        if (u.builderApproved) builderApprovedFills++;
        rows.push({
          userId: u.id,
          hlFillTid: String(f.tid),
          coin: f.coin,
          side: f.side === 'B' ? 'buy' : 'sell',
          size: f.sz,
          price: f.px,
          fee: f.fee,
          builderFee: f.builderFee != null ? f.builderFee : null,
          source: 'manual',
          filledAt: new Date(f.time),
        });
      }
      if (rows.length > 0) {
        // The inclusive cursor intentionally re-pulls the boundary fills.
        // `skipDuplicates` keeps that idempotency inside one SQL statement,
        // avoiding a Prisma error log for every already-stored row while still
        // surfacing real database failures to the outer catch.
        const inserted = await prisma.userFill.createMany({ data: rows, skipDuplicates: true });
        stored += inserted.count;
      }
    } catch (err) {
      logger.warn(
        { user: u.address, err: (err as Error).message },
        'fill-sync: user failed (continuing)',
      );
    }
  }

  // Silent-zero canary: if builder-approved users traded but NOT ONE fill
  // carried a builderFee, the HL `builderFee` field likely changed/broke — the
  // exact failure that turns revenue dashboards black. Surface it loudly.
  if (builderApprovedFills > 0 && builderFeeFills === 0) {
    logger.error(
      { builderApprovedFills },
      'fill-sync: builder-approved users had fills but ZERO carried builderFee — check HL builderFee field / pipeline',
    );
    // Alert operators (once/day — it re-checks every tick) if builder-approved
    // fills stop carrying a builderFee field.
    await alertAdmins(
      `🔴 *Fill-sync builder fee alert*\nObserved ${builderApprovedFills} fill(s) for builder-approved users, but 0 carried a builderFee field.\nCheck the Hyperliquid fill payload format and fill-sync pipeline.`,
      {
        dedupeKey: `fill-sync-zero-fee:${new Date().toISOString().slice(0, 10)}`,
        dedupeTtlSec: 86400,
      },
    );
  }
  logger.info({ users: users.length, fills: stored, builderFeeFills }, 'fill-sync: done');
  return { users: users.length, fills: stored };
}
