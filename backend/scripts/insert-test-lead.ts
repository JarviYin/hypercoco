/**
 * Insert (or upsert) a SmartMoney row for a manually-chosen test lead wallet.
 *
 * Why: Phase 0 of the copy-trade MVP needs a known Lead address that
 * copy-engine will recognize. Real leads come from `lead-sync.ts` pulling
 * HyperTracker, but for the founder-controlled end-to-end test we want a
 * specific wallet — typically the founder's secondary wallet — to bypass
 * cohort filtering and live without affecting real-traffic ranks.
 *
 * Run:
 *   npx tsx scripts/insert-test-lead.ts 0xYourSecondWalletAddress [name]
 *
 * The address is normalized to lowercase. If a row already exists it's
 * updated in-place (idempotent), so safe to re-run. The script never
 * touches Follow rows — create those via hypercoco.com/follows once this
 * lead is in the table.
 */

import { prisma } from '../src/lib/db.js';

const EVM_ADDR_RE = /^0x[a-fA-F0-9]{40}$/;
const TEST_RANK_SENTINEL = 999999; // way past real HyperTracker top-N, so it won't pollute UI sorts
const TEST_COHORT = 'test'; // grep-able marker — also enables future filtering

async function main(): Promise<void> {
  const [, , rawAddr, rawName] = process.argv;
  if (!rawAddr) {
    console.error('Usage: npx tsx scripts/insert-test-lead.ts <0xAddress> [name]');
    process.exit(1);
  }
  if (!EVM_ADDR_RE.test(rawAddr)) {
    console.error(`Invalid EVM address: ${rawAddr}`);
    process.exit(1);
  }
  const address = rawAddr.toLowerCase();
  void rawName; // SmartMoney has no label column; kept for CLI compatibility.

  const now = new Date();
  const common = {
    source: 'manual',
    cohort: TEST_COHORT,
    htRank: TEST_RANK_SENTINEL,
    isActive: true,
    lastSyncedAt: now,
  } as const;

  const row = await prisma.smartMoney.upsert({
    where: { address },
    create: { address, ...common },
    update: common,
  });

  // Helpful follow-up: tell the user the row ID and a one-liner to find their
  // own User.id so they can wire up a Follow row via UI or psql.
  console.log('\n✅ SmartMoney row ready');
  console.log(`   id         ${row.id}`);
  console.log(`   address    ${row.address}`);
  console.log(`   source     ${row.source}`);
  console.log(`   cohort     ${row.cohort}`);
  console.log(`   htRank     ${row.htRank}`);
  console.log(`   lastSync   ${row.lastSyncedAt?.toISOString()}`);
  console.log('\nNext step:');
  console.log(`  Open hypercoco.com/follows, paste lead address ${row.address},`);
  console.log('  set notionalRatio=0.05, maxLeverage=3, stopLoss=0.03, tp=0.05.');
  console.log('  (Or run a direct INSERT into Follow with the IDs above.)');
}

main()
  .catch((err) => {
    console.error('insert-test-lead failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
