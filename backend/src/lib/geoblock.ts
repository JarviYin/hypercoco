import type { FastifyReply, FastifyRequest } from 'fastify';
import geoip from 'geoip-lite';
import { env } from './env.js';
import { redis } from './redis.js';

/**
 * Country-level IP gate for trading routes.
 *
 * Two tiers (founder decision 2026-06-13; lists modeled on trade.xyz §2.2 —
 * see env.ts for the rationale per country):
 *  - base list (all trading requests): CN + sanctions programs
 *  - stock list (requests touching a builder-dex asset): US/CA/GB on top
 *
 * Country resolution: geoip-lite (offline, synchronous) is the RELIABLE
 * PRIMARY — it never depends on the network, so it can't fail open for an IP
 * it knows. External APIs are used ONLY to contest a geoip-lite BLOCK, because
 * geoip-lite mis-maps some VPN ranges (live 2026-06-13: 45.140.221.15 is a
 * Singapore VPS but geoip-lite reads it GB from a RIPE/UK registration, and a
 * real SG user got refused).
 *
 * This order is deliberate: an EARLIER design called the external API first,
 * which took the whole gate OFFLINE — Railway's shared egress IP got
 * rate-limited by ipwho.is/ip-api, those returned junk (success but empty
 * country), resolveCountry returned '' for EVERYONE, and every blocked region
 * sailed through. geoip-lite-first + external-only-to-relax keeps the gate
 * reliable AND fixes the VPN false-positive, while calling the external API
 * only for the handful of block-candidate IPs (so rate limits don't bite).
 *
 *   1. Redis cache (per IP; 7d on success, 1h on a blank result)
 *   2. geoip-lite offline snapshot (always; the floor)
 *   3. external (ipwho.is → ip-api) ONLY if geoip-lite says a blocked country
 *   4. unresolvable → allow (fail-open only for IPs geoip-lite doesn't know —
 *      private ranges, gaps; the gate refuses listed jurisdictions, it isn't a
 *      perfect wall)
 *
 * `req.ip` is the real client IP because Fastify runs with
 * `trustProxy: true` behind Railway's proxy.
 */
const parseList = (csv: string): Set<string> =>
  new Set(
    csv
      .split(',')
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean),
  );

const baseCountries = parseList(env.GEOBLOCK_COUNTRIES);
const stockCountries = parseList(env.GEOBLOCK_STOCK_COUNTRIES);

// v2: the v1 cache was poisoned with '' (fail-open) by the external-API-first
// bug; bumping the key namespace invalidates every stale entry at once.
const GEO_CACHE_PREFIX = 'geo:country:v2:';
const GEO_CACHE_TTL_S = 7 * 24 * 3600;
const LOOKUP_TIMEOUT_MS = 1500;

/** Any country that COULD be refused (base or stock tier). Only these trigger
 *  an external double-check of geoip-lite. */
const blockCandidate = (c: string): boolean => baseCountries.has(c) || stockCountries.has(c);

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** External resolution, ONLY to contest a geoip-lite block. ipwho.is first
 *  (HTTPS); country_code must be a real 2-letter code (a rate-limited
 *  `success:true` with an empty code must NOT be trusted — that was the bug). */
async function externalCountry(ip: string): Promise<string> {
  const ipWho = await fetchJson(`https://ipwho.is/${ip}`);
  const who = ipWho?.country_code;
  if (ipWho?.success === true && typeof who === 'string' && who.length === 2) {
    return who.toUpperCase();
  }
  const ipApi = await fetchJson(`http://ip-api.com/json/${ip}?fields=status,countryCode`);
  const api = ipApi?.countryCode;
  if (ipApi?.status === 'success' && typeof api === 'string' && api.length === 2) {
    return api.toUpperCase();
  }
  return '';
}

/** Resolve an IP to an ISO-3166 alpha-2 country code, '' if geoip-lite doesn't
 *  know it. Redis get races a 250ms timer (an ioredis TCP black hole otherwise
 *  hangs ~40s); set is fire-and-forget. Blank results cache for 1h only. */
export async function resolveCountry(ip: string): Promise<string> {
  const cacheKey = `${GEO_CACHE_PREFIX}${ip}`;
  try {
    const cached = await Promise.race([
      redis.get(cacheKey),
      new Promise<null>((r) => setTimeout(() => r(null), 250)),
    ]);
    if (cached !== null) return cached;
  } catch {
    /* cache down — resolve without it */
  }

  // Reliable offline baseline — this is what keeps the gate from failing open.
  let country = geoip.lookup(ip)?.country ?? '';
  // Only contest a BLOCK: geoip-lite mis-maps some VPN ranges, so before we
  // refuse an IP, let an external source override (success wins; failure keeps
  // geoip-lite's verdict = compliance-safe). Allowed IPs never hit the network.
  if (country && blockCandidate(country)) {
    const ext = await externalCountry(ip);
    if (ext) country = ext;
  }

  void redis.set(cacheKey, country, 'EX', country ? GEO_CACHE_TTL_S : 3600).catch(() => {});
  return country;
}

/** Builder-dex (HIP-3) order asset IDs are encoded ≥ 100000; AI-plan
 *  requests carry the namespaced coin ("xyz:TSLA") instead. */
function touchesBuilderDex(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const b = body as { orders?: unknown; asset?: unknown; coin?: unknown; cancels?: unknown };
  if (typeof b.asset === 'number' && b.asset >= 100000) return true;
  if (typeof b.coin === 'string' && b.coin.includes(':')) return true;
  for (const list of [b.orders, b.cancels]) {
    if (Array.isArray(list)) {
      for (const o of list) {
        const a = (o as { a?: unknown })?.a;
        if (typeof a === 'number' && a >= 100000) return true;
      }
    }
  }
  return false;
}

export async function geoblockTrading(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!env.GEOBLOCK_ENABLED) return;
  const country = await resolveCountry(req.ip);
  if (!country) return;
  const stockRequest = touchesBuilderDex(req.body);
  const blocked = baseCountries.has(country) || (stockRequest && stockCountries.has(country));
  if (blocked) {
    req.log.warn({ ip: req.ip, country, stockRequest }, 'geoblock: trading request refused');
    await reply.code(451).send({
      error: 'REGION_BLOCKED',
      message:
        stockRequest && !baseCountries.has(country)
          ? `Stock markets are not available in your region (${country}). Crypto trading is unaffected.`
          : `Trading via HyperCoco is not available in your region (${country}).`,
    });
  }
}
