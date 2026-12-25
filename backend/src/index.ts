import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { accountKeysRoutes } from './api/account-keys.js';
import { accountRoutes } from './api/account.js';
import { adminRoutes } from './api/admin.js';
import { authRoutes } from './api/auth.js';
import { followsRoutes } from './api/follows.js';
import { healthRoutes } from './api/health.js';
import { leadsRoutes } from './api/leads.js';
import { marketsRoutes } from './api/markets.js';
import { onboardingRoutes } from './api/onboarding.js';
import { referralRoutes } from './api/referral.js';
import { tradeActionRoutes } from './api/trade-actions.js';
import { tradingRoutes } from './api/trading.js';
import { jwtPlugin, jwtPluginOptions } from './auth/jwt-plugin.js';
import { startWsMirror, stopWsMirror } from './follows/ws-mirror.js';
import { alertAdmins } from './lib/admin-alert.js';
import { env } from './lib/env.js';
import { logger } from './lib/logger.js';
import { redis } from './lib/redis.js';
import { defaultJobs, startScheduler, stopScheduler } from './workers/scheduler.js';

async function buildServer() {
  const app = Fastify({ loggerInstance: logger, trustProxy: true });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    origin: env.FRONTEND_ORIGIN.split(',').map((o) => o.trim()),
    credentials: true,
  });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute', redis });
  await app.register(jwtPlugin, jwtPluginOptions);

  app.addHook('onError', async (req, _reply, err) => {
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return;
    const route = req.routeOptions?.url ?? req.url;
    void alertAdmins(`🔥 *API 5xx* \`${req.method} ${route}\`\n\`${err.message.slice(0, 300)}\``, {
      dedupeKey: `api-5xx:${req.method}:${route}:${new Date().toISOString().slice(0, 13)}`,
    });
  });

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(onboardingRoutes);
  await app.register(referralRoutes);
  await app.register(leadsRoutes);
  await app.register(marketsRoutes);
  await app.register(followsRoutes);
  await app.register(accountRoutes);
  await app.register(accountKeysRoutes);
  await app.register(tradingRoutes);
  await app.register(tradeActionRoutes);
  await app.register(adminRoutes);

  return app;
}

async function start(): Promise<void> {
  const app = await buildServer();
  try {
    await app.listen({ port: env.PORT, host: '0.0.0.0' });
    logger.info(`🚀 hypercoco-backend listening on :${env.PORT} (${env.NODE_ENV})`);

    if (env.ENABLE_SCHEDULER) {
      startScheduler(defaultJobs());
      startWsMirror();
    } else {
      logger.info('scheduler disabled (set ENABLE_SCHEDULER=true to enable)');
    }

    const shutdown = async (signal: string) => {
      logger.info({ signal }, 'shutting down');
      stopWsMirror();
      stopScheduler();
      await app.close();
      process.exit(0);
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));

    process.on('unhandledRejection', (reason) => {
      logger.error({ reason }, 'unhandledRejection');
      void alertAdmins(`⚠️ *unhandledRejection*\n\`${String(reason)}\``, {
        dedupeKey: `unhandled:${new Date().toISOString().slice(0, 13)}`,
      });
    });
    process.on('uncaughtException', (err) => {
      logger.error({ err }, 'uncaughtException — exiting for a clean restart');
      process.exit(1);
    });
  } catch (err) {
    logger.error(err);
    process.exit(1);
  }
}

start();
