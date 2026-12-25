import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import type { LeadMeta } from './steady-alpha.js';

/**
 * Redis-backed enrichment store for the v2.0 board. Keeping it in Redis means
 * the new metrics need no production schema migration; sharpe30d, winRate30d
 * and maxDrawdown30d are additionally mirrored into the existing SmartMoney
 * columns by the enricher.
 */

const META_PREFIX = 'lead:v2:meta:';
const NAMES_KEY = 'lead:v2:names';
const META_TTL_SECONDS = 3 * 24 * 3600;

const metaKey = (address: string): string => `${META_PREFIX}${address.toLowerCase()}`;

export async function readLeadMetas(addresses: readonly string[]): Promise<Map<string, LeadMeta>> {
  const out = new Map<string, LeadMeta>();
  if (addresses.length === 0) return out;
  try {
    const raw = await redis.mget(...addresses.map(metaKey));
    raw.forEach((value, index) => {
      const address = addresses[index];
      if (!value || !address) return;
      try {
        const parsed = JSON.parse(value) as LeadMeta;
        if (parsed?.version === 2) out.set(address.toLowerCase(), parsed);
      } catch {
        // A corrupt cache entry is simply re-enriched.
      }
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'lead-meta: read failed; serving provisional');
  }
  return out;
}

export async function writeLeadMeta(address: string, meta: LeadMeta): Promise<void> {
  await redis.set(metaKey(address), JSON.stringify(meta), 'EX', META_TTL_SECONDS);
}

export async function writeDisplayNames(names: ReadonlyMap<string, string>): Promise<void> {
  if (names.size === 0) return;
  try {
    const flat: string[] = [];
    for (const [address, name] of names) flat.push(address.toLowerCase(), name);
    await redis.hset(NAMES_KEY, ...flat);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'lead-meta: display-name write failed');
  }
}

export async function readDisplayNames(addresses: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (addresses.length === 0) return out;
  try {
    const values = await redis.hmget(NAMES_KEY, ...addresses.map((a) => a.toLowerCase()));
    values.forEach((value, index) => {
      const address = addresses[index];
      if (value && address) out.set(address.toLowerCase(), value);
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'lead-meta: display-name read failed');
  }
  return out;
}
