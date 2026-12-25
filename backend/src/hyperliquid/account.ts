import type { Hex } from '@nktkas/hyperliquid/types';
import { env } from '../lib/env.js';
import { withHlReadCache } from '../lib/hl-read-cache.js';
import { type HlTrafficClass, hlUserFillsWeight } from '../lib/hl-request-gate.js';
import { withRetry429 } from '../lib/retry.js';
import { HlAccountClient } from './account-client.js';

const ACCOUNT_READ_CACHE_MS = 10_000;
/** Hyperliquid documents a 2,000-fill page and a 10,000 most-recent-fill retention ceiling. */
export const USER_FILLS_PAGE_SIZE = 2_000;
export const USER_FILLS_RETENTION_LIMIT = 10_000;

function accountRead<T>(
  cacheable: boolean,
  key: string,
  read: () => Promise<T>,
  traffic: HlTrafficClass = 'interactive',
): Promise<T> {
  return cacheable ? withHlReadCache(key, ACCOUNT_READ_CACHE_MS, read, traffic) : read();
}

export interface PositionView {
  coin: string;
  side: 'long' | 'short';
  size: string;
  entryPx: string;
  positionValue: string;
  unrealizedPnl: string;
  returnOnEquity: string;
  liquidationPx: string | null;
  marginUsed: string;
  maxLeverage: number;
  leverage: { type: 'cross' | 'isolated'; value: number };
  funding: { allTime: string; sinceOpen: string };
}

export interface OpenOrderView {
  coin: string;
  side: 'buy' | 'sell';
  oid: number;
  limitPx: string;
  origSize: string;
  remainingSize: string;
  reduceOnly: boolean;
  triggerCondition?: string;
  orderType: string;
  /** Trigger price for stop/take-profit orders (string number; '0' when not a trigger). */
  triggerPx?: string;
  isTrigger?: boolean;
  timestamp: number;
}

export interface FillView {
  coin: string;
  side: 'buy' | 'sell';
  px: string;
  size: string;
  closedPnl: string;
  direction: string; // e.g. "Open Long", "Close Short"
  feeToken: string;
  fee: string;
  time: number;
  hash: Hex;
  oid: number;
  /** Hyperliquid's unique fill/partial-fill identifier. Older fixtures may not have one. */
  tid?: number;
}

export type FillWindowCompleteness =
  | 'complete'
  | 'retention_limit'
  | 'page_limit'
  | 'non_progressing_page';

export interface FillWindowResult {
  fills: FillView[];
  requestedStartTime: number;
  requestedEndTime: number;
  coverageFrom: number | null;
  coverageTo: number | null;
  pagesFetched: number;
  rawFillsFetched: number;
  uniqueFillsFetched: number;
  fullWindow: boolean;
  completeness: FillWindowCompleteness;
  /** True when the documented 10,000-fill retention ceiling blocked proof of the requested window. */
  retentionLimitReached: boolean;
}

export interface SpotTokenBalance {
  coin: string;
  total: string;
  entryNtl: string;
}

export interface VaultEntry {
  vaultAddress: string;
  equity: number;
}

