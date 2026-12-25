/**
 * Run exactly ONE copy-engine tick, then exit.
 *
 * Why: the engine is normally driven by the in-process scheduler every
 * COPY_ENGINE_INTERVAL_SECONDS (45s). For the founder-driven end-to-end test
 * that 45s cadence makes each iteration slow and non-deterministic. This gives
 * a deterministic, seconds-level single tick.
 *
 * NOTE: the FIRST tick after a restart only SEEDS the lead baseline (no fire) —
 * by design (we must not copy stale pre-existing exposure). Test loop:
 *   1. railway run npx tsx scripts/run-copy-tick.ts   # seeds baseline
 *   2. open / close the lead position on app.hyperliquid.xyz
 *   3. railway run npx tsx scripts/run-copy-tick.ts   # mirrors the change
 *   4. railway run npx tsx scripts/verify-copy-trade.ts --follower 0x.. --lead 0x..
 *
 * The engine holds a Redis single-flight lock, so if the deployed scheduler is
 * mid-tick this run logs "tick skipped — another tick holds the lock" and does
 * nothing; just re-run, or set ENABLE_SCHEDULER=false during the test for full
 * determinism.
 *
 * MUST run via `railway run` so prod env (builder fee bps etc.) is injected — a
 * bare `tsx` would fail env validation against the local .env.
 */

import { runCopyEngine } from '../src/follows/copy-engine.js';
import { prisma } from '../src/lib/db.js';
import { redis } from '../src/lib/redis.js';

async function main(): Promise<void> {
  console.log('run-copy-tick: running one copy-engine tick...');
  await runCopyEngine();
  console.log('run-copy-tick: tick complete. Check worker logs / CopyTrade table.');
}

main()
  .catch((err) => {
    console.error('run-copy-tick failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await redis.quit();
  });
