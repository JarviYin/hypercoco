import { randomUUID } from 'node:crypto';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { getAccountSummary, getPositions } from './account.js';
import { feePolicy } from './fees.js';
import { type CoinMeta, HlTradingClient } from './trading-client.js';

export class NoPositionError extends Error {
  constructor(
    public readonly coin: string,
    public readonly address: string,
  ) {
    super(`No open ${coin.toUpperCase()} position to close on ${address}`);
    this.name = 'NoPositionError';
  }
}

export interface PlanTradeInput {
  address: string;
  coin: string;
  side: 'buy' | 'sell';
  /** notional USD value of the position. Caller passes either sizeUsd OR sizeCoin. */
  sizeUsd?: number;
  /** size in coin units (e.g. 0.05 BTC). Wins over sizeUsd if both given. */
  sizeCoin?: number;
  leverage: number;
  /** percent (0.0 - 1.0). Optional. */
  takeProfitPct?: number;
  stopLossPct?: number;
  /** user-set caps that act as hard guards */
  userMaxLeverage?: number;
  /** if non-null, plan is blocked when this trade's worst-case loss would
   *  push 24h realized loss past this cap (USD) */
  dailyLossLimitUsdc?: number;
  /** already-realized 24h loss (USD, positive number). Used with dailyLossLimitUsdc. */
  currentDailyLossUsdc?: number;
}

export interface PlanWarning {
  code: string;
  message: string;
}

export type ExecutionNetwork = 'mainnet' | 'testnet';

export interface TradePlan {
  id: string;
  /** Immutable exchange network selected when the preview was built. */
  network: ExecutionNetwork;
  /** 'open' = plan_trade (new position). 'close' = close_position (reduceOnly
   *  market unwind of an existing position). The executor runs both the same
   *  way; intent only governs UI wording so the user sees "已平仓" vs "已开仓"
   *  and a card that says "买回平空" instead of being mistaken for a new entry. */
  intent: 'open' | 'close';
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'executed' | 'failed';
  blocked: boolean;
  input: PlanTradeInput;
  coinMeta: CoinMeta;
  derived: {
    /** Side of the POSITION the plan acts on. For open: the new position direction.
     *  For close: the EXISTING position direction being unwound (the order itself
     *  is in the opposite direction). */
    side: 'long' | 'short';
    sizeCoin: number;
    sizeUsd: number;
    entryPx: number;
    leverage: number;
    marginUsed: number;
    /** approximate, isolated-margin assumption */
    approxLiqPx: number;
    builderFeeUsd: number;
    builderFeeBps: number;
    takeProfitPx: number | null;
    stopLossPx: number | null;
    accountValueBefore: number;
    marginUsageRatioBefore: number | null;
    marginUsageRatioAfter: number;
  };
  warnings: PlanWarning[];
  /** the 3-action atomic package payload (NOT yet signed/broadcast in MVP) */
  actions: TradeActionPlan[];
}

export interface TradeActionPlan {
  step: 'updateLeverage' | 'order' | 'stopLoss' | 'takeProfit';
  description: string;
  payload: Record<string, unknown>;
}

const PLAN_TTL_MS = 10 * 60_000;

/** Round size down to the asset's szDecimals precision. */
function roundSize(sizeCoin: number, szDecimals: number): number {
  const factor = 10 ** szDecimals;
  return Math.floor(sizeCoin * factor) / factor;
}

/**
 * Round a price to a Hyperliquid-valid tick. HL rejects orders ("invalid
 * price") whose price has more than 5 significant figures, or more than
 * (MAX_DECIMALS - szDecimals) decimal places (MAX_DECIMALS = 6 for perps,
 * 8 for spot). Integer prices are always allowed. A computed stop/take
 * price like 57.231 * 1.05 = 60.07995 has 7 sig figs and gets rejected, so
 * every price we put in an order payload must pass through here first.
 */
export function roundPxToValid(px: number, szDecimals: number, isPerp = true): number {
  if (!Number.isFinite(px) || px <= 0) return px;
  const maxDecimals = (isPerp ? 6 : 8) - szDecimals;
  // 5 significant figures
  let p = Number(px.toPrecision(5));
  // clamp to the allowed number of decimal places
  const factor = 10 ** Math.max(0, maxDecimals);
  p = Math.round(p * factor) / factor;
  return p;
}

