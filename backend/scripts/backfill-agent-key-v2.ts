/**
 * ONE-TIME backfill: re-encrypt every legacy v1 agent-key blob as v2.
 *
 * Context (security debt fix, 2026-07-01): agent-key at-rest encryption supports
 * a versioned master key (lib/crypto.ts) — v1 derives from JWT_SECRET, v2 from a
 * DEDICATED AGENT_KEY_ENC_SECRET. Until now prod had no AGENT_KEY_ENC_SECRET, so
 * EVERY blob was v1 and a routine JWT_SECRET rotation would break decryptAgentKey
 * for all users (copy + AI Pro orders fail at signing). This script migrates the
 * existing v1 rows to v2 so the signing-key store fully decouples from JWT_SECRET.
 *
 * SAFETY: for each row we decrypt v1 -> plaintext, re-encrypt as v2, then decrypt
 * the NEW blob and assert it round-trips to the EXACT same plaintext BEFORE writing.
 * A row that fails any check is SKIPPED (left as v1), never corrupted. Take a DB
 * backup first anyway (belt + suspenders).
 *
 * RUNBOOK — AGENT_KEY_ENC_SECRET is now fund-relevant (losing it locks users out of
 * trading, though the HL agent model can't withdraw so funds are not stealable).
 *   - Back it up offsite (password manager) BEFORE running this.
 *   - After this backfill completes with 0 remaining v1 rows, JWT_SECRET no longer
 *     decrypts any agent key and MAY be rotated. NEVER delete AGENT_KEY_ENC_SECRET.
 *
 * Run (prod env injected by railway):
 *   railway run npx tsx scripts/backfill-agent-key-v2.ts --dry   # preview, writes nothing
 *   railway run npx tsx scripts/backfill-agent-key-v2.ts         # apply
 */
import { decryptAgentKey, reEncryptIfLegacy } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/db.js';
import { env } from '../src/lib/env.js';

const DRY = process.argv.includes('--dry');

async function main(): Promise<void> {
  const hasSecret = !!env.AGENT_KEY_ENC_SECRET;

  // A real (non-dry) run MUST have the v2 secret. A dry run without it degrades to
  // a read-only COUNT (can't verify the v1->v2 round-trip without the target key).
  if (!DRY && !hasSecret) {
    throw new Error(
      'AGENT_KEY_ENC_SECRET not set — set it on Railway prod first (the v2 target key is derived from it).',
    );
  }

  const rows = await prisma.user.findMany({
    where: { agentKmsKeyId: { startsWith: 'v1:' } },
    select: { address: true, agentKmsKeyId: true },
  });

  console.log(`backfill${DRY ? ' (dry)' : ''}: found ${rows.length} legacy v1 agent-key row(s).`);
  if (rows.length === 0) {
    console.log('nothing to migrate.');
    return;
  }
  if (DRY && !hasSecret) {
    console.log(
      `count-only: AGENT_KEY_ENC_SECRET is unset, so ${rows.length} row(s) would migrate once it is configured. ` +
        'Re-run --dry AFTER setting the secret to verify the v1->v2 round-trip per row.',
    );
    return;
  }

  let migrated = 0;
  let skipped = 0;

  for (const row of rows) {
    const blob = row.agentKmsKeyId as string;
    const addr = row.address;

    // 1) decrypt the v1 blob (with JWT_SECRET-derived key).
    let plaintextV1: string;
    try {
      plaintextV1 = decryptAgentKey(blob);
    } catch (e) {
      console.error(`  SKIP ${addr}: v1 decrypt failed — ${(e as Error).message}`);
      skipped++;
      continue;
    }

    // 2) re-encrypt as v2 (with AGENT_KEY_ENC_SECRET-derived key).
    const v2blob = reEncryptIfLegacy(blob);
    if (!v2blob.startsWith('v2:')) {
      console.error(`  SKIP ${addr}: re-encrypt did not produce a v2 blob (got "${v2blob.slice(0, 3)}").`);
      skipped++;
      continue;
    }

    // 3) round-trip guard — the NEW blob MUST decrypt to the SAME secret, else abort this row.
    let plaintextV2: string;
    try {
      plaintextV2 = decryptAgentKey(v2blob);
    } catch (e) {
      console.error(`  SKIP ${addr}: v2 blob failed to decrypt — ${(e as Error).message}`);
      skipped++;
      continue;
    }
    if (plaintextV2 !== plaintextV1) {
      console.error(`  ABORT ${addr}: v2 round-trip MISMATCH — refusing to write.`);
      skipped++;
      continue;
    }

    if (DRY) {
      console.log(`  [dry] would migrate ${addr}: v1 -> v2 (round-trip verified).`);
      migrated++;
      continue;
    }

    await prisma.user.update({
      where: { address: addr },
      data: { agentKmsKeyId: v2blob },
    });
    console.log(`  migrated ${addr}: v1 -> v2.`);
    migrated++;
  }

  console.log(`backfill${DRY ? ' (dry)' : ''} done: ${migrated} migrated, ${skipped} skipped.`);

  if (!DRY) {
    const remaining = await prisma.user.count({ where: { agentKmsKeyId: { startsWith: 'v1:' } } });
    console.log(`post-check: ${remaining} v1 row(s) remaining (should equal the skipped count = ${skipped}).`);
    if (remaining === 0) {
      console.log('✅ all agent keys are now v2 — signing-key store is decoupled from JWT_SECRET.');
    }
  }
}

main()
  .catch((err) => {
    console.error('backfill-agent-key-v2 failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
