import type { Prisma } from '@prisma/client';
import { HlAccountClient } from '../hyperliquid/account-client.js';
import { getPartnerRebateRate } from '../leads/lead-profiles.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { fetchAllFills } from './fill-sync.js';

/**
 * Referral rebate sync.
 *
 * For every referred user, pull their Hyperliquid fills since the last one we
 * credited and accrue REBATE_RATE of the builder fee they paid to the referrer.
 *
 * Idempotency: Rebate.fillTid is unique, so re-scanning overlapping fills can
 * never double-credit. Cursor: we resume after the latest credited fill, floored
 * at the referral time (fees earned BEFORE the referral don't count).
 *
 * MVP limitation (documented): HL's userFills exposes `builderFee` (the fee paid
 * to whatever builder was on that order) but NOT the builder's address. We
 * attribute all of a referee's builder fees to HyperCoco. This is accurate for
 * users who only trade via HyperCoco; a user who also uses another broker would
 * be over-counted. Payout is MANUAL for now, so the founder reviews the ledger
 * before paying — no funds move automatically on a possibly-inflated number.
 */
export async function runRebateSync(): Promise<{ referees: number; created: number }> {
  const client = new HlAccountClient();
  const referees = await prisma.user.findMany({
    where: { referredBy: { not: null } },
    select: { address: true, referredBy: true, referredAt: true },
  });

  const partnerRateCache = new Map<string, number>();
  let created = 0;
  for (const r of referees) {
    const referrer = r.referredBy;
    if (!referrer) continue;
    try {
      let rebateRate = partnerRateCache.get(referrer.toLowerCase());
      if (rebateRate === undefined) {
        rebateRate = await getPartnerRebateRate(referrer);
        partnerRateCache.set(referrer.toLowerCase(), rebateRate);
      }
      const last = await prisma.rebate.findFirst({
        where: { refereeAddress: r.address },
        orderBy: { filledAt: 'desc' },
        select: { filledAt: true },
      });
      const referredFloor = r.referredAt ? r.referredAt.getTime() : 0;
      // Inclusive resume cursor (was +1ms); the (refereeAddress, fillTid) unique
      // constraint drops the re-pulled boundary fill. Floored at referral time.
      const startTime = Math.max(referredFloor, last ? last.filledAt.getTime() : 0);

      const fills = await fetchAllFills(client, r.address as `0x${string}`, startTime);

      const rows: Prisma.RebateCreateManyInput[] = [];
      for (const f of fills) {
        const builderFee = Number(f.builderFee ?? 0);
        if (!Number.isFinite(builderFee) || builderFee <= 0) continue;
        // Invitees pay a discounted builder fee (see planner resolveBuilderFee),
        // so `builderFee` here is already net of the invitee discount. The
        // referrer is owed their partner rebate % (default 50%) of the NOMINAL fee,
        // so gross back up by 1/(1-discount).
        const nominalFee = builderFee / (1 - env.INVITEE_FEE_DISCOUNT);
        rows.push({
          referrerAddress: referrer,
          refereeAddress: r.address,
          fillTid: String(f.tid),
          coin: f.coin,
          builderFeeUsd: builderFee,
          rebateUsd: nominalFee * rebateRate,
          filledAt: new Date(f.time),
        });
      }
      if (rows.length > 0) {
        // The inclusive cursor intentionally re-pulls the boundary fill.
        // Let PostgreSQL skip only unique-key conflicts in one statement so
        // Prisma does not emit an error for every already-credited rebate.
        // Other database failures still reject the batch and reach the outer
        // catch, preserving the existing per-referee failure isolation.
        const inserted = await prisma.rebate.createMany({ data: rows, skipDuplicates: true });
        created += inserted.count;
      }
    } catch (err) {
      logger.warn(
        { referee: r.address, err: (err as Error).message },
        'rebate-sync: referee failed (continuing)',
      );
    }
  }
  logger.info({ referees: referees.length, created }, 'rebate-sync: done');
  return { referees: referees.length, created };
}