/** Hyperliquid minimum order notional value (USD). Orders below this are
 *  rejected by the protocol. reduceOnly/close orders are exempt. */
const MIN_ORDER_USD = 10;

/**
 * Approximate isolated-margin liquidation price.
 *
 *   maintMarginRate = 1 / (2 × maxLeverage)
 *   long:  liq ≈ entry × (1 - 1/leverage + maintMarginRate)
 *   short: liq ≈ entry × (1 + 1/leverage - maintMarginRate)
 *
 * Cross margin would include the rest of the account's equity as cushion,
 * so this estimate is *conservative* (real cross-margin liq is further out).
 */
function approxLiqPx(
  entryPx: number,
  leverage: number,
  maxLeverage: number,
  isLong: boolean,
): number {
  const initMarginRate = 1 / leverage;
  const maintMarginRate = 1 / (2 * maxLeverage);
  return isLong
    ? entryPx * (1 - initMarginRate + maintMarginRate)
    : entryPx * (1 + initMarginRate - maintMarginRate);
}

/**
 * Per-user builder fee in bps, applying the invitee discount. A referred user
 * (User.referredBy set) pays (1 - INVITEE_FEE_DISCOUNT) of the base rate —
 * delivered as a LOWER fee at order time (not a cash rebate). Returns 0 bps when
 * the user hasn't approved the builder fee (HL rejects a `builder` field then).
 * The referrer's 50% is grossed back to nominal in rebate-sync.
 */
async function resolveBuilderFee(
  address: string,
): Promise<{ builderApproved: boolean; builderFeeBps: number }> {
  const userRow = await prisma.user.findUnique({
    where: { address: address.toLowerCase() },
    select: { builderApproved: true, referredBy: true },
  });
  const policy = feePolicy(userRow?.referredBy);
  if (!policy || !userRow?.builderApproved) return { builderApproved: false, builderFeeBps: 0 };
  return { builderApproved: true, builderFeeBps: policy.chargedTenths / 10 };
}

