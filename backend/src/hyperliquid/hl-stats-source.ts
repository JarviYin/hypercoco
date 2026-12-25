import { logger } from '../lib/logger.js';

/**
 * Fallback leaderboard source: Hyperliquid's own public stats-data endpoint.
 *
 * No auth and no rate limit (unlike HyperTracker's FREE 100 req/day cap), so
 * this keeps the board fresh when the primary provider is rate-limited or
 * down. The catch: it returns the FULL leaderboard (~15MB, tens of thousands
 * of rows), so we fetch once, sort by all-time PnL, and keep only the top N.
 *
 * Fields are sparser than HyperTracker's: HL gives equity + per-window
 * PnL/volume/ROI but no cohort, bias, rank, openValue or wallet age. The
 * caller derives the cohort and leaves the rest null.
 */

const HL_STATS_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';
const DEFAULT_TIMEOUT_MS = 90_000;

export interface HlStatsWallet {
  address: string;
  perpEquity: number;
  pnlDay: number;
  pnlWeek: number;
  pnlMonth: number;
  pnlAllTime: number;
  volumeDay: number;
  volumeWeek: number;
  volumeMonth: number;
  volumeAllTime: number;
  pnlPercentAllTime: number;
  /** Window ROI as a fraction (0.05 = 5%). */
  roiDay: number;
  roiWeek: number;
  roiMonth: number;
  /** Hyperliquid L1 display name when the wallet published one. */
  displayName: string | null;
}

interface WindowPerf {
  pnl: string;
  roi: string;
  vlm: string;
}
interface HlRawRow {
  ethAddress: string;
  displayName?: string | null;
  accountValue: string;
  // [["day", {...}], ["week", {...}], ["month", {...}], ["allTime", {...}]]
  windowPerformances: [string, WindowPerf][];
}

export async function fetchHlStatsTopWallets(
  limit = 100,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<HlStatsWallet[]> {
  const mapped = await fetchHlStatsWallets(timeoutMs);
  mapped.sort((a, b) => b.pnlAllTime - a.pnlAllTime);
  logger.info(
    { kept: Math.min(limit, mapped.length) },
    'hl-stats: fetched and ranked fallback leaderboard',
  );
  return mapped.slice(0, limit);
}

/** Candidate union for specialty discovery: monthly PnL, monthly volume and
 * all-time PnL each contribute wallets. This avoids treating one historical
 * jackpot as proof of current market expertise. */
export async function fetchHlStatsCandidateWallets(
  limit = 500,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<HlStatsWallet[]> {
  const mapped = await fetchHlStatsWallets(timeoutMs);
  const perRanking = Math.max(1, Math.ceil(limit / 3));
  const rankings = [
    [...mapped].sort((a, b) => b.pnlMonth - a.pnlMonth),
    [...mapped].sort((a, b) => b.volumeMonth - a.volumeMonth),
    [...mapped].sort((a, b) => b.pnlAllTime - a.pnlAllTime),
  ];
  const byAddress = new Map<string, HlStatsWallet>();
  for (const ranking of rankings) {
    for (const wallet of ranking.slice(0, perRanking)) byAddress.set(wallet.address, wallet);
  }
  const candidates = [...byAddress.values()]
    .sort((a, b) => b.volumeMonth - a.volumeMonth)
    .slice(0, limit);
  logger.info(
    { total: mapped.length, candidates: candidates.length },
    'hl-stats: built specialty candidate union',
  );
  return candidates;
}

/** The full mapped leaderboard universe (tens of thousands of rows). */
export function fetchHlStatsUniverse(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<HlStatsWallet[]> {
  return fetchHlStatsWallets(timeoutMs);
}

async function fetchHlStatsWallets(timeoutMs: number): Promise<HlStatsWallet[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(HL_STATS_URL, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HL stats-data HTTP ${res.status}`);
    }
    const json = (await res.json()) as { leaderboardRows?: HlRawRow[] };
    const rows = json.leaderboardRows ?? [];
    const mapped: HlStatsWallet[] = [];
    for (const row of rows) {
      const w = mapRow(row);
      if (w) mapped.push(w);
    }
    logger.info({ total: rows.length, valid: mapped.length }, 'hl-stats: fetched leaderboard');
    return mapped;
  } finally {
    clearTimeout(timer);
  }
}

function findWindow(row: HlRawRow, key: string): WindowPerf | null {
  const entry = row.windowPerformances?.find(([k]) => k === key);
  return entry ? entry[1] : null;
}

function num(v: string | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// pnlPercentAllTime is stored as Decimal(10,4) (absolute value must stay
// below 10^6). Some HL wallets have a tiny cost basis and astronomical
// all-time ROI, so clamp the percentage to fit the column.
function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-999_999, Math.min(999_999, v));
}

function mapRow(row: HlRawRow): HlStatsWallet | null {
  if (!row?.ethAddress) return null;
  const day = findWindow(row, 'day');
  const week = findWindow(row, 'week');
  const month = findWindow(row, 'month');
  const all = findWindow(row, 'allTime');
  return {
    address: row.ethAddress.toLowerCase(),
    perpEquity: num(row.accountValue),
    pnlDay: num(day?.pnl),
    pnlWeek: num(week?.pnl),
    pnlMonth: num(month?.pnl),
    pnlAllTime: num(all?.pnl),
    volumeDay: num(day?.vlm),
    volumeWeek: num(week?.vlm),
    volumeMonth: num(month?.vlm),
    volumeAllTime: num(all?.vlm),
    // HL gives ROI as a fraction (0.0522 = 5.22%); store as a percentage to
    // match HyperTracker's pnlPercentAllTime.
    pnlPercentAllTime: clampPct(num(all?.roi) * 100),
    roiDay: num(day?.roi),
    roiWeek: num(week?.roi),
    roiMonth: num(month?.roi),
    displayName:
      typeof row.displayName === 'string' && row.displayName.trim()
        ? row.displayName.trim().slice(0, 64)
        : null,
  };
}
