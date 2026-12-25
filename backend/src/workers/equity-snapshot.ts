import { getAccountSummary } from '../hyperliquid/account.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';

/**
 * Per-user equity snapshot — powers Active Funded Trader (AFT) counts, the
 * funded-threshold milestone, and cohort retention curves. Runs a few times a
 * day; each tick writes one UserEquitySnapshot per onboarded user and stamps
 * User.fundedAt the first time their equity crosses the threshold.
 *
 * Uses totalEquity (unified view) — for users holding collateral in spot/vault,
 * perp.accountValue reads 0 while totalEquity reflects the real balance.
 */
const FUNDED_THRESHOLD_USD = 100;

export async function runEquitySnapshot(): Promise<{ users: number; newlyFunded: number }> {
  const users = await prisma.user.findMany({
    where: { agentAddress: { not: null } },
    select: { id: true, address: true, fundedAt: true },
  });

  let newlyFunded = 0;
  for (const u of users) {
    try {
      const summary = await getAccountSummary(u.address, undefined, {
        traffic: 'background',
        lightweight: true,
      });
      const totalEquity = Number(summary.totalEquity) || 0;
      const spotUsdc = Math.max(0, Number(summary.spot?.usdcBalance ?? 0) || 0);
      // Avoid unified-margin USDC double-counting: summary.totalEquity already
      // includes spot USDC, so record non-spot equity in perpEquityUsd such that
      // perpEquityUsd + spotEquityUsd === totalEquity.
      const rawPerpAccountValue = Number(summary.perp?.accountValue ?? Number.NaN);
      const perpEquity =
        totalEquity > 0
          ? Math.max(0, totalEquity - spotUsdc)
          : Number.isFinite(rawPerpAccountValue)
            ? Math.max(0, rawPerpAccountValue)
            : 0;

      await prisma.userEquitySnapshot.create({
        data: {
          userId: u.id,
          perpEquityUsd: perpEquity.toFixed(4),
          spotEquityUsd: spotUsdc.toFixed(4),
        },
      });

      if (!u.fundedAt && totalEquity >= FUNDED_THRESHOLD_USD) {
        await prisma.user.update({ where: { id: u.id }, data: { fundedAt: new Date() } });
        newlyFunded++;
      }
    } catch (err) {
      logger.warn(
        { user: u.address, err: (err as Error).message },
        'equity-snapshot: user failed (continuing)',
      );
    }
  }

  logger.info({ users: users.length, newlyFunded }, 'equity-snapshot: done');
  return { users: users.length, newlyFunded };
}
