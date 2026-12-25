# V2 Trading Executor — Spec

**Status:** Not yet implemented. MVP `src/ai-pro/skills/hl-trading/executor.ts` returns `simulated: true` for every CONFIRM. This document is the implementation contract for making it real.

**Why deferred (from the autonomous run):** Real on-chain order submission touches user money. With no real users yet and no e2e harness to assert "the right order got placed", flying solo on this while you sleep would be irresponsible. The spec below is what's needed to land it safely the next session.

---

## 1. What "real" means

Replace the body of `executePlan(plan: TradePlan)` so that, instead of returning mock oids, it actually submits a 3-action atomic package to Hyperliquid signed by the user's **Agent Wallet** (not the main wallet):

1. `updateLeverage(coin, leverage)` — only if the on-chain account leverage for that coin doesn't already match
2. `order(open: side, sizeCoin)` with `builder: { b: HYPERCOCO_BUILDER_ADDRESS, f: builderFeeBps * 10 }`
3. `order(reduceOnly stop-loss)` — only if `plan.derived.stopLossPx != null`

Each action is signed with the user's Agent Wallet private key (decrypted via `loadAgentPrivateKey` from `src/onboarding/agent-wallet.ts`), submitted via `@nktkas/hyperliquid` `ExchangeClient.order(...)`, then the resulting `oid` + status is recorded into `UserFill` + `CopyTrade` rows.

The whole sequence has to be **atomic at the application layer**: if step 2 fails, we should NOT have changed leverage. If step 3 fails, we have a naked position that must either be closed immediately or surfaced as an actionable warning.

---

## 2. Pre-flight requirements (already in place — no work needed)

- [x] `src/onboarding/agent-wallet.ts.loadAgentPrivateKey(address)` — decrypts agent key from DB
- [x] `src/ai-pro/skills/hl-trading/planner.ts` — builds the 3 action payloads with correct asset index / builder code / TIF
- [x] `prisma User.agentApprovedAt` — frontend onboarding writes this; executor must check it's non-null before submitting
- [x] `prisma User.builderApproved` — same check
- [x] HL SDK `ExchangeClient` — `@nktkas/hyperliquid` v0.24 exports it; signs with viem account
- [x] Memory `reference-hyperliquid-account-architecture` — Agent Wallet capability matrix (no withdraw3 etc.)
- [x] Memory `reference-hyperliquid-trading-mechanics` — EIP-712 chainId=1337 details

---

## 3. New components needed

### 3.1 `src/hyperliquid/exchange.ts` (~60 lines)

Wrap `ExchangeClient` so each call gets:
- `HttpTransport({ server: { mainnet: { api: env.HL_HTTP_URL } } })`
- `wallet: privateKeyToAccount(agentPrivateKey)` from viem

```ts
import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import { privateKeyToAccount } from 'viem/accounts';

export function exchangeFor(agentKey: `0x${string}`): ExchangeClient<HttpTransport> {
  const transport = new HttpTransport({ server: { mainnet: { api: env.HL_HTTP_URL } } });
  const wallet = privateKeyToAccount(agentKey);
  return new ExchangeClient({ transport, wallet });
}
```

### 3.2 Rewrite `src/ai-pro/skills/hl-trading/executor.ts`

Replace the mock with the real flow. Sketch:

```ts
import { exchangeFor } from '../../../hyperliquid/exchange.js';
import { loadAgentPrivateKey } from '../../../onboarding/agent-wallet.js';
import { prisma } from '../../../lib/db.js';

export async function executePlan(plan: TradePlan): Promise<ExecutionResult> {
  // 0. Guards
  const user = await prisma.user.findUnique({
    where: { address: plan.input.address.toLowerCase() },
    select: { agentApprovedAt: true, builderApproved: true, agentAddress: true },
  });
  if (!user?.agentApprovedAt) throw new ExecutorError('AGENT_NOT_APPROVED');
  if (!user.builderApproved) throw new ExecutorError('BUILDER_NOT_APPROVED');

  const agentKey = await loadAgentPrivateKey(plan.input.address);
  if (!agentKey) throw new ExecutorError('AGENT_KEY_MISSING');

  const exchange = exchangeFor(agentKey as `0x${string}`);

  // 1. updateLeverage
  const leverageRes = await exchange.updateLeverage({
    asset: plan.coinMeta.assetIndex,
    isCross: !plan.coinMeta.onlyIsolated,
    leverage: plan.derived.leverage,
  });
  // ... record + bail on failure

  // 2. order with builder code
  const openRes = await exchange.order({
    orders: [plan.actions[1].payload.orders[0]],
    grouping: 'na',
    builder: plan.actions[1].payload.builder,
  });
  // ... if open fails, no leverage rollback needed (leverage change is benign)
  // ... if open succeeds, extract oid

  // 3. reduceOnly stop-loss (optional)
  let slOid: number | undefined;
  if (plan.derived.stopLossPx != null) {
    const slRes = await exchange.order({
      orders: [plan.actions[2].payload.orders[0]],
      grouping: 'na',
    });
    // ... if SL fails, immediately submit a market reduceOnly to close the open position,
    //     OR mark CopyTrade.stopLossActionStatus='failed' and notify user via Telegram
  }

  // 4. Persist
  await prisma.copyTrade.update({ ... });
  await prisma.userFill.create({ ... });   // from openRes fill data

  return { planId: plan.id, simulated: false, executedAt: Date.now(), actions: [...] };
}
```

