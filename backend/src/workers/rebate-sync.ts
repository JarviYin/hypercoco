import type { Prisma } from '@prisma/client';
import { HlAccountClient } from '../hyperliquid/account-client.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { fetchAllFills } from './fill-sync.js';
import { attributedFees, rebateForFill } from './rebate-attribution.js';

/** Use confirmed order ownership and the immutable fee policy, never the current discount. */
export async function runRebateSync(): Promise<{ referees: number; created: number }> {
  const client = new HlAccountClient();
  const referees = await prisma.user.findMany({
    where: { referredBy: { not: null } },
    select: { id: true, address: true, referredBy: true, referredAt: true },
  });

  let created = 0;
  for (const r of referees) {
    const referrer = r.referredBy;
    if (!referrer) continue;
    try {
      const last = await prisma.rebate.findFirst({
        where: { refereeAddress: r.address },
        orderBy: { filledAt: 'desc' },
        select: { filledAt: true },
      });
      const referredFloor = r.referredAt ? r.referredAt.getTime() : 0;
      // Revisit recent fills when the exchange receipt arrived after the first scan.
      const startTime = Math.max(referredFloor, last ? last.filledAt.getTime() - 86_400_000 : 0);

      const fills = await fetchAllFills(client, r.address as `0x${string}`, startTime);

      const policies = await attributedFees(r.id, referrer, new Date(referredFloor), fills);
      const rows: Prisma.RebateCreateManyInput[] = [];
      for (const f of fills) {
        const builderFee = Number(f.builderFee ?? 0);
        if (!Number.isFinite(builderFee) || builderFee <= 0) continue;
        const policy = f.oid ? policies.get(f.oid) : undefined;
        if (!policy || !f.builderFee || f.time < referredFloor) continue;
        rows.push({
          referrerAddress: referrer,
          refereeAddress: r.address,
          fillTid: String(f.tid),
          coin: f.coin,
          builderFeeUsd: f.builderFee,
          rebateUsd: rebateForFill(f.builderFee, policy),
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
