import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SiweVerifyError, issueNonce, verifySiwe } from '../auth/siwe.js';
import { EmbeddedIdentityVerifyError, verifyEmbeddedIdentity } from '../auth/web3auth-identity.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logEvent } from '../lib/events.js';
import { redis } from '../lib/redis.js';

const verifyBodySchema = z.object({
  message: z.string().min(1),
  signature: z.string().regex(/^0x[a-fA-F0-9]+$/),
});

const embeddedIdentityBodySchema = z.object({
  idToken: z.string().min(100).max(16_000),
  appPubKey: z.string().regex(/^(?:0x)?(?:[a-fA-F0-9]{66}|[a-fA-F0-9]{128}|[a-fA-F0-9]{130})$/),
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
});

async function establishAddressSession(
  app: FastifyInstance,
  address: string,
  chainId: number,
  authMethod: 'siwe' | 'embedded-identity',
): Promise<{ token: string; address: string; chainId: number }> {
  const normalizedAddress = address.toLowerCase();
  const verifiedAt = new Date();
  const before = await prisma.user.findUnique({
    where: { address: normalizedAddress },
    select: { id: true },
  });
  const user = await prisma.user.upsert({
    where: { address: normalizedAddress },
    create: {
      address: normalizedAddress,
      lastLoginAt: verifiedAt,
      ...(authMethod === 'embedded-identity' ? { embeddedIdentityVerifiedAt: verifiedAt } : {}),
    },
    update: {
      lastLoginAt: verifiedAt,
      ...(authMethod === 'embedded-identity' ? { embeddedIdentityVerifiedAt: verifiedAt } : {}),
    },
  });
  // Trusted server-side funnel event; the proof type remains auditable.
  void logEvent({
    type: 'sign_in',
    address: normalizedAddress,
    userId: user.id,
    properties: { firstLogin: !before, authMethod },
  });
  const token = await app.jwt.sign({
    sub: normalizedAddress,
    chainId,
    authMethod,
    jti: randomUUID(),
  });
  return { token, address: normalizedAddress, chainId };
}

/** Per-IP budget for credential-minting routes (the global limiter is 300/min). */
const AUTH_RATE_LIMIT = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } } as const;

export async function authRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/auth/nonce
   * Step 1 of SIWE. Returns a fresh nonce that must appear in the message.
   */
  app.get('/api/auth/nonce', AUTH_RATE_LIMIT, async () => {
    const nonce = await issueNonce();
    return { nonce };
  });

  /**
   * POST /api/auth/embedded
   * Establish a HyperCoco session from the ES256 identity token issued after a
   * Google/passwordless Embedded Wallets login. No wallet signature is asked.
   */
  app.post('/api/auth/embedded', AUTH_RATE_LIMIT, async (req, reply) => {
    const requestId = req.id;
    reply.header('X-HyperCoco-Request-Id', requestId);
    const parsed = embeddedIdentityBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      req.log.warn(
        { requestId, statusCode: 400, errorCode: 'BadRequest' },
        'embedded identity request rejected',
      );
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    if (!env.WEB3AUTH_CLIENT_ID) {
      req.log.error(
        { requestId, statusCode: 503, errorCode: 'EmbeddedIdentityNotConfigured' },
        'embedded identity verification unavailable',
      );
      return reply.code(503).send({
        error: 'EmbeddedIdentityNotConfigured',
        message: 'Embedded identity verification is not configured.',
      });
    }
    try {
      const identity = await verifyEmbeddedIdentity(parsed.data, {
        clientId: env.WEB3AUTH_CLIENT_ID,
      });
      const session = await establishAddressSession(
        app,
        identity.address,
        42161,
        'embedded-identity',
      );
      return { ...session, authMethod: 'embedded-identity' as const };
    } catch (err) {
      if (err instanceof EmbeddedIdentityVerifyError) {
        const status = err.code === 'IdentityKeyUnavailable' ? 503 : 401;
        req.log.warn(
          { requestId, statusCode: status, errorCode: err.code },
          'embedded identity verification rejected',
        );
        return reply.code(status).send({ error: err.code, message: err.message });
      }
      req.log.error(
        {
          requestId,
          statusCode: 500,
          errorCode: 'InternalError',
          errorName: err instanceof Error ? err.name : 'UnknownError',
        },
        'embedded identity verify failed',
      );
      return reply.code(500).send({ error: 'InternalError' });
    }
  });

  /**
   * POST /api/auth/verify
   * Step 2 of SIWE. Verifies the signed message, consumes the nonce, upserts
   * the User row, and issues a short-lived, revocable JWT.
   */
  app.post('/api/auth/verify', AUTH_RATE_LIMIT, async (req, reply) => {
    const parsed = verifyBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      const { address, chainId } = await verifySiwe(parsed.data.message, parsed.data.signature);
      return await establishAddressSession(app, address, chainId, 'siwe');
    } catch (err) {
      if (err instanceof SiweVerifyError) {
        const status = err.code === 'NonceConsumed' ? 409 : 401;
        return reply.code(status).send({ error: err.code, message: err.message });
      }
      req.log.error({ err }, 'siwe verify failed');
      return reply.code(500).send({ error: 'InternalError' });
    }
  });

  /**
   * GET /api/auth/me
   * Returns the authenticated user's profile (requires JWT).
   */
  app.get('/api/auth/me', { preHandler: [requireAuthInline] }, async (req) => {
    const user = await prisma.user.findUnique({
      where: { address: req.user.sub },
      select: {
        address: true,
        agentAddress: true,
        agentApprovedAt: true,
        builderApproved: true,
        builderMaxFeeBps: true,
        builderApprovedAt: true,
        riskPreference: true,
        maxLeverage: true,
        dailyLossLimitUsdc: true,
        favoriteCoins: true,
        copyTradingPreference: true,
        telegramChatId: true,
        timezone: true,
      },
    });
    return { user };
  });

  /**
   * POST /api/auth/logout
   * Revoke the current session until its natural expiry. Older sessions that
   * predate jti support remain bounded by their existing expiry.
   */
  app.post('/api/auth/logout', { preHandler: [requireAuthInline] }, async (req, reply) => {
    const { jti, exp } = req.user;
    if (jti && exp) {
      const ttlSeconds = Math.max(1, exp - Math.floor(Date.now() / 1000));
      try {
        await redis.set(`auth:revoked:${jti}`, '1', 'EX', ttlSeconds);
      } catch (error) {
        req.log.error({ err: error, jti }, 'session revocation write failed');
        return reply.code(503).send({ error: 'LogoutTemporarilyUnavailable' });
      }
    }
    return reply.code(204).send();
  });
}

// Inline import to avoid circular dep with auth/index.
import { requireAuth as requireAuthInline } from '../auth/middleware.js';
