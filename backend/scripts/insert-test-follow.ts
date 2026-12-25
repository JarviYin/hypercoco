/**
 * Create (or update) a Follow row linking a follower User to a SmartMoney
 * lead — the script-driven equivalent of POST /api/follows for the copy-trade
 * MVP. Use this when you don't want to go through the frontend (e.g. running
 * end-to-end tests against Railway from a terminal).
 *
 * Both addresses are normalized to lowercase. The User must already exist
 * (created via SIWE login on hypercoco.com) and the SmartMoney row must
 * already be in the table (run scripts/insert-test-lead.ts first if you're
 * using a manually-chosen lead).
 *
 * Idempotent: re-running with the same pair updates settings and re-enables,
 * matching the behavior of the POST /api/follows endpoint.
 *
 * Run on Railway env (recommended — uses prod DB):
 *   railway run npx tsx scripts/insert-test-follow.ts \
 *     --follower 0xYourMainWallet \
 *     --lead 0xLeadWallet \
 *     [--ratio 0.05] [--leverage 3] [--sl 0.03] [--tp 0.05]
 *
 * Defaults mirror the MVP plan: notionalRatio=0.05 (5% of equity per lead's
 * 100% exposure), maxLeverage=3, stopLossPct=0.03, takeProfitPct=0.05.
 */

import { z } from 'zod';
import { prisma } from '../src/lib/db.js';

const EVM_ADDR_RE = /^0x[a-fA-F0-9]{40}$/;

// Args schema — same bounds as src/api/follows.ts createSchema, plus tp/sl
// which the HTTP endpoint doesn't expose yet but the copy-engine LIVE
// branch reads off the Follow row.
const argsSchema = z.object({
  follower: z.string().regex(EVM_ADDR_RE, 'invalid follower EVM address'),
  lead: z.string().regex(EVM_ADDR_RE, 'invalid lead EVM address'),
  ratio: z.coerce.number().min(0.01).max(1).default(0.05),
  leverage: z.coerce.number().int().min(1).max(50).default(3),
  sl: z.coerce.number().min(0).max(0.5).optional().default(0.03),
  tp: z.coerce.number().min(0).max(2).optional().default(0.05),
});

function parseArgs(): z.infer<typeof argsSchema> {
  const out: Record<string, string> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!flag?.startsWith('--')) continue;
    const key = flag.slice(2);
    const val = argv[i + 1];
    if (val == null || val.startsWith('--')) {
      throw new Error(`flag --${key} requires a value`);
    }
    out[key] = val;
    i++;
  }
  const parsed = argsSchema.safeParse(out);
  if (!parsed.success) {
    // biome-ignore lint/suspicious/noConsole: CLI script user-facing error
    console.error('Invalid args:', parsed.error.flatten().fieldErrors);
    // biome-ignore lint/suspicious/noConsole: CLI script user-facing usage
    console.error(
      '\nUsage: tsx scripts/insert-test-follow.ts --follower 0x... --lead 0x... [--ratio 0.05] [--leverage 3] [--sl 0.03] [--tp 0.05]',
    );
    process.exit(1);
  }
  return parsed.data;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const followerAddr = args.follower.toLowerCase();
  const leadAddr = args.lead.toLowerCase();

  if (followerAddr === leadAddr) {
    // biome-ignore lint/suspicious/noConsole: CLI script user-facing error
    console.error('follower and lead must be different addresses');
    process.exit(1);
  }

  // 1) Resolve User. Must exist — created on SIWE login from hypercoco.com.
  const user = await prisma.user.findUnique({
    where: { address: followerAddr },
    select: { id: true, agentApprovedAt: true, builderApproved: true },
  });
  if (!user) {
    // biome-ignore lint/suspicious/noConsole: CLI script user-facing error
    console.error(
      `❌ User with address ${followerAddr} not found. Log in via SIWE on hypercoco.com first.`,
    );
    process.exit(1);
  }
  if (!user.agentApprovedAt) {
    // biome-ignore lint/suspicious/noConsole: CLI script user-facing warning
    console.warn(
      `⚠️  User ${followerAddr} has not approved an Agent Wallet yet. Live execution will fail (AGENT_NOT_APPROVED). Run approveAgent on the frontend before testing.`,
    );
  }
  if (!user.builderApproved) {
    // biome-ignore lint/suspicious/noConsole: CLI script user-facing warning
    console.warn(
      `⚠️  User ${followerAddr} has not approved the builder fee. Orders will still place, but without the builder code (no fee captured).`,
    );
  }

  // 2) Resolve SmartMoney. Must exist — run scripts/insert-test-lead.ts first
  //    if you're seeding a manual lead.
  const lead = await prisma.smartMoney.findUnique({
    where: { address: leadAddr },
    select: { id: true, name: true, cohort: true, source: true },
  });
  if (!lead) {
    // biome-ignore lint/suspicious/noConsole: CLI script user-facing error
    console.error(
      `❌ SmartMoney row for lead ${leadAddr} not found. Run scripts/insert-test-lead.ts first.`,
    );
    process.exit(1);
  }

  // 3) Upsert Follow. Same composite-unique pattern as POST /api/follows.
  const follow = await prisma.follow.upsert({
    where: { userId_smartMoneyId: { userId: user.id, smartMoneyId: lead.id } },
    create: {
      userId: user.id,
      smartMoneyId: lead.id,
      notionalRatio: args.ratio,
      maxLeverage: args.leverage,
      takeProfitPct: args.tp,
      stopLossPct: args.sl,
      enabled: true,
    },
    update: {
      notionalRatio: args.ratio,
      maxLeverage: args.leverage,
      takeProfitPct: args.tp,
      stopLossPct: args.sl,
      enabled: true,
      stoppedAt: null,
    },
  });

  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log('\n✅ Follow row ready');
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(`   id              ${follow.id}`);
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(`   follower        ${followerAddr}  (User.id=${user.id})`);
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(
    `   lead            ${leadAddr}  (SmartMoney.id=${lead.id}, cohort=${lead.cohort ?? '—'}, source=${lead.source})`,
  );
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(`   notionalRatio   ${follow.notionalRatio}`);
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(`   maxLeverage     ${follow.maxLeverage}`);
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(`   stopLossPct     ${follow.stopLossPct}`);
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(`   takeProfitPct   ${follow.takeProfitPct}`);
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(`   enabled         ${follow.enabled}`);
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log('\nNext step:');
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log('  1. Set COPY_ENGINE_MODE=live on Railway (or keep shadow for a dry run).');
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log('  2. Restart the copy-engine worker.');
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(
    '  3. From the lead wallet, manually open a BTC/ETH/HYPE position on app.hyperliquid.xyz.',
  );
  // biome-ignore lint/suspicious/noConsole: CLI script result output
  console.log(
    '  4. Wait one tick (~45s) and check Railway worker logs + Telegram for "LIVE execution succeeded".',
  );
}

main()
  .catch((err) => {
    // biome-ignore lint/suspicious/noConsole: CLI script fatal handler
    console.error('insert-test-follow failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