### 3.3 New error class + status codes in `src/ai-pro/skills/hl-trading/confirm-gate.ts`

```ts
export class ExecutorError extends Error {
  constructor(public readonly code:
    'AGENT_NOT_APPROVED'
    | 'BUILDER_NOT_APPROVED'
    | 'AGENT_KEY_MISSING'
    | 'LEVERAGE_FAILED'
    | 'ORDER_FAILED'
    | 'STOPLOSS_FAILED'
    | 'NAKED_POSITION_EMERGENCY_CLOSED'
  ) { super(code); this.name = 'ExecutorError'; }
}
```

Update `POST /api/trading/plans/:id/confirm` (src/api/trading.ts) to map ExecutorError to:
- `AGENT_NOT_APPROVED` / `BUILDER_NOT_APPROVED` → 412 Precondition Failed
- `AGENT_KEY_MISSING` → 500 (this is a server bug if it happens)
- `ORDER_FAILED` → 502 (HL upstream rejected)
- `STOPLOSS_FAILED` + `NAKED_POSITION_EMERGENCY_CLOSED` → 200 with `warning` field so the UI flashes red

### 3.4 New env

- `EXECUTOR_MODE`: `simulated` (default) | `live`. When `simulated`, the MVP mock path runs. When `live`, the real path runs. Keep this gate so we can deploy the code but flip the switch only when we're ready.

### 3.5 Tests (`tests/trading-executor.test.ts`)

Required cases — fake `ExchangeClient`:

- `AGENT_NOT_APPROVED` when user.agentApprovedAt is null
- `BUILDER_NOT_APPROVED` when user.builderApproved is false
- happy path: all 3 actions return ok → executePlan returns simulated:false + 3 action statuses 'ok' + UserFill row written
- step 2 fails → no UserFill written, copyTrade.orderActionStatus='failed', no leverage rollback
- step 3 fails → emergency reduceOnly market close submitted, copyTrade.stopLossActionStatus='failed'
- ExchangeClient throws network error → 502 mapping is correct

### 3.6 Manual e2e

1. Use one of your own wallets (NOT a public one).
2. Fund it with ~$10–20 USDC on Hyperliquid.
3. Walk through /login → /onboard in the deployed frontend so the user row has agent + builder approved.
4. From the UI (or curl) generate a plan with `sizeUsd: 5, leverage: 2, stopLossPct: 0.05` and confirm it.
5. Verify on `app.hyperliquid.xyz` that:
   - leverage is 2x on that coin
   - position is open at the expected size
   - a reduceOnly stop is sitting at the SL price
6. Manually close from the HL UI when done.

---

## 4. Hyperliquid quirks to handle

These are all already noted in `memory/reference-hyperliquid-trading-mechanics.md` — listing here as reminders specifically for this implementation:

- **EIP-712 chainId in the signing domain is `1337`** for L1 actions (not Arbitrum's 42161 — that's for user-signed approveAgent/approveBuilderFee).
- **Nonce is unix ms timestamp**, not a counter. Each Agent has its own nonce window — every Follower needs an independent Agent precisely so the nonce streams don't collide.
- **Builder code is per-order**, not session-wide. Every order action must include `builder: { b, f }`. Forgetting it = lost revenue.
- **Min size = szDecimals precision**. BTC szDecimals=5, so anything below 0.00001 BTC (~$0.78 today) gets rejected by HL. planner.ts already rounds down, but the executor should bail with `INVALID_SIZE` if the rounded size is 0 (planner sets `blocked:true` already, ConfirmGate.confirm refuses to consume, so this is a defense-in-depth check).
- **Stop-loss is `t.trigger`** with `isMarket: true` and `tpsl: 'sl'`. Not a separate API.
- **scheduleCancel dead-man switch** — V2.5 follow-up: every 30s call `exchange.scheduleCancel({ time: now + 90_000 })` so a backend crash auto-cancels all the user's open HyperCoco-managed orders. Not part of V2 happy path but should land before any real volume.

---

## 5. Rollout plan

1. **Branch** `feat/v2-executor` (backend repo)
2. Land 3.1–3.5 with `EXECUTOR_MODE=simulated` default
3. PR → review
4. Merge, deploy with `EXECUTOR_MODE=simulated` — verify nothing broke
5. Manually run 3.6 (with `EXECUTOR_MODE=live` via `railway variables --set`) using your own wallet
6. If clean, flip the global flag and announce to internal testers

Estimated work: **8–14 hours** focused. Most of the time is on the failure-mode branches (stop-loss rollback, network retries), not the happy path.

---

## 6. Out of scope for V2

- Copy-trading replication (Lead opens → all Followers auto-execute). That's V3 — needs a queue + per-Follower size scaling.
- Multi-leg conditional orders (e.g. trailing stop).
- Telegram inline-keyboard CONFIRM (the bot route already exists; reusing it for trading needs designing a callback-data scheme separate from `/link`).