export interface AccountSummary {
  address: string;
  /**
   * Total equity across perp + spot + vault, in USD. Authoritative because
   * HL's own `portfolio` endpoint produces it (matching the "统一账户" /
   * portfolio-margin view users see in the HL UI). When the user keeps
   * collateral in spot rather than perp, perp.accountValue is 0 but
   * totalEquity reflects the real position — use this everywhere we used
   * to use perp.accountValue.
   */
  totalEquity: number;
  perp: {
    accountValue: string;
    totalNtlPos: string;
    totalRawUsd: string;
    totalMarginUsed: string;
    withdrawable: string;
    /** totalMarginUsed / totalEquity — the cross-pool denominator. */
    marginUsageRatio: number | null;
    positionCount: number;
  };
  spot: {
    /** Spot USDC, which counts as perp cross-collateral in unified mode. */
    usdcBalance: number;
    /** All non-zero non-USDC spot tokens (display only). */
    tokens: SpotTokenBalance[];
  };
  vault: {
    /** Sum of equities across vaults the user is in (e.g. HLP). */
    totalEquity: number;
    entries: VaultEntry[];
  };
  /**
   * HIP-3 stock/commodity (xyz builder dex) account. Its margin lives in a
   * SEPARATE clearinghouse that HL's `portfolio` endpoint does NOT include,
   * so it must be added to totalEquity explicitly. `accountValue` is 0 for
   * users who never traded stocks.
   */
  stock: {
    accountValue: number;
    withdrawable: number;
    positionCount: number;
  };
  /**
   * Effective free collateral usable for new perp positions, in USD.
   * = perp.accountValue + spot.usdcFree (total − hold) − perp.totalMarginUsed
   * Vault equity is excluded (separate pool, not auto-cross). Non-USDC spot
   * tokens are excluded (HL only crosses certain whitelisted ones; safer
   * to ignore than over-promise).
   */
  perpCollateralAvailable: number;
  /**
   * HL account abstraction mode (ground truth from the chain), one of:
   * 'unifiedAccount' (HL DEFAULT — a single USDC pool that auto-crosses
   * perp/spot/stock; the user NEVER needs to move funds between slots),
   * 'default' (standard, slot-isolated), 'disabled' | 'dexAbstraction' |
   * 'portfolioMargin', or 'unknown' (query failed → assume unified, do not
   * invent isolation). The AI MUST read this before saying anything about funds
   * being "isolated" or needing a manual transfer. Almost every user is
   * unifiedAccount; telling a unified user to 划转/transfer between spot/perp/
   * stock is factually wrong (their funds are already shared).
   */
  accountMode: string;
  /**
   * What the user can actually take out: perp.withdrawable + free spot USDC
   * (total − hold). perp.withdrawable alone only covers the PERP slot and
   * reads $0 for unified-mode accounts and spot-funded standard accounts —
   * use THIS for any "可提/withdrawable" display.
   */
  withdrawableTotal: number;
  fetchedAt: number;
}

const toEvm = (addr: string): Hex => addr.toLowerCase() as Hex;

/**
 * Read the account abstraction mode via a raw info POST. Done with fetch (not
 * the SDK) because `userAbstraction` only exists in @nktkas/hyperliquid 0.31+
 * and this skill is pinned to 0.24. The endpoint returns a bare JSON string,
 * e.g. "unifiedAccount". Best-effort: any failure → 'unknown' so it never fails
 * the whole account read (and the AI is told to assume unified on 'unknown').
 */
