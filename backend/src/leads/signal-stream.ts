import { isHip3RwaCoin } from './hip3-rwa.js';
import { KOL_REGISTRY, kolBadge } from './kol-registry.js';
import type { KolBadge } from './kol-registry.js';
import { readDisplayNames, readLeadMetas } from './lead-meta.js';
import { loadScoredPool, rankWallets } from './leaderboard-service.js';
import type { SignalAction } from './steady-alpha.js';

const CACHE_TTL_MS = 15_000;
const MAX_SIGNALS = 60;
const SIGNAL_WINDOW_MS = 48 * 3_600_000;
const WALLET_POOL = 30;
const HOLD_FILL_THRESHOLD = 12;
const MAX_PER_ADDRESS = 2;

export interface StreamSignal {
  id: string;
  time: string;
  ts: number;
  address: string;
  displayName: string | null;
  kol: KolBadge | null;
  coin: string;
  side: 'LONG' | 'SHORT';
  action: SignalAction;
  notionalUsd: number;
  price: number;
  leverage: number | null;
  sharpeRatio: number | null;
  steadyAlphaScore: number;
}

const cached = new Map<
  string,
  { at: number; payload: { signals: StreamSignal[]; updatedAt: string } }
>();

/**
 * Recent real fills / position changes across the top steady-alpha wallets and
 * the live verified KOLs. Reads only the Redis enrichment (refreshed by the
 * background enricher), so serving it costs zero Hyperliquid requests.
 */
export async function buildSignalStream(
  now = Date.now(),
  opts: { assetClass?: 'rwa' | 'all' } = {},
) {
  const assetClass = opts.assetClass ?? 'all';
  const hit = cached.get(assetClass);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.payload;

  const pool = await loadScoredPool('steady_alpha');
  const top = rankWallets(pool, 'steady_alpha', 'steadyAlpha').slice(0, WALLET_POOL);
  const kolAddresses = KOL_REGISTRY.filter((k) => k.tier === 'A').map((k) => k.address);
  const kolPool = await loadScoredPool('kol_verified');
  const kolRows = kolPool.filter((w) => kolAddresses.includes(w.row.address));
  const wallets = new Map(top.map((w) => [w.row.address, w]));
  for (const w of kolRows) wallets.set(w.row.address, w);

  const addresses = [...wallets.keys()];
  const [metas, names] = await Promise.all([readLeadMetas(addresses), readDisplayNames(addresses)]);

  const rawSignals: StreamSignal[] = [];
  for (const [address, wallet] of wallets) {
    const meta = metas.get(address);
    if (!meta) continue;
    const kol = kolBadge(address);
    const displayName = names.get(address) ?? kol?.kolName ?? null;
    for (const signal of meta.signals) {
      if (now - signal.time > SIGNAL_WINDOW_MS) continue;
      rawSignals.push({
        id: `${address}:${signal.id}`,
        time: new Date(signal.time).toISOString(),
        ts: signal.time,
        address,
        displayName,
        kol,
        coin: signal.coin,
        side: signal.side,
        action: signal.action,
        notionalUsd: signal.notionalUsd,
        price: signal.price,
        leverage: signal.leverage,
        sharpeRatio: meta.sharpeRatio,
        steadyAlphaScore: wallet.extras.steadyAlphaScore,
      });
    }
  }

  rawSignals.sort((a, b) => b.ts - a.ts);

  // Enforce stream diversity: max 1 signal per (address, coin) and max 2 per address
  // so one trader slicing multiple fills never monopolizes the tape.
  const signals: StreamSignal[] = [];
  const seenAddrCoin = new Set<string>();
  const countByAddr = new Map<string, number>();
  const pushDiverse = (item: StreamSignal): void => {
    const acKey = `${item.address}:${item.coin}`;
    const addrCount = countByAddr.get(item.address) ?? 0;
    if (seenAddrCoin.has(acKey) || addrCount >= MAX_PER_ADDRESS) return;
    seenAddrCoin.add(acKey);
    countByAddr.set(item.address, addrCount + 1);
    signals.push(item);
  };
  for (const s of rawSignals) pushDiverse(s);

  if (signals.length < HOLD_FILL_THRESHOLD) {
    // Quiet tape: surface current open books of the strongest wallets as HOLD.
    for (const wallet of top.slice(0, 15)) {
      const addr = wallet.row.address;
      const meta = metas.get(addr);
      if (!meta) continue;
      const kol = kolBadge(addr);
      const displayName = names.get(addr) ?? kol?.kolName ?? null;
      for (const position of meta.positions.slice(0, 3)) {
        pushDiverse({
          id: `${addr}:hold:${position.coin}`,
          time: new Date(meta.updatedAt).toISOString(),
          ts: meta.updatedAt,
          address: addr,
          displayName,
          kol,
          coin: position.coin,
          side: position.side,
          action: 'HOLD',
          notionalUsd: position.notionalUsd,
          price: position.markPx,
          leverage: position.leverage,
          sharpeRatio: meta.sharpeRatio,
          steadyAlphaScore: wallet.extras.steadyAlphaScore,
        });
      }
    }
  }

  signals.sort((a, b) => {
    if (assetClass === 'rwa') {
      const aRwa = isHip3RwaCoin(a.coin) ? 1 : 0;
      const bRwa = isHip3RwaCoin(b.coin) ? 1 : 0;
      if (aRwa !== bRwa) return bRwa - aRwa;
    }
    return b.ts - a.ts;
  });
  const payload = {
    signals: signals.slice(0, MAX_SIGNALS),
    updatedAt: new Date(now).toISOString(),
  };
  cached.set(assetClass, { at: now, payload });
  return payload;
}

export function clearSignalStreamCache(): void {
  cached.clear();
}
