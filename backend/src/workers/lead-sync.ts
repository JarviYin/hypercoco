import { ApiKeyMissingError } from '../hyperliquid/leaderboard-client.js';
import {
  syncLeaderboardFromHlStats,
  syncLeaderboardToDb,
} from '../hyperliquid/leaderboard-sync.js';
import { syncLeadUniverse } from '../leads/universe-sync.js';
import { logger } from '../lib/logger.js';

/**
 * Refresh the smart-money leaderboard. Strategy:
 *   1. HyperTracker (primary, richer fields but FREE 100 req/day cap)
 *   2. on any HyperTracker failure → HL stats-data (free, no quota, sparser)
 *
 * Never throws: if both sources fail the cached SmartMoney rows simply stay
 * at the last good sync, and the frontend's freshness badge surfaces the
 * staleness. Throwing here only produced a scary "scheduler: job failed".
 */
export async function runLeadSync(): Promise<void> {
  // v2.0: ALWAYS widen the universe (steady compounders + verified KOLs) from
  // Hyperliquid's own public data, independent of the HyperTracker quota. It
  // never overwrites HyperTracker-only fields and never throws.
  let universeOk = false;
  try {
    await syncLeadUniverse();
    universeOk = true;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'lead-sync worker: universe widening failed');
  }
  try {
    const result = await syncLeaderboardToDb({ limit: 100 });
    logger.info({ ...result, source: 'hypertracker' }, 'lead-sync worker: success');
    return;
  } catch (err) {
    if (err instanceof ApiKeyMissingError) {
      logger.warn(
        { err: err.message },
        'lead-sync worker: HyperTracker skipped (no API key) — trying HL stats-data',
      );
    } else {
      logger.warn(
        { err: (err as Error).message },
        'lead-sync worker: HyperTracker failed — falling back to HL stats-data',
      );
    }
  }

  // The universe sync already refreshed the top-100 all-time wallets from the
  // same HL stats-data payload; do not download the 15MB board twice.
  if (universeOk) return;

  try {
    const result = await syncLeaderboardFromHlStats({ limit: 100 });
    logger.info({ ...result, source: 'hl-stats' }, 'lead-sync worker: success (fallback)');
  } catch (fallbackErr) {
    logger.error(
      { err: (fallbackErr as Error).message },
      'lead-sync worker: both HyperTracker and HL stats-data failed — board stays at last good sync',
    );
  }
}
