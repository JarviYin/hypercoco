import { Redis } from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

const globalForRedis = globalThis as unknown as { redis?: Redis };

export const redis =
  globalForRedis.redis ??
  new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    // Unit tests inject fakes and must not open a real Redis socket merely by
    // importing a module that references this singleton.
    lazyConnect: env.NODE_ENV === 'test',
  });

redis.on('error', (err) => {
  logger.error({ err: err.message }, 'redis error');
});

if (env.NODE_ENV !== 'production') {
  globalForRedis.redis = redis;
}
