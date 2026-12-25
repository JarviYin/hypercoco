import type { FastifyInstance } from 'fastify';
import { getWsMirrorStatus } from '../follows/ws-mirror.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { redis } from '../lib/redis.js';
import { getRuntimeHealth } from '../lib/runtime-health.js';
import { APP_VERSION } from '../lib/version.js';
import { RECONCILIATION_HEALTH_MAX_AGE_MS } from '../live-agent/readiness.js';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async () => ({
    status: 'ok',
    service: 'hypercoco-backend',
    version: APP_VERSION,
    ts: Date.now(),
  }));

  app.get('/health/db', async () => {
    await prisma.$queryRaw`SELECT "authorizationRevision" FROM "Follow" LIMIT 0`;
    return { db: 'ok' };
  });

  // Deployment readiness: prove the process can reach both durable stores.
  // Background jobs have their own richer operational status in /health/ready
  // and must not make a healthy release impossible to roll out while starting.
  app.get('/health/deploy', async (_req, reply) => {
    const [dbResult, redisResult] = await Promise.allSettled([
      prisma.$queryRaw`SELECT "authorizationRevision" FROM "Follow" LIMIT 0`,
      redis.ping(),
    ]);
    const ready = dbResult.status === 'fulfilled' && redisResult.status === 'fulfilled';
    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'degraded',
      checks: {
        db: dbResult.status === 'fulfilled' ? 'ok' : 'error',
        redis: redisResult.status === 'fulfilled' ? 'ok' : 'error',
      },
      wsMirror: getWsMirrorStatus(),
      ts: Date.now(),
    });
  });

  app.get('/health/ready', async (_req, reply) => {
    const [dbResult, redisResult] = await Promise.allSettled([
      prisma.$queryRaw`SELECT "authorizationRevision" FROM "Follow" LIMIT 0`,
      redis.ping(),
    ]);
    const copy = getRuntimeHealth('copy-engine');
    const copyMaxAgeMs = Math.max(5 * 60_000, env.COPY_ENGINE_INTERVAL_SECONDS * 3 * 1000);
    const copyFresh = copy != null && Date.now() - copy.updatedAt <= copyMaxAgeMs;
    const copyReady = !env.ENABLE_SCHEDULER || (copy?.status === 'healthy' && copyFresh);
    const reconciliation = getRuntimeHealth('trade-execution-reconcile');
    const reconciliationFresh =
      reconciliation != null &&
      Date.now() - reconciliation.updatedAt <= RECONCILIATION_HEALTH_MAX_AGE_MS;
    const reconciliationReady =
      env.EXECUTOR_MODE !== 'live' ||
      (env.ENABLE_SCHEDULER && reconciliation?.status === 'healthy' && reconciliationFresh);
    const ready =
      dbResult.status === 'fulfilled' &&
      redisResult.status === 'fulfilled' &&
      copyReady &&
      reconciliationReady;

    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'degraded',
      checks: {
        db: dbResult.status === 'fulfilled' ? 'ok' : 'error',
        redis: redisResult.status === 'fulfilled' ? 'ok' : 'error',
        copyEngine: !env.ENABLE_SCHEDULER
          ? 'disabled'
          : copy == null
            ? 'starting'
            : !copyFresh
              ? 'stale'
              : copy.status,
        liveExecutionReconciliation:
          env.EXECUTOR_MODE !== 'live'
            ? 'not-required'
            : !env.ENABLE_SCHEDULER
              ? 'disabled'
              : reconciliation == null
                ? 'starting'
                : !reconciliationFresh
                  ? 'stale'
                  : reconciliation.status,
      },
      copyEngineMode: env.COPY_ENGINE_MODE,
      ts: Date.now(),
    });
  });
}