export async function planTrade(
  input: PlanTradeInput,
  client: HlTradingClient = new HlTradingClient(),
): Promise<TradePlan> {
  const meta = await client.getCoinMeta(input.coin);
  const summary = await getAccountSummary(input.address);
  const entryPx = roundPxToValid(Number(meta.markPx), meta.szDecimals);
  // Use the unified-account view (totalEquity + perpCollateralAvailable) so
  // users running in "统一账户" / portfolio-margin mode — where collateral
  // sits in spot rather than perp — can still place orders. The legacy
  // perp.accountValue is 0 for those users and would falsely fail capacity
  // checks.
  //
  // Margin capacity comes from HL's own activeAssetData.availableToTrade —
  // the ONE number that is correct for unified AND standard accounts, core
  // AND builder dexs. Unified ("统一账户") users show $0 in per-dex
  // clearinghouses yet trade directly off their unified balance
  // (live-verified on 232: xyz clearinghouse 0.0 but availableToTrade $1125
  // = identical to BTC), and our slot-derived perpCollateralAvailable both
  // under-counts unified (misses non-USDC collateral) and over-counts
  // standard-in-spot. Slot heuristic survives only as the read-failure
  // fallback.
  const totalEquity = summary.totalEquity;
  const totalMarginUsed = Number(summary.perp.totalMarginUsed);
  let availableCollateral = summary.perpCollateralAvailable;
  try {
    const aad = await client.info.activeAssetData({
      user: input.address.toLowerCase() as `0x${string}`,
      coin: meta.coin,
    });
    const side = input.side === 'buy' ? 0 : 1;
    const v = Number(aad.availableToTrade[side]);
    if (Number.isFinite(v)) availableCollateral = v;
  } catch {
    /* info hiccup — keep the slot-derived fallback */
  }

  const warnings: PlanWarning[] = [];

  // 1) Resolve size
  let sizeCoin = input.sizeCoin !== undefined ? input.sizeCoin : (input.sizeUsd ?? 0) / entryPx;
  sizeCoin = roundSize(sizeCoin, meta.szDecimals);
  let sizeUsd = sizeCoin * entryPx;
  // If a USD-sized order >= $10 rounds down below $10 due to coarse szDecimals
  // (e.g., integer lots), bump up by 1 minimal lot step within a tight 35% cap
  // so valid minimum-floor orders are never rejected by HL for $9.85 dust.
  if (
    input.sizeCoin === undefined &&
    (input.sizeUsd ?? 0) >= MIN_ORDER_USD &&
    sizeUsd < MIN_ORDER_USD
  ) {
    const step = 10 ** -meta.szDecimals;
    const bumpedCoin = roundSize(sizeCoin + step, meta.szDecimals);
    const bumpedUsd = bumpedCoin * entryPx;
    if (bumpedUsd >= MIN_ORDER_USD && bumpedUsd <= (input.sizeUsd ?? 0) * 1.35) {
      sizeCoin = bumpedCoin;
      sizeUsd = bumpedUsd;
    }
  }

  // 2) Resolve leverage (respect both HL maxLeverage and user-set cap)
  const userCap = input.userMaxLeverage ?? meta.maxLeverage;
  const effectiveLeverageCap = Math.min(meta.maxLeverage, userCap);
  let leverage = input.leverage;
  if (leverage > effectiveLeverageCap) {
    warnings.push({
      code: 'LEVERAGE_CAPPED',
      message: `Leverage clamped from ${input.leverage}x to ${effectiveLeverageCap}x (HL max: ${meta.maxLeverage}x, user max: ${userCap}x).`,
    });
    leverage = effectiveLeverageCap;
  }
  if (leverage <= 0) leverage = 1;

  // 3) Margin
  const marginUsed = sizeUsd / leverage;

  // 4) Approx liquidation
  const isLong = input.side === 'buy';
  const liqPx = approxLiqPx(entryPx, leverage, meta.maxLeverage, isLong);

  // 5) TP / SL prices
  // Schema accepts takeProfitPct up to 10 (= +1000% for longs), but for
  // shorts anything ≥ 1 yields a non-positive price (entry*(1-pct) ≤ 0).
  // Same trap on the long-SL side. Validate the raw price > 0 and
  // gracefully skip the impossible leg with a clear warning instead of
  // letting HL reject the trigger order at fill time and forcing the
  // emergency reduceOnly fallback (which costs the user fees).
  const tpPct = input.takeProfitPct ?? null;
  const slPct = input.stopLossPct ?? null;
  const rawTpPx = tpPct == null ? null : isLong ? entryPx * (1 + tpPct) : entryPx * (1 - tpPct);
  const rawSlPx = slPct == null ? null : isLong ? entryPx * (1 - slPct) : entryPx * (1 + slPct);

  let tpPx: number | null = null;
  let slPx: number | null = null;
  if (rawTpPx != null) {
    if (rawTpPx > 0) {
      // Snap to a valid HL tick — an unrounded value like 60.07995 has
      // 7 sig figs and would be rejected as "invalid price".
      tpPx = roundPxToValid(rawTpPx, meta.szDecimals);
    } else {
      const pctDisplay = ((tpPct ?? 0) * 100).toFixed(0);
      const direction = isLong ? '多' : '空';
      const reason = isLong
        ? '理论上多仓价格上不封顶，可重新规划'
        : '空仓单边最大盈利 100%（价格→0），实际请填 0–0.99';
      // Pre-emit warning here; the planner code below will not push a
      // stopLoss / takeProfit action for a null tpPx/slPx.
      warnings.push({
        code: 'TP_OUT_OF_RANGE',
        message: `止盈 ${pctDisplay}% 对${direction}仓不可达（${reason}），已跳过止盈挂单；仓位本身仍按计划开。`,
      });
    }
  }
  if (rawSlPx != null) {
    if (rawSlPx > 0) {
      slPx = roundPxToValid(rawSlPx, meta.szDecimals);
    } else {
      const pctDisplay = ((slPct ?? 0) * 100).toFixed(0);
      const direction = isLong ? '多' : '空';
      warnings.push({
        code: 'SL_OUT_OF_RANGE',
        message: `止损 ${pctDisplay}% 对${direction}仓不可达（价格已突破 0），已跳过止损挂单；仓位本身仍按计划开。`,
      });
    }
  }

  // 6) Builder fee — only charged when the user has approved our builder
  //    fee on HL. Without approval HL rejects any order carrying a `builder`
  //    field ("Builder has insufficient balance" / not-approved), so we place
  //    a naked order (no builder code, no fee) until the user completes the
  //    builder-fee onboarding step.
  const { builderApproved, builderFeeBps } = await resolveBuilderFee(input.address);
  const builderFeeUsd = (sizeUsd * builderFeeBps) / 10_000;

  // 7) Margin usage after — denominator is the unified equity, not perp-only
  const marginUsageRatioAfter =
    totalEquity > 0 ? (totalMarginUsed + marginUsed) / totalEquity : Number.POSITIVE_INFINITY;

  // 8) Blocking checks
  let blocked = false;

  if (sizeUsd <= 0) {
    blocked = true;
    warnings.push({
      code: 'INVALID_SIZE',
      message: 'Resolved size is 0 — provide sizeUsd or sizeCoin.',
    });
  }
  if (sizeUsd > 0 && sizeUsd < MIN_ORDER_USD) {
    blocked = true;
    warnings.push({
      code: 'BELOW_MIN_ORDER',
      message: `订单名义价值 $${sizeUsd.toFixed(2)} 低于 Hyperliquid 最小下单金额 $${MIN_ORDER_USD}。请把仓位调到至少 $${MIN_ORDER_USD}。`,
    });
  }
  if (marginUsed > availableCollateral) {
    blocked = true;
    const webUrl = env.PUBLIC_WEB_URL?.replace(/\/+$/, '') || '/trade';
    warnings.push({
      code: 'INSUFFICIENT_MARGIN',
      message: meta.dex
        ? `美股（${meta.dex}）可用保证金 $${availableCollateral.toFixed(2)}，本单需要 $${marginUsed.toFixed(2)}。请减小仓位、降低杠杆或先充值；若你的账户是标准（非统一）模式且资金在合约主账户，去 ${webUrl} 打开该标的下单面板会自动划转（统一账户无需也无法划转）。`
        : `可用保证金 $${availableCollateral.toFixed(2)}，本单需要 $${marginUsed.toFixed(2)}。请减小仓位、降低杠杆或先充值。`,
    });
  }
  if (meta.onlyIsolated) {
    warnings.push({
      code: 'ONLY_ISOLATED',
      message: `${meta.coin} only supports isolated margin.`,
    });
  }
  // Skip when the ratio isn't finite: standard-mode users with all funds in
  // a builder dex have core totalEquity≈0 → Infinity, which would emit a
  // bogus "Infinity% > 90%" on every stock plan.
  if (Number.isFinite(marginUsageRatioAfter) && marginUsageRatioAfter > 0.9) {
    warnings.push({
      code: 'HIGH_MARGIN_USAGE',
      message: `Post-trade margin usage ratio ${(marginUsageRatioAfter * 100).toFixed(1)}% > 90% — ADL risk elevated.`,
    });
  }
  if (input.dailyLossLimitUsdc != null && slPx != null && input.currentDailyLossUsdc != null) {
    const worstCaseLoss = sizeUsd * (slPct ?? 0);
    const projected = input.currentDailyLossUsdc + worstCaseLoss;
    if (projected > input.dailyLossLimitUsdc) {
      blocked = true;
      warnings.push({
        code: 'DAILY_LOSS_CAP',
        message: `Worst-case stop-out would push 24h loss to $${projected.toFixed(2)}, exceeding cap $${input.dailyLossLimitUsdc}.`,
      });
    }
  }

  // Open with a marketable IOC limit: cross 1% through the book so it fills
  // immediately against the best price. A plain IOC at mark frequently can't
  // match (ask > mark for a buy) and HL rejects it with "could not immediately
  // match against any resting orders". Snap to a valid tick.
  const openPx = roundPxToValid(isLong ? entryPx * 1.01 : entryPx * 0.99, meta.szDecimals);

  // 9) 3-action atomic package payload
  const actions: TradeActionPlan[] = [
    {
      step: 'updateLeverage',
      description: `Set ${meta.coin} leverage to ${leverage}x (cross)`,
      payload: { asset: meta.assetIndex, isCross: !meta.onlyIsolated, leverage },
    },
    {
      step: 'order',
      description: builderApproved
        ? `${input.side.toUpperCase()} ${sizeCoin} ${meta.coin} @ ${entryPx} (with builder fee ${builderFeeBps}bp)`
        : `${input.side.toUpperCase()} ${sizeCoin} ${meta.coin} @ ${entryPx} (no builder fee — not approved)`,
      payload: {
        orders: [
          {
            a: meta.assetIndex,
            b: input.side === 'buy',
            p: String(openPx),
            s: String(sizeCoin),
            r: false,
            t: { limit: { tif: 'Ioc' } },
          },
        ],
        grouping: 'na',
        ...(builderApproved
          ? {
              builder: {
                b: env.HYPERCOCO_BUILDER_ADDRESS,
                // f is in tenths of a bp; discounted for invited users (see
                // resolveBuilderFee). ≤ the user's approved maxFeeRate, so no re-approval.
                f: Math.round(builderFeeBps * 10),
              },
            }
          : {}),
      },
    },
  ];
  // For trigger orders (TP/SL), HL requires `p` (limit) to be set with
  // slippage room from `triggerPx` so the limit can actually match the
  // book once the trigger fires. Setting p === triggerPx is rejected as
  // "Order has invalid price". Pattern from HL's official Python SDK
  // examples/basic_tpsl.py:
  //   - closing a long  → sell: limit < trigger (we accept lower fill)
  //   - closing a short → buy:  limit > trigger (we accept higher fill)
  // 5% slippage matches their example and is wide enough to ride a
  // gap-down on stop-loss without being absurd.
  const TRIGGER_SLIPPAGE = 0.05;
  const limitFromTrigger = (triggerPx: number): number => {
    const raw = isLong ? triggerPx * (1 - TRIGGER_SLIPPAGE) : triggerPx * (1 + TRIGGER_SLIPPAGE);
    return roundPxToValid(raw, meta.szDecimals);
  };

  if (slPx != null) {
    const slLimitPx = limitFromTrigger(slPx);
    actions.push({
      step: 'stopLoss',
      description: `Reduce-only stop-loss trigger @ ${slPx.toFixed(2)} · limit @ ${slLimitPx.toFixed(2)}`,
      payload: {
        orders: [
          {
            a: meta.assetIndex,
            b: !isLong, // closing direction
            p: String(slLimitPx),
            s: String(sizeCoin),
            r: true,
            t: { trigger: { isMarket: true, triggerPx: String(slPx), tpsl: 'sl' } },
          },
        ],
        grouping: 'na',
      },
    });
  }
  if (tpPx != null) {
    const tpLimitPx = limitFromTrigger(tpPx);
    actions.push({
      step: 'takeProfit',
      description: `Reduce-only take-profit trigger @ ${tpPx.toFixed(2)} · limit @ ${tpLimitPx.toFixed(2)}`,
      payload: {
        orders: [
          {
            a: meta.assetIndex,
            b: !isLong, // closing direction
            p: String(tpLimitPx),
            s: String(sizeCoin),
            r: true,
            t: { trigger: { isMarket: true, triggerPx: String(tpPx), tpsl: 'tp' } },
          },
        ],
        grouping: 'na',
      },
    });
  }

  const now = Date.now();
  const plan: TradePlan = {
    id: randomUUID(),
    network: env.HL_MAINNET ? 'mainnet' : 'testnet',
    intent: 'open',
    createdAt: now,
    expiresAt: now + PLAN_TTL_MS,
    status: 'pending',
    blocked,
    input,
    coinMeta: meta,
    derived: {
      side: isLong ? 'long' : 'short',
      sizeCoin,
      sizeUsd,
      entryPx,
      leverage,
      marginUsed,
      approxLiqPx: liqPx,
      builderFeeUsd,
      builderFeeBps,
      takeProfitPx: tpPx,
      stopLossPx: slPx,
      accountValueBefore: totalEquity,
      marginUsageRatioBefore: summary.perp.marginUsageRatio,
      marginUsageRatioAfter,
    },
    warnings,
    actions,
  };

  return plan;
}

