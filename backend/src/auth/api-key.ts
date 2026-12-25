import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';

// `hc_live_<base64url(32 bytes)>` — a 256-bit random secret. The `hc_live_`
// tag makes leaked keys greppable (secret scanners) and human-recognizable.
const KEY_PREFIX = 'hc_live_';
const KEY_BYTES = 32;
const DISPLAY_PREFIX_LEN = KEY_PREFIX.length + 6;

export interface GeneratedApiKey {
  /** The full secret — returned to the user EXACTLY ONCE, never stored. */
  key: string;
  /** sha256(key) hex — what we persist and look up by. */
  tokenHash: string;
  /** Display-safe leading chars for the management UI (no secret material). */
  prefix: string;
}

/** sha256 hex of a full key — deterministic lookup index + irreversible at rest. */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Mint a fresh API key. The plaintext is shown once; only the hash is stored. */
export function generateApiKey(): GeneratedApiKey {
  const key = KEY_PREFIX + randomBytes(KEY_BYTES).toString('base64url');
  return { key, tokenHash: hashApiKey(key), prefix: key.slice(0, DISPLAY_PREFIX_LEN) };
}

function extractBearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer ')) return null;
  const token = h.slice('Bearer '.length).trim();
  return token.startsWith(KEY_PREFIX) ? token : null;
}

/**
 * Route preHandler for machine-to-machine (agent) access. Resolves an
 * `Authorization: Bearer hc_live_...` key to its owner and populates req.user
 * with the SAME shape requireAuth produces (sub = owner's lowercase address),
 * so any handler reading req.user.sub works identically under either auth.
 *
 * Scope is implicitly trade-only: the key maps to the owner's KMS agent wallet,
 * and the HL agent model cannot withdraw. Lookup is O(1) by sha256 hash.
 */
export async function requireApiKey(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = extractBearer(req);
  if (!token) {
    reply.code(401).send({ error: 'Unauthorized', code: 'API_KEY_MISSING' });
    return;
  }
  const row = await prisma.apiKey.findUnique({
    where: { tokenHash: hashApiKey(token) },
    include: { user: { select: { address: true } } },
  });
  if (!row || row.revokedAt) {
    reply.code(401).send({ error: 'Unauthorized', code: 'API_KEY_INVALID' });
    return;
  }
  req.user = { sub: row.user.address.toLowerCase(), chainId: 0 };
  // Fire-and-forget last-used stamp; never block or fail the request on it.
  prisma.apiKey
    .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
    .catch((err) =>
      logger.warn({ err: (err as Error).message }, 'apiKey: lastUsedAt update failed'),
    );
}
