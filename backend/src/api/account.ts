import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  getAccountSummary,
  getOpenOrders,
  getPositions,
  getRecentFills,
} from '../hyperliquid/account.js';
import { withHlReadCache } from '../lib/hl-read-cache.js';

const ACCOUNT_ENDPOINT_CACHE_MS = 10_000;
const ACCOUNT_ROUTE_RATE_LIMIT = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

const paramsSchema = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'invalid EVM address'),
});

const fillsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function accountRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/account/:address/summary
   * Aggregated perp account state (value, margin, withdrawable).
   */
  app.get('/api/account/:address/summary', ACCOUNT_ROUTE_RATE_LIMIT, async (req, reply) => {
    const parsed = paramsSchema.safeParse(req.params);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      return await getAccountSummary(parsed.data.address, undefined, { lightweight: true });
    } catch (err) {
      req.log.error({ err }, 'hl-account summary failed');
      return reply.code(502).send({ error: 'UpstreamError', message: (err as Error).message });
    }
  });

  /**
   * GET /api/account/:address/positions
   * Detailed perp position list.
   */
  app.get('/api/account/:address/positions', ACCOUNT_ROUTE_RATE_LIMIT, async (req, reply) => {
    const parsed = paramsSchema.safeParse(req.params);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      const positions = await getPositions(parsed.data.address);
      return { address: parsed.data.address.toLowerCase(), count: positions.length, positions };
    } catch (err) {
      req.log.error({ err }, 'hl-account positions failed');
      return reply.code(502).send({ error: 'UpstreamError', message: (err as Error).message });
    }
  });

  /**
   * GET /api/account/:address/open-orders
   * Currently active orders (limit / trigger / TWAP slices).
   */
  app.get('/api/account/:address/open-orders', ACCOUNT_ROUTE_RATE_LIMIT, async (req, reply) => {
    const parsed = paramsSchema.safeParse(req.params);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const addr = parsed.data.address.toLowerCase();
    try {
      const orders = await withHlReadCache(
        `account:${addr}:open-orders`,
        ACCOUNT_ENDPOINT_CACHE_MS,
        () => getOpenOrders(addr),
        'interactive',
      );
      return { address: addr, count: orders.length, orders };
    } catch (err) {
      req.log.error({ err }, 'hl-account open-orders failed');
      return reply.code(502).send({ error: 'UpstreamError', message: (err as Error).message });
    }
  });

  /**
   * GET /api/account/:address/fills?limit=50
   * Recent trade fills.
   */
  app.get('/api/account/:address/fills', ACCOUNT_ROUTE_RATE_LIMIT, async (req, reply) => {
    const paramsParsed = paramsSchema.safeParse(req.params);
    if (!paramsParsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: paramsParsed.error.flatten() });
    }
    const queryParsed = fillsQuerySchema.safeParse(req.query);
    if (!queryParsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: queryParsed.error.flatten() });
    }
    const addr = paramsParsed.data.address.toLowerCase();
    try {
      const cachedFills = await withHlReadCache(
        `account:${addr}:fills:200`,
        ACCOUNT_ENDPOINT_CACHE_MS,
        () => getRecentFills(addr, 200),
        'interactive',
      );
      const fills = cachedFills.slice(0, queryParsed.data.limit);
      return {
        address: addr,
        count: fills.length,
        fills,
      };
    } catch (err) {
      req.log.error({ err }, 'hl-account fills failed');
      return reply.code(502).send({ error: 'UpstreamError', message: (err as Error).message });
    }
  });
}