export interface PlanClosePositionInput {
  address: string;
  coin: string;
  /** 1.0 = full close (default). 0.5 = close half. Min 0.01. */
  sizeFraction?: number;
  /** Exact base-asset amount to close. Takes precedence over sizeFraction. */
  sizeCoin?: number;
}

/**
 * Plan a close of an existing perp position. Critical: the close direction is
 * computed FROM the live position, not from the AI — long → sell to close,
 * short → buy to close. This prevents the LLM from getting the direction
 * wrong (and accidentally doubling exposure when it tried to use plan_trade
 * for closing). The order is `reduceOnly: true` so even if size/direction
 * somehow slipped past, HL would reject rather than open new exposure.
 */
export async function planClosePosition(
  input: PlanClosePositionInput,
  client: HlTradingClient = new HlTradingClient(),
): Promise<TradePlan> {
  const positions = await getPositions(input.address);
  const position = positions.find((p) => p.coin.toUpperCase() === input.coin.toUpperCase());
  if (!position) {
    throw new NoPositionError(input.coin, input.address);
  }

  const meta = await client.getCoinMeta(position.coin);
  const isLong = position.side === 'long';
  const closeBuy = !isLong; // long → sell to close; short → buy to close
  const fullSize = Math.abs(Number(position.size));
  const requestedSize =
    input.sizeCoin == null
      ? fullSize * Math.max(0.01, Math.min(1, input.sizeFraction ?? 1))
      : Math.max(0, Math.min(fullSize, input.sizeCoin));
  const sizeCoin = roundSize(requestedSize, meta.szDecimals);

  const entryPx = roundPxToValid(Number(meta.markPx), meta.szDecimals);
  const sizeUsd = sizeCoin * entryPx;
  // Marketable IOC in the closing direction. Buy-to-close: cross 1% above mark.
  // Sell-to-close: cross 1% below mark.
  const closePx = roundPxToValid(closeBuy ? entryPx * 1.01 : entryPx * 0.99, meta.szDecimals);

  const { builderApproved, builderFeeBps } = await resolveBuilderFee(input.address);
  const builderFeeUsd = (sizeUsd * builderFeeBps) / 10_000;

  const warnings: PlanWarning[] = [];
  let blocked = false;
  if (sizeCoin <= 0) {
    blocked = true;
    warnings.push({
      code: 'INVALID_SIZE',
      message: `Computed close size ${sizeCoin} <= 0 for ${input.coin}.`,
    });
  }
  // NO min-order check here: this is a reduceOnly close (r:true below), and HL
  // EXEMPTS reduceOnly/close orders from the $10 minimum (verified in live
  // trading — see reference_hyperliquid_trading_mechanics). The old check
  // wrongly blocked closing dust positions (< $10), trapping users who could
  // never exit a small leftover position. Opening still enforces MIN_ORDER_USD
  // (in planTrade) — that's where the protocol minimum actually applies.

  const leverage = position.leverage.value;
  const isCross = position.leverage.type === 'cross';

  const actions: TradeActionPlan[] = [
    {
      step: 'updateLeverage',
      description: `(no-op) ${meta.coin} leverage stays ${leverage}x ${isCross ? 'cross' : 'isolated'}`,
      payload: { asset: meta.assetIndex, isCross, leverage },
    },
    {
      step: 'order',
      description: `Close ${isLong ? 'long' : 'short'} ${sizeCoin} ${meta.coin} via reduceOnly market (${closeBuy ? 'BUY' : 'SELL'} @ ~${closePx})`,
      payload: {
        orders: [
          {
            a: meta.assetIndex,
            b: closeBuy,
            p: String(closePx),
            s: String(sizeCoin),
            r: true, // reduceOnly — the load-bearing flag for safety
            t: { limit: { tif: 'Ioc' } },
          },
        ],
        grouping: 'na',
        ...(builderApproved
          ? {
              builder: {
                b: env.HYPERCOCO_BUILDER_ADDRESS,
                // f is in tenths of a bp; discounted for invited users (see
                // resolveBuilderFee). ≤ the user's approved maxFeeRate, so no re-approval.
                f: Math.round(builderFeeBps * 10),
              },
            }
          : {}),
      },
    },
  ];

  const now = Date.now();
  const syntheticInput: PlanTradeInput = {
    address: input.address,
    coin: input.coin,
    side: closeBuy ? 'buy' : 'sell',
    sizeCoin,
    leverage,
  };
  return {
    id: randomUUID(),
    network: env.HL_MAINNET ? 'mainnet' : 'testnet',
    intent: 'close',
    createdAt: now,
    expiresAt: now + PLAN_TTL_MS,
    status: 'pending',
    blocked,
    input: syntheticInput,
    coinMeta: meta,
    derived: {
      // side = the position direction being unwound (the ORDER is in the opposite direction).
      side: position.side,
      sizeCoin,
      sizeUsd,
      entryPx,
      leverage,
      marginUsed: 0, // closing releases margin, doesn't add
      approxLiqPx: 0, // n/a for a close
      builderFeeUsd,
      builderFeeBps,
      takeProfitPx: null,
      stopLossPx: null,
      accountValueBefore: 0,
      marginUsageRatioBefore: null,
      marginUsageRatioAfter: 0,
    },
    warnings,
    actions,
  };
}

export { PLAN_TTL_MS };
