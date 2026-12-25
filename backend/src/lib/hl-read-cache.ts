import type { HlTrafficClass } from './hl-request-gate.js';

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const values = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
const MAX_ENTRIES = 500;

/**
 * Coalesce identical live reads and retain the result for a very short TTL.
 *
 * `inflight` deduplication is isolated by traffic class (`interactive` vs
 * `background`) so interactive/live-copy calls never block behind a sleeping
 * background-paced Promise, while completed `values` are still shared across
 * both traffic classes.
 */
export async function withHlReadCache<T>(
  key: string,
  ttlMs: number,
  read: () => Promise<T>,
  traffic: HlTrafficClass = 'interactive',
): Promise<T> {
  const now = Date.now();
  const cached = values.get(key) as CacheEntry<T> | undefined;
  if (cached && cached.expiresAt > now) return cached.value;
  if (cached) values.delete(key);

  const inflightKey = `${traffic}:${key}`;
  const running = inflight.get(inflightKey) as Promise<T> | undefined;
  if (running) return running;

  const request = read()
    .then((value) => {
      if (values.size >= MAX_ENTRIES) {
        const oldest = values.keys().next().value as string | undefined;
        if (oldest) values.delete(oldest);
      }
      values.set(key, { expiresAt: Date.now() + ttlMs, value });
      return value;
    })
    .finally(() => inflight.delete(inflightKey));
  inflight.set(inflightKey, request);
  return request;
}

export function clearHlReadCache(): void {
  values.clear();
  inflight.clear();
}
