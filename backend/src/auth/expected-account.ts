import type { FastifyReply, FastifyRequest } from 'fastify';

/** The browser's intended account must match the authenticated principal. */
export async function requireExpectedAccount(req: FastifyRequest, reply: FastifyReply) {
  const account = req.headers['x-hypercoco-account'];
  if (typeof account !== 'string' || account.toLowerCase() !== req.user.sub.toLowerCase()) {
    return reply.code(409).send({ error: 'AccountMismatch', code: 'ACCOUNT_MISMATCH' });
  }
}