async function fetchAccountMode(user: Hex): Promise<string> {
  try {
    const res = await fetch(`${env.HL_HTTP_URL}/info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'userAbstraction', user }),
    });
    if (res.status === 429) throw new Error('429 Too Many Requests: userAbstraction');
    if (!res.ok) return 'unknown';
    const mode = (await res.json()) as unknown;
    return typeof mode === 'string' ? mode : 'unknown';
  } catch {
    return 'unknown';
  }
}

function ratio(numerator: string, denominator: string): number | null {
  const n = Number(numerator);
  const d = Number(denominator);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return null;
  return n / d;
}

export async function getPortfolio(
  address: string,
  client?: HlAccountClient,
  opts: { traffic?: HlTrafficClass } = {},
): Promise<Awaited<ReturnType<HlAccountClient['info']['portfolio']>>> {
  const user = toEvm(address);
  const cacheable = client == null;
  const accountClient = client ?? new HlAccountClient();
  return accountRead(
    cacheable,
    `account:${user}:portfolio`,
    () =>
      withRetry429(() => accountClient.info.portfolio({ user }), {
        label: 'getAccountSummary.portfolio',
        traffic: opts.traffic,
        weight: 20,
        retryTimeout: true,
      }),
    opts.traffic,
  );
}

export async function getAccountSummary(
  address: string,
  client?: HlAccountClient,
  opts: { traffic?: HlTrafficClass; lightweight?: boolean; includePortfolio?: boolean } = {},
): Promise<AccountSummary> {
  const user = toEvm(address);
  const cacheable = client == null;
  const accountClient = client ?? new HlAccountClient();
  const lightweight = Boolean(opts.lightweight);
  const includePortfolio = !lightweight || Boolean(opts.includePortfolio);
  // Fan out the account components needed for the unified summary. Each call
  // passes through the process-wide gate so interactive queries stay ahead of
  // batch history work and transient 429s share one cooldown.
  // When `lightweight: true` (leaderboard / KOL / drawer previews), skip the
  // weight-20 endpoints (vault, userAbstraction, and portfolio unless
  // `includePortfolio: true`) and compute trading equity directly from perp +
  // spot USDC + stock (weight 6, or weight 2 when perp + stock are warm).
  const [perpState, spotState, vaults, portfolio, stockState, accountMode] = await Promise.all([
    accountRead(
      cacheable,
      `account:${user}:perp`,
      () =>
        withRetry429(() => accountClient.info.clearinghouseState({ user }), {
          label: 'getAccountSummary.perp',
          traffic: opts.traffic,
          weight: 2,
          retryTimeout: true,
        }),
      opts.traffic,
    ),
    accountRead(
      cacheable,
      `account:${user}:spot`,
      () =>
        withRetry429(() => accountClient.info.spotClearinghouseState({ user }), {
          label: 'getAccountSummary.spot',
          traffic: opts.traffic,
          weight: 2,
          retryTimeout: true,
        }),
      opts.traffic,
    ),
    lightweight
      ? Promise.resolve([] as Array<{ vaultAddress: string; equity: string }>)
      : accountRead(
          cacheable,
          `account:${user}:vault`,
          () =>
            withRetry429(() => accountClient.info.userVaultEquities({ user }), {
              label: 'getAccountSummary.vault',
              traffic: opts.traffic,
              weight: 20,
              retryTimeout: true,
            }),
          opts.traffic,
        ),
    !includePortfolio
      ? Promise.resolve([] as Array<[string, { accountValueHistory?: Array<[number, string]> }]>)
      : accountRead(
          cacheable,
          `account:${user}:portfolio`,
          () =>
            withRetry429(() => accountClient.info.portfolio({ user }), {
              label: 'getAccountSummary.portfolio',
              traffic: opts.traffic,
              weight: 20,
              retryTimeout: true,
            }),
          opts.traffic,
        ),
    // HIP-3 stock dex (xyz) — separate clearinghouse, NOT in portfolio totals.
    // Best-effort: a builder-dex hiccup must not fail the whole account read.
    accountRead(
      cacheable,
      `account:${user}:stock`,
      () =>
        withRetry429(() => accountClient.info.clearinghouseState({ user, dex: 'xyz' }), {
          label: 'getAccountSummary.stock',
          traffic: opts.traffic,
          weight: 2,
          retryTimeout: true,
        }),
      opts.traffic,
    ).catch(() => null),
    // Account mode (ground truth so the AI never invents slot-isolation).
    lightweight
      ? Promise.resolve('unknown')
      : accountRead(
          cacheable,
          `account:${user}:mode`,
          () =>
            withRetry429(() => fetchAccountMode(user), {
              label: 'getAccountSummary.mode',
              traffic: opts.traffic,
              weight: 20,
              retryTimeout: true,
            }),
          opts.traffic,
        ),
  ]);

  const perpSummary = perpState.crossMarginSummary;
  const perpAccountValue = Number(perpSummary.accountValue) || 0;
  const perpMarginUsed = Number(perpSummary.totalMarginUsed) || 0;

  // Spot breakdown: USDC counts as collateral; everything else is display.
  let usdcBalance = 0;
  let usdcHold = 0; // USDC reserved (open spot orders AND stock-position margin)
  let usdcFree = 0; // total − hold: the part not locked
  const spotTokens: SpotTokenBalance[] = [];
  for (const b of spotState.balances) {
    const total = Number(b.total);
    if (!Number.isFinite(total) || total === 0) continue;
    if (b.coin === 'USDC') {
      usdcBalance = total;
      usdcHold = Number(b.hold) || 0;
      usdcFree = Math.max(0, total - usdcHold);
      continue;
    }
    spotTokens.push({ coin: b.coin, total: b.total, entryNtl: b.entryNtl });
  }

  // Vault breakdown — userVaultEquities is the only HL endpoint exposing
  // per-vault equity for the *user* (vs vaultDetails for vault meta).
  const vaultEntries: VaultEntry[] = vaults.map((v) => ({
    vaultAddress: v.vaultAddress,
    equity: Number(v.equity) || 0,
  }));
  const vaultTotalEquity = vaultEntries.reduce((s, v) => s + v.equity, 0);

  // Stock (xyz) account — separate clearinghouse, excluded from HL's portfolio
  // totals. But its margin can be collateralized two ways:
  //  - UNIFIED account (HL default): the stock margin is a HOLD on spot USDC,
  //    which is ALREADY in portfolio_day. Adding the full stock accountValue
  //    would double-count that collateral (live bug: 232 showed $1848 instead
  //    of ~$1195 — the held $652 counted twice). Live-verified: spot USDC
  //    hold == xyz totalMarginUsed exactly.
  //  - STANDARD account: USDC is physically moved into the xyz dex (left spot),
  //    so it's NOT in portfolio_day and the full accountValue is new.
  // The overlap already in portfolio_day = the spot USDC held to back stock
  // margin = min(usdcHold, stockMarginUsed). Subtract it so both modes are
  // correct: unified nets to just the stock PnL, standard adds the moved funds.
  const stockSummary = stockState?.marginSummary;
  const stockAccountValue = Number(stockSummary?.accountValue) || 0;
  const stockMarginUsed = Number(stockSummary?.totalMarginUsed) || 0;
  const stockCollateralInSpot = Math.min(usdcHold, stockMarginUsed);
  const stockWithdrawable = Number(stockState?.withdrawable) || 0;
  const stockPositionCount = stockState?.assetPositions.length ?? 0;

  // HL's portfolio API returns periods [["day", {...}], ["week", ...], ...]
  // where the non-perpXxx windows are the unified (perp+spot+vault) view.
  // We trust this over our own summation because HL marks spot tokens at
  // market in the aggregate; we don't have spot mark prices wired here.
  let unifiedEquity = perpAccountValue + usdcBalance + vaultTotalEquity;
  for (const [window, payload] of portfolio) {
    if (window !== 'day') continue;
    const hist = payload.accountValueHistory;
    const last = hist?.[hist.length - 1];
    if (last) {
      const v = Number(last[1]);
      if (Number.isFinite(v)) unifiedEquity = v;
    }
    break;
  }
  // Add the stock account, minus the collateral already counted in
  // portfolio_day (the held spot USDC) — see stockCollateralInSpot above.
  const totalEquity = unifiedEquity + stockAccountValue - stockCollateralInSpot;

  // Use usdcFree (total − hold) so USDC reserved for HIP-3 stock margin or open
  // spot orders is never double-counted as free perp collateral.
  const perpCollateralAvailable = Math.max(0, perpAccountValue + usdcFree - perpMarginUsed);

  return {
    address: address.toLowerCase(),
    totalEquity,
    perp: {
      accountValue: perpSummary.accountValue,
      totalNtlPos: perpSummary.totalNtlPos,
      totalRawUsd: perpSummary.totalRawUsd,
      totalMarginUsed: perpSummary.totalMarginUsed,
      withdrawable: perpState.withdrawable,
      marginUsageRatio:
        totalEquity > 0
          ? perpMarginUsed / totalEquity
          : ratio(perpSummary.totalMarginUsed, perpSummary.accountValue),
      positionCount: perpState.assetPositions.length,
    },
    spot: { usdcBalance, tokens: spotTokens },
    vault: { totalEquity: vaultTotalEquity, entries: vaultEntries },
    stock: {
      accountValue: stockAccountValue,
      withdrawable: stockWithdrawable,
      positionCount: stockPositionCount,
    },
    perpCollateralAvailable,
    accountMode,
    withdrawableTotal: (Number(perpState.withdrawable) || 0) + usdcFree + stockWithdrawable,
    fetchedAt: Date.now(),
  };
}

export async function getPositions(
  address: string,
  client?: HlAccountClient,
  opts?: { strictStock?: boolean; traffic?: HlTrafficClass },
): Promise<PositionView[]> {
  const user = toEvm(address);
  const cacheable = client == null;
  const accountClient = client ?? new HlAccountClient();
  // Stock (HIP-3 xyz) positions live in their own clearinghouse — read both
  // or the AI can't see/close stock positions. Default is best-effort: a
  // builder-dex hiccup must not blank core positions in an account view.
  //
  // strictStock (copy engine): when the stock leg fails, THROW instead of
  // silently dropping it. A dropped leg makes a lead's stock positions vanish
  // from the snapshot, the diff reads it as a CLOSE, and the engine force-closes
  // the follower's real position. Failing loudly lets the caller skip the tick.
  // (Verified: xyz clearinghouseState returns empty for no-stock accounts and
  // only rejects on genuine API errors, so this never over-skips.)
  const stockRead = accountRead(
    cacheable,
    `account:${user}:stock`,
    () =>
      withRetry429(() => accountClient.info.clearinghouseState({ user, dex: 'xyz' }), {
        label: 'getPositions.stock',
        traffic: opts?.traffic,
        weight: 2,
        retryTimeout: true,
      }),
    opts?.traffic,
  );
  const [core, stock] = await Promise.all([
    accountRead(
      cacheable,
      `account:${user}:perp`,
      () =>
        withRetry429(() => accountClient.info.clearinghouseState({ user }), {
          label: 'getPositions.perp',
          traffic: opts?.traffic,
          weight: 2,
          retryTimeout: true,
        }),
      opts?.traffic,
    ),
    stockRead.catch((err) => {
      if (opts?.strictStock) throw err;
      return null;
    }),
  ]);
  const assetPositions = [...core.assetPositions, ...(stock?.assetPositions ?? [])];
  return assetPositions.map((ap) => {
    const p = ap.position;
    const sizeNum = Number(p.szi);
    return {
      coin: p.coin,
      side: sizeNum >= 0 ? 'long' : 'short',
      size: p.szi,
      entryPx: p.entryPx,
      positionValue: p.positionValue,
      unrealizedPnl: p.unrealizedPnl,
      returnOnEquity: p.returnOnEquity,
      liquidationPx: p.liquidationPx,
      marginUsed: p.marginUsed,
      maxLeverage: p.maxLeverage,
      leverage: {
        type: p.leverage.type,
        value: p.leverage.value,
      },
      funding: {
        allTime: p.cumFunding.allTime,
        sinceOpen: p.cumFunding.sinceOpen,
      },
    };
  });
}

export async function getOpenOrders(
  address: string,
  client?: HlAccountClient,
  opts: { traffic?: HlTrafficClass } = {},
): Promise<OpenOrderView[]> {
  const user = toEvm(address);
  const accountClient = client ?? new HlAccountClient();
  // Open orders are per-dex — include the stock dex (best-effort) so stock
  // limit/TP/SL orders are visible to the AI.
  const [coreOrders, stockOrders] = await Promise.all([
    withRetry429(() => accountClient.info.frontendOpenOrders({ user }), {
      label: 'getOpenOrders.perp',
      traffic: opts.traffic,
      weight: 20,
      retryTimeout: true,
    }),
    withRetry429(() => accountClient.info.frontendOpenOrders({ user, dex: 'xyz' }), {
      label: 'getOpenOrders.stock',
      traffic: opts.traffic,
      weight: 20,
      retryTimeout: true,
    }).catch(() => []),
  ]);
  const orders = [...coreOrders, ...stockOrders];
  return orders.map((o) => ({
    coin: o.coin,
    side: o.side === 'B' ? 'buy' : 'sell',
    oid: o.oid,
    limitPx: o.limitPx,
    origSize: o.origSz,
    remainingSize: o.sz,
    reduceOnly: o.reduceOnly,
    triggerCondition: o.triggerCondition ?? undefined,
    orderType: o.orderType,
    triggerPx: o.triggerPx,
    isTrigger: o.isTrigger,
    timestamp: o.timestamp,
  }));
}

function mapFill(f: Awaited<ReturnType<HlAccountClient['info']['userFills']>>[number]): FillView {
  return {
    coin: f.coin,
    side: f.side === 'B' ? 'buy' : 'sell',
    px: f.px,
    size: f.sz,
    closedPnl: f.closedPnl,
    direction: f.dir,
    feeToken: f.feeToken,
    fee: f.fee,
    time: f.time,
    hash: f.hash,
    oid: f.oid,
    tid: f.tid,
  };
}

function fillIdentity(fill: FillView): string {
  if (Number.isInteger(fill.tid)) return `tid:${fill.tid}`;
  return [fill.hash, fill.oid, fill.time, fill.coin, fill.size, fill.px, fill.direction].join(':');
}

/**
 * Reads a bounded historical window forwards. Hyperliquid returns the earliest
 * 2,000 fills in a requested range, so `startTime` must move after the newest
 * observed fill. A full 10,000-fill retention window is never presented as a
 * complete history without a terminal short page.
 */
export async function getFillsByTimeWindow(
  address: string,
  startTime: number,
  client: HlAccountClient = new HlAccountClient(),
  opts: { endTime?: number; maxPages?: number; traffic?: HlTrafficClass } = {},
): Promise<FillWindowResult> {
  const requestedEndTime = opts.endTime ?? Date.now();
  const maxPages = Math.min(
    Math.max(1, opts.maxPages ?? USER_FILLS_RETENTION_LIMIT / USER_FILLS_PAGE_SIZE),
    USER_FILLS_RETENTION_LIMIT / USER_FILLS_PAGE_SIZE,
  );
  const unique = new Map<string, FillView>();
  let cursorStartTime = startTime;
  let pagesFetched = 0;
  let dataPagesFetched = 0;
  let rawFillsFetched = 0;
  let completeness: FillWindowCompleteness = 'page_limit';

  while (cursorStartTime <= requestedEndTime && dataPagesFetched < maxPages) {
    const page = (
      await withRetry429(
        () =>
          client.info.userFillsByTime({
            user: toEvm(address),
            startTime: cursorStartTime,
            endTime: requestedEndTime,
            aggregateByTime: false,
          }),
        {
          label: 'getFillsByTimeWindow.page',
          traffic: opts.traffic,
          // Hyperliquid bills 20 base weight + 1 per 20 returned rows. Reserve
          // the base weight up front and reconcile actual row weight on return.
          weight: 20,
          actualWeight: hlUserFillsWeight,
          retryTimeout: true,
        },
      )
    ).map(mapFill);
    pagesFetched += 1;
    dataPagesFetched += 1;
    rawFillsFetched += page.length;
    for (const fill of page) unique.set(fillIdentity(fill), fill);

    if (page.length < USER_FILLS_PAGE_SIZE) {
      completeness = 'complete';
      break;
    }
    const newestTime = Math.max(...page.map((fill) => fill.time));
    if (!Number.isFinite(newestTime) || newestTime < cursorStartTime) {
      completeness = 'non_progressing_page';
      break;
    }
    // Before moving the inclusive start cursor, verify that a dense
    // same-millisecond boundary is not itself truncated by the API.
    const boundary = (
      await withRetry429(
        () =>
          client.info.userFillsByTime({
            user: toEvm(address),
            startTime: newestTime,
            endTime: newestTime,
            aggregateByTime: false,
          }),
        {
          label: 'getFillsByTimeWindow.boundary',
          traffic: opts.traffic,
          weight: 20,
          actualWeight: hlUserFillsWeight,
          retryTimeout: true,
        },
      )
    ).map(mapFill);
    pagesFetched += 1;
    rawFillsFetched += boundary.length;
    for (const fill of boundary) unique.set(fillIdentity(fill), fill);
    if (boundary.length >= USER_FILLS_PAGE_SIZE) {
      completeness = 'non_progressing_page';
      break;
    }
    // Boundary verification repeats fills, so the documented retention cap
    // must be evaluated against stable unique identifiers, never raw rows.
    if (unique.size >= USER_FILLS_RETENTION_LIMIT) {
      completeness = 'retention_limit';
      break;
    }
    if (newestTime >= requestedEndTime) {
      completeness = 'complete';
      break;
    }
    cursorStartTime = newestTime + 1;
  }

  const fills = [...unique.values()].sort(
    (a, b) => a.time - b.time || fillIdentity(a).localeCompare(fillIdentity(b)),
  );
  const coverageFrom = fills[0]?.time ?? null;
  const coverageTo = fills.at(-1)?.time ?? null;
  // A terminal short page proves the account has no omitted fills in the
  // requested [startTime, endTime] interval, even if it began trading later.
  const fullWindow = completeness === 'complete';
  return {
    fills,
    requestedStartTime: startTime,
    requestedEndTime,
    coverageFrom,
    coverageTo,
    pagesFetched,
    rawFillsFetched,
    uniqueFillsFetched: fills.length,
    fullWindow,
    completeness,
    retentionLimitReached: completeness === 'retention_limit',
  };
}

export async function getRecentFills(
  address: string,
  limit = 50,
  client: HlAccountClient = new HlAccountClient(),
  opts: { traffic?: HlTrafficClass; retryTimeout?: boolean } = {},
): Promise<FillView[]> {
  const fills = await withRetry429(
    () =>
      client.info.userFills({
        user: toEvm(address),
        aggregateByTime: false,
      }),
    {
      label: 'getRecentFills',
      traffic: opts.traffic,
      weight: 20,
      actualWeight: hlUserFillsWeight,
      retryTimeout: opts.retryTimeout ?? true,
    },
  );
  return fills.slice(0, limit).map(mapFill);
}

/**
 * Best available fills in [startTime, now], with bounded pagination and stable
 * deduplication. Call getFillsByTimeWindow when completeness matters: Hyperliquid
 * retains only the most recent 10,000 fills, so this array alone cannot prove that
 * a high-frequency account's requested window is complete.
 */
export async function getFillsByTime(
  address: string,
  startTime: number,
  client: HlAccountClient = new HlAccountClient(),
  opts: { traffic?: HlTrafficClass } = {},
): Promise<FillView[]> {
  return (await getFillsByTimeWindow(address, startTime, client, opts)).fills;
}
