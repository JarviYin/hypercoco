import type { FastifyReply, FastifyRequest } from 'fastify';
import { redis } from '../lib/redis.js';

function revokedSessionKey(jti: string): string {
  return `auth:revoked:${jti}`;
}

/**
 * Use as a route preHandler when an endpoint requires an authenticated user.
 * On success, req.user is populated with JwtPayload.
 */
export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    await req.jwtVerify();
    if (req.user.jti) {
      try {
        if (await redis.get(revokedSessionKey(req.user.jti))) {
          req.log.warn({ jti: req.user.jti }, 'revoked session rejected');
          reply.code(401).send({ error: 'Unauthorized', code: 'TOKEN_REVOKED' });
          return;
        }
      } catch (error) {
        // Redis revocation is an additional security control. A transient Redis
        // outage must not log every active user out of the trading product.
        req.log.error({ err: error }, 'session revocation lookup failed');
      }
    }
  } catch (err) {
    // Distinguish "token expired, just re-login" from "token missing/malformed" so the
    // frontend can react precisely (clear session + prompt re-login) instead of guessing.
    // @fastify/jwt expired code is FST_JWT_AUTHORIZATION_TOKEN_EXPIRED; the underlying
    // fast-jwt uses FAST_JWT_EXPIRED — match either by substring to stay version-proof.
    const code = (err as { code?: string }).code;
    const expired = typeof code === 'string' && code.includes('EXPIRED');
    req.log.warn({ code }, 'auth rejected');
    reply
      .code(401)
      .send({ error: 'Unauthorized', code: expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID' });
  }
}
