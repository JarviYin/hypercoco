import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { generateApiKey } from '../auth/api-key.js';
import { requireAuth } from '../auth/middleware.js';
import { prisma } from '../lib/db.js';

const createBodySchema = z.object({
  name: z.string().min(1).max(64),
});

// Per-user cap on active keys — a soft guard against runaway key minting.
const MAX_ACTIVE_KEYS = 10;

// Sentinel thrown inside the mint transaction to roll back when the cap is hit.
const CAP_EXCEEDED = Symbol('cap-exceeded');

/** Prisma raises P2034 when a Serializable transaction loses a write conflict. */
function isSerializationError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2034';
}

/** Run a transaction, retrying ONCE on a serialization conflict. */
async function runWithSerializableRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isSerializationError(err)) return fn();
    throw err;
  }
}

/**
 * API-key management for the authenticated human (web). A user mints keys here
 * and hands them to their own / an authorized agent; the agent then calls the
 * trading API with `Authorization: Bearer <key>` (see requireApiKey). The raw
 * secret is shown exactly once, at creation.
 */
export async function accountKeysRoutes(app: FastifyInstance): Promise<void> {
  // POST /api/account/api-keys — mint a new key (full secret returned ONCE).
  app.post('/api/account/api-keys', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = createBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const user = await prisma.user.findUnique({ where: { address: req.user.sub.toLowerCase() } });
    if (!user) return reply.code(404).send({ error: 'UserNotFound' });

    const { key, tokenHash, prefix } = generateApiKey();
    let row: Awaited<ReturnType<typeof prisma.apiKey.create>>;
    try {
      // Atomic check-and-insert: count the active keys and create inside ONE
      // Serializable transaction so two concurrent POSTs can't both pass the
      // cap (TOCTOU). On a serialization conflict (P2034) one tx loses — retry
      // it once; a sustained race just means the cap held.
      row = await runWithSerializableRetry(() =>
        prisma.$transaction(
          async (tx) => {
            const activeCount = await tx.apiKey.count({
              where: { userId: user.id, revokedAt: null },
            });
            if (activeCount >= MAX_ACTIVE_KEYS) throw CAP_EXCEEDED;
            return tx.apiKey.create({
              data: { userId: user.id, name: parsed.data.name, tokenHash, prefix },
            });
          },
          { isolationLevel: 'Serializable' },
        ),
      );
    } catch (err) {
      if (err === CAP_EXCEEDED) {
        return reply.code(409).send({
          error: 'TooManyKeys',
          message: `最多 ${MAX_ACTIVE_KEYS} 个活跃 key，请先撤销旧的`,
        });
      }
      throw err;
    }
    // `key` is returned here and NEVER again — the client must store it now.
    return reply.code(201).send({
      id: row.id,
      name: row.name,
      key,
      prefix: row.prefix,
      createdAt: row.createdAt,
    });
  });

  // GET /api/account/api-keys — list the user's keys (never returns the secret).
  app.get('/api/account/api-keys', { preHandler: [requireAuth] }, async (req, reply) => {
    const user = await prisma.user.findUnique({ where: { address: req.user.sub.toLowerCase() } });
    if (!user) return reply.code(404).send({ error: 'UserNotFound' });
    const keys = await prisma.apiKey.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        prefix: true,
        lastUsedAt: true,
        revokedAt: true,
        createdAt: true,
      },
    });
    return { keys };
  });

  // DELETE /api/account/api-keys/:id — revoke (ownership-checked, idempotent).
  app.delete('/api/account/api-keys/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({ where: { address: req.user.sub.toLowerCase() } });
    if (!user) return reply.code(404).send({ error: 'UserNotFound' });
    const row = await prisma.apiKey.findUnique({ where: { id } });
    // 404 (not 403) on someone else's key so we don't confirm its existence.
    if (!row || row.userId !== user.id) return reply.code(404).send({ error: 'KeyNotFound' });
    if (!row.revokedAt) {
      await prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    }
    return { revoked: true };
  });
}
