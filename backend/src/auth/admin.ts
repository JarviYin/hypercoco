import type { FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../lib/env.js';
import { requireAuth } from './middleware.js';

/**
 * Returns the admin whitelist parsed from env.ADMIN_ADDRESSES. Empty when
 * unset → no admin endpoints are usable, which is the safe default.
 */
export function adminAddresses(): readonly string[] {
  return env.ADMIN_ADDRESSES.split(',')
    .map((a) => a.trim().toLowerCase())
    .filter((a) => a.length > 0);
}

export function isAdmin(address: string): boolean {
  return adminAddresses().includes(address.toLowerCase());
}

/**
 * Compose with requireAuth. Returns 403 if the JWT is valid but the
 * address is not in ADMIN_ADDRESSES.
 */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return; // requireAuth already rejected
  if (!isAdmin(req.user.sub)) {
    reply.code(403).send({ error: 'Forbidden', message: 'admin only' });
  }
}
