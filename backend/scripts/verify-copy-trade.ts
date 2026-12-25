/**
 * Verify a copy-trade end-to-end run against the 5-item acceptance checklist
 * from the MVP plan:
 *
 *   1. CopyTrade row written with leverage+order statuses = 'ok'.
 *   2. HL userFills(follower) for the copyOid carries a non-null builderFee
 *      (proves the HyperCoco builder code was injected and the fee captured).
 *   3. notifyCopyTradeSuccess was reached (we use "CopyTrade row + executedAt
 *      set" as a proxy — TG send is fire-and-forget and not provable from DB).
 *   4. Follower currently holds a position matching the lead's side.
 *   5. Follower has a reduceOnly stop-loss order resting against that position
 *      (or a close-side CopyTrade row exists if the lead has already exited).
 *
 * No writes. Safe to re-run anytime.
 *
 * Run on Railway env (recommended):
 *   railway run npx tsx scripts/verify-copy-trade.ts \
 *     --follower 0xYourMainWallet \
 *     --lead 0xLeadWallet \
 *     [--limit 10]
 */

import type { HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { z } from 'zod';
import { HlAccountClient } from '../src/hyperliquid/account-client.js';
import { prisma } from '../src/lib/db.js';

const EVM_ADDR_RE = /^0x[a-fA-F0-9]{40}$/;

const argsSchema = z.object({
  follower: z.string().regex(EVM_ADDR_RE, 'invalid follower EVM address'),
  lead: z.string().regex(EVM_ADDR_RE, 'invalid lead EVM address'),
  limit: z.coerce.number().int().min(1).max(100).default(10),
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
    // biome-ignore lint/suspicious/noConsole: CLI error output
    console.error('Invalid args:', parsed.error.flatten().fieldErrors);
    // biome-ignore lint/suspicious/noConsole: CLI usage hint
    console.error(
      '\nUsage: tsx scripts/verify-copy-trade.ts --follower 0x... --lead 0x... [--limit 10]',
    );
    process.exit(1);
  }
  return parsed.data;
}

type Verdict = 'pass' | 'fail' | 'pending' | 'unknown';

interface CheckResult {
  id: string;
  title: string;
  verdict: Verdict;
  detail: string;
}

function badge(v: Verdict): string {
  switch (v) {
    case 'pass':
      return '✅';
    case 'fail':
      return '❌';
    case 'pending':
      return '⏳';
    default:
      return '❓';
  }
}

// HL Fill type has a builderFee field that's present only when an order
// carried a builder code. Typed loose here because @nktkas/hyperliquid's
// type exposes it as optional and we want to handle both "not present" and
// "present but null" the same way.
interface HlFill {
  oid: number;
  coin: string;
  side: 'B' | 'A';
  px: string;
  sz: string;
  fee: string;
  feeToken?: string;
  closedPnl?: string;
  dir?: string;
  time: number;
  builderFee?: string | null;
}

async function fetchRecentFills(
  info: InfoClient<HttpTransport>,
  address: `0x${string}`,
  sinceMs: number,
): Promise<HlFill[]> {
  const raw = (await info.userFills({ user: address, aggregateByTime: false })) as HlFill[];
  return raw.filter((f) => f.time >= sinceMs - 60_000); // 1-min slack for clock skew
}

async function main(): Promise<void> {
  const args = parseArgs();
  const followerAddr = args.follower.toLowerCase();
  const leadAddr = args.lead.toLowerCase();

  // ── Resolve Follow row ──
  const user = await prisma.user.findUnique({
    where: { address: followerAddr },
    select: { id: true, agentApprovedAt: true, builderApproved: true },
  });
  if (!user) {
    // biome-ignore lint/suspicious/noConsole: CLI error output
    console.error(`❌ User ${followerAddr} not found.`);
    process.exit(1);
  }
  const lead = await prisma.smartMoney.findUnique({
    where: { address: leadAddr },
    select: { id: true, source: true, cohort: true },
  });
  if (!lead) {
    // biome-ignore lint/suspicious/noConsole: CLI error output
    console.error(`❌ SmartMoney row for lead ${leadAddr} not found.`);
    process.exit(1);
  }
  const follow = await prisma.follow.findUnique({
    where: { userId_smartMoneyId: { userId: user.id, smartMoneyId: lead.id } },
    select: { id: true, enabled: true, notionalRatio: true, maxLeverage: true },
  });
  if (!follow) {
    // biome-ignore lint/suspicious/noConsole: CLI error output
    console.error(`❌ Follow row for (${followerAddr} → ${leadAddr}) not found.`);
    process.exit(1);
  }

  // ── Pull recent CopyTrade rows ──
  const trades = await prisma.copyTrade.findMany({
    where: { followId: follow.id },
    orderBy: { triggeredAt: 'desc' },
    take: args.limit,
  });

  // ── Live HL state (parallelized) ──
  const accountClient = new HlAccountClient();
  const followerHex = followerAddr as `0x${string}`;
  const [clearing, openOrders] = await Promise.all([
    accountClient.info.clearinghouseState({ user: followerHex }),
    accountClient.info.openOrders({ user: followerHex }),
  ]);

  // ── Earliest CopyTrade timestamp anchors how far back we pull fills ──
  const earliestTradeTime =
    trades.length > 0
      ? Math.min(...trades.map((t) => t.triggeredAt.getTime()))
      : Date.now() - 24 * 3600_000;
  const fills = await fetchRecentFills(accountClient.info, followerHex, earliestTradeTime);

  // ── Run checks ──
  const checks: CheckResult[] = [];

  // Check 1: CopyTrade row with leverage+order statuses = 'ok'
  const okOpens = trades.filter(
    (t) =>
      t.triggerType === 'open' && t.leverageActionStatus === 'ok' && t.orderActionStatus === 'ok',
  );
  checks.push({
    id: '1',
    title: 'CopyTrade open row with statuses=ok',
    verdict: okOpens.length > 0 ? 'pass' : trades.length === 0 ? 'pending' : 'fail',
    detail:
      okOpens.length > 0
        ? `${okOpens.length} ok-open row(s) in last ${args.limit}; latest @ ${okOpens[0]?.triggeredAt.toISOString()}`
        : trades.length === 0
          ? 'no CopyTrade rows yet — has the lead opened anything in MVP allowlist coins?'
          : `${trades.length} row(s) but none with leverage+order both ok; latest=${trades[0]?.orderActionStatus} (${trades[0]?.errorMessage ?? '—'})`,
  });

  // Check 2: builderFee captured on the actual fill
  const okOpenWithOid = okOpens.find((t) => t.copyOid);
  let builderCheck: CheckResult;
  if (!okOpenWithOid) {
    builderCheck = {
      id: '2',
      title: 'HL fill carries builderFee',
      verdict: 'pending',
      detail: 'no successful open with copyOid yet',
    };
  } else {
    const fill = fills.find((f) => String(f.oid) === okOpenWithOid.copyOid);
    if (!fill) {
      builderCheck = {
        id: '2',
        title: 'HL fill carries builderFee',
        verdict: 'unknown',
        detail: `copyOid ${okOpenWithOid.copyOid} not in last ${fills.length} fills (may have been pruned by HL or timestamp drift)`,
      };
    } else if (!user.builderApproved) {
      builderCheck = {
        id: '2',
        title: 'HL fill carries builderFee',
        verdict: 'fail',
        detail:
          'user.builderApproved=false; order placed without builder code by design (executor.live skips builder when not approved)',
      };
    } else if (fill.builderFee != null && Number(fill.builderFee) > 0) {
      builderCheck = {
        id: '2',
        title: 'HL fill carries builderFee',
        verdict: 'pass',
        detail: `fill oid=${fill.oid} builderFee=${fill.builderFee} (${fill.coin} ${fill.side === 'B' ? 'buy' : 'sell'} @ ${fill.px})`,
      };
    } else {
      builderCheck = {
        id: '2',
        title: 'HL fill carries builderFee',
        verdict: 'fail',
        detail: `fill found (oid=${fill.oid}) but builderFee=${fill.builderFee ?? 'null'} — builder code did not apply`,
      };
    }
  }
  checks.push(builderCheck);

  // Check 3: success notification path reached (proxy: executedAt set on ok row)
  const okOpenWithExec = okOpens.find((t) => t.executedAt != null);
  checks.push({
    id: '3',
    title: 'success notification path reached (executedAt set)',
    verdict: okOpenWithExec ? 'pass' : okOpens.length > 0 ? 'fail' : 'pending',
    detail: okOpenWithExec
      ? `executedAt ${okOpenWithExec.executedAt?.toISOString()} on row ${okOpenWithExec.id}`
      : okOpens.length > 0
        ? 'ok-open row exists but executedAt is null — check copy-engine wiring of recordCopyTrade()'
        : 'waiting for first ok-open row',
  });

  // Check 4: follower holds a position matching lead's recent direction
  type AssetPosition = {
    position: { coin: string; szi: string; positionValue?: string; leverage?: { value: number } };
  };
  const positions = (clearing.assetPositions ?? []) as AssetPosition[];
  const openPos = positions.filter((p) => p.position && Number(p.position.szi) !== 0);
  if (okOpens.length === 0) {
    checks.push({
      id: '4',
      title: 'follower has matching open position',
      verdict: 'pending',
      detail: 'no ok-open CopyTrade yet to match against',
    });
  } else {
    const latest = okOpens[0];
    if (!latest) {
      checks.push({
        id: '4',
        title: 'follower has matching open position',
        verdict: 'pending',
        detail: 'no ok-open CopyTrade yet to match against',
      });
    } else {
      const expectedCoin = latest.coin;
      const expectedSign = latest.side === 'long' ? 1 : -1;
      const match = openPos.find(
        (p) =>
          p.position.coin.toUpperCase() === expectedCoin.toUpperCase() &&
          Math.sign(Number(p.position.szi)) === expectedSign,
      );
      if (match) {
        checks.push({
          id: '4',
          title: 'follower has matching open position',
          verdict: 'pass',
          detail: `${expectedCoin} ${latest.side} szi=${match.position.szi} ($${match.position.positionValue ?? '?'} @ ${match.position.leverage?.value ?? '?'}x)`,
        });
      } else {
        // Could be: (a) follower closed it manually, (b) lead closed and engine
        // already mirrored the close. Check the latest close row to disambiguate.
        const latestClose = trades.find(
          (t) =>
            t.triggerType === 'close' && t.coin === expectedCoin && t.orderActionStatus === 'ok',
        );
        checks.push({
          id: '4',
          title: 'follower has matching open position',
          verdict: latestClose ? 'pass' : 'fail',
          detail: latestClose
            ? `position no longer open — close mirrored at ${latestClose.triggeredAt.toISOString()}`
            : `no ${expectedCoin} ${latest.side} position found (${openPos.length} other position(s) open: ${openPos.map((p) => p.position.coin).join(',') || 'none'})`,
        });
      }
    }
  }

  // Check 5: stop-loss / close mirror present
  type OpenOrder = {
    coin: string;
    side: 'B' | 'A';
    reduceOnly?: boolean;
    sz: string;
    limitPx?: string;
  };
  const openOrdersArr = openOrders as OpenOrder[];
  const reduceOnly = openOrdersArr.filter((o) => o.reduceOnly === true);
  const latestOk = okOpens[0];
  if (!latestOk) {
    checks.push({
      id: '5',
      title: 'stop-loss resting OR close-side mirrored',
      verdict: 'pending',
      detail: 'no ok-open CopyTrade yet',
    });
  } else {
    const matchingStop = reduceOnly.find(
      (o) => o.coin.toUpperCase() === latestOk.coin.toUpperCase(),
    );
    const closedMirrored =
      latestOk.stopLossActionStatus === 'ok' ||
      trades.find(
        (t) =>
          t.triggerType === 'close' && t.coin === latestOk.coin && t.orderActionStatus === 'ok',
      );
    if (matchingStop) {
      checks.push({
        id: '5',
        title: 'stop-loss resting OR close-side mirrored',
        verdict: 'pass',
        detail: `reduceOnly order resting: ${matchingStop.coin} ${matchingStop.side === 'B' ? 'buy' : 'sell'} ${matchingStop.sz} @ ${matchingStop.limitPx}`,
      });
    } else if (closedMirrored) {
      checks.push({
        id: '5',
        title: 'stop-loss resting OR close-side mirrored',
        verdict: 'pass',
        detail: 'no stop-loss resting (position closed); close mirror recorded',
      });
    } else {
      checks.push({
        id: '5',
        title: 'stop-loss resting OR close-side mirrored',
        verdict: 'fail',
        detail: `no reduceOnly order for ${latestOk.coin}, and no close-side mirror logged (stopLossActionStatus=${latestOk.stopLossActionStatus})`,
      });
    }
  }

  // ── Render ──
  // biome-ignore lint/suspicious/noConsole: CLI report
  console.log(`\nFollow ${follow.id}`);
  // biome-ignore lint/suspicious/noConsole: CLI report
  console.log(`  follower ${followerAddr}  (enabled=${follow.enabled})`);
  // biome-ignore lint/suspicious/noConsole: CLI report
  console.log(`  lead     ${leadAddr}  (cohort=${lead.cohort ?? '—'}, source=${lead.source})`);
  // biome-ignore lint/suspicious/noConsole: CLI report
  console.log(`  config   ratio=${follow.notionalRatio}  maxLev=${follow.maxLeverage}`);
  // biome-ignore lint/suspicious/noConsole: CLI report
  console.log(`  copy-trades inspected: ${trades.length} (of ${args.limit} limit)`);

  // biome-ignore lint/suspicious/noConsole: CLI report
  console.log('\nAcceptance checks:');
  for (const c of checks) {
    // biome-ignore lint/suspicious/noConsole: CLI report
    console.log(`  ${badge(c.verdict)} [${c.id}] ${c.title}`);
    // biome-ignore lint/suspicious/noConsole: CLI report
    console.log(`        ${c.detail}`);
  }

  const allPass = checks.every((c) => c.verdict === 'pass');
  const anyFail = checks.some((c) => c.verdict === 'fail');

  if (allPass) {
    // biome-ignore lint/suspicious/noConsole: CLI report
    console.log('\n🎉 MVP PASSED — all 5 acceptance checks green.');
    process.exit(0);
  }
  if (anyFail) {
    // biome-ignore lint/suspicious/noConsole: CLI report
    console.log('\n❌ MVP NOT YET PASSED — at least one hard fail above.');
    process.exit(2);
  }
  // biome-ignore lint/suspicious/noConsole: CLI report
  console.log(
    '\n⏳ MVP IN PROGRESS — no fails but some checks pending. Re-run after the lead opens/closes a position.',
  );
  process.exit(0);
}

main()
  .catch((err) => {
    // biome-ignore lint/suspicious/noConsole: CLI fatal
    console.error('verify-copy-trade failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
