import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import {
  ConfirmGate,
  ExecutorError,
  PlanAlreadyResolvedError,
  PlanBlockedError,
  PlanExpiredError,
  PlanNotFoundError,
  PlanOwnershipError,
} from '../hyperliquid/confirm-gate.js';
import { executePlan } from '../hyperliquid/executor.js';
import { planTrade } from '../hyperliquid/planner.js';
import { env } from '../lib/env.js';
import { geoblockTrading } from '../lib/geoblock.js';

const planBodySchema = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  coin: z.string().min(1),
  side: z.enum(['buy', 'sell']),
  sizeUsd: z.number().positive().optional(),
  sizeCoin: z.number().positive().optional(),
  leverage: z.number().int().min(1),
  takeProfitPct: z.number().min(0).max(10).optional(),
  stopLossPct: z.number().min(0).max(1).optional(),
  userMaxLeverage: z.number().int().min(1).optional(),
  dailyLossLimitUsdc: z.number().nonnegative().optional(),
  currentDailyLossUsdc: z.number().nonnegative().optional(),
});

const idParamsSchema = z.object({ id: z.string().uuid() });

export async function tradingRoutes(app: FastifyInstance): Promise<void> {
  const gate = new ConfirmGate();

  /**
   * POST /api/trading/plans
   * Generate a trade plan (does not place order). Stores in Redis 5 min TTL.
   */
  app.post(
    '/api/trading/plans',
    { preHandler: [geoblockTrading, requireAuth] },
    async (req, reply) => {
      const parsed = planBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      // The legacy route has no AgentDecision provenance, requestHash or
      // durable TradeExecution claim. Keep it available for simulated
      // compatibility, but never let it become a side door around the new
      // per-user live gate when the global executor is switched to live.
      if (env.EXECUTOR_MODE === 'live') {
        return reply.code(409).send({
          error: 'LiveConfirmationRouteMoved',
          message: 'Submit live orders through /api/trade-actions/order.',
        });
      }
      try {
        // SECURITY: bind the plan to the AUTHENTICATED user, never the client-supplied
        // address — otherwise anyone could create+confirm a plan against another user's
        // account (their backend agent key would then execute it).
        const plan = await planTrade({ ...parsed.data, address: req.user.sub });
        await gate.store(plan);
        return reply.code(201).send(plan);
      } catch (err) {
        req.log.error({ err }, 'hl-trading planTrade failed');
        return reply.code(502).send({ error: 'UpstreamError', message: (err as Error).message });
      }
    },
  );

  /**
   * GET /api/trading/plans/:id
   * Inspect a pending plan.
   */
  app.get(
    '/api/trading/plans/:id',
    { preHandler: [geoblockTrading, requireAuth] },
    async (req, reply) => {
      const parsed = idParamsSchema.safeParse(req.params);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      const plan = await gate.get(parsed.data.id);
      // SECURITY: don't leak others' plans — treat non-owned as not found.
      if (!plan || plan.input.address.toLowerCase() !== req.user.sub.toLowerCase()) {
        return reply.code(404).send({ error: 'NotFound', planId: parsed.data.id });
      }
      return plan;
    },
  );

  /**
   * POST /api/trading/plans/:id/confirm
   * User CONFIRM step. Executes via V1 mock executor.
   */
  app.post(
    '/api/trading/plans/:id/confirm',
    { preHandler: [geoblockTrading, requireAuth] },
    async (req, reply) => {
      const parsed = idParamsSchema.safeParse(req.params);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      if (env.EXECUTOR_MODE === 'live') {
        return reply.code(409).send({
          error: 'LiveConfirmationRouteMoved',
          message: 'Submit live orders through /api/trade-actions/order.',
        });
      }
      try {
        // SECURITY: pass the caller so ownership is checked BEFORE the plan is consumed.
        // Without it, gate.confirm's !expectedAddress opt-out let ANY logged-in user who
        // knows another user's planId (the AI reply prints it) atomically consume/void
        // that plan the instant before its real owner tapped confirm.
        const plan = await gate.confirm(parsed.data.id, req.user.sub);
        const result = await executePlan(plan);
        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof PlanNotFoundError || err instanceof PlanOwnershipError) {
          // Don't leak that a plan exists but belongs to someone else — treat as 404.
          return reply.code(404).send({ error: 'PlanNotFound', planId: parsed.data.id });
        }
        if (err instanceof PlanExpiredError) {
          return reply.code(410).send({ error: 'PlanExpired', planId: parsed.data.id });
        }
        if (err instanceof PlanAlreadyResolvedError) {
          return reply.code(409).send({ error: 'PlanAlreadyResolved', planId: parsed.data.id });
        }
        if (err instanceof PlanBlockedError) {
          return reply.code(422).send({ error: 'PlanBlocked', warnings: err.warnings });
        }
        if (err instanceof ExecutorError) {
          const status =
            err.code === 'AGENT_NOT_APPROVED' ||
            err.code === 'AGENT_NOT_REGISTERED' ||
            err.code === 'BUILDER_NOT_APPROVED'
              ? 412
              : err.code === 'INSUFFICIENT_MARGIN'
                ? 422
                : err.code === 'ORDER_FAILED'
                  ? 502
                  : err.code === 'STOPLOSS_FAILED'
                    ? 500
                    : err.code === 'NAKED_POSITION_EMERGENCY_CLOSED'
                      ? 200
                      : 500;
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        req.log.error({ err }, 'confirm failed');
        return reply.code(500).send({ error: 'InternalError' });
      }
    },
  );

  /**
   * DELETE /api/trading/plans/:id
   * Cancel a pending plan.
   */
  app.delete(
    '/api/trading/plans/:id',
    { preHandler: [geoblockTrading, requireAuth] },
    async (req, reply) => {
      const parsed = idParamsSchema.safeParse(req.params);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      // SECURITY: pass the caller so gate.cancel checks ownership atomically (a
      // non-owner throws PlanOwnershipError, never touching the plan) — no separate
      // get-then-cancel window, and a non-owner can't cancel someone else's plan.
      try {
        const plan = await gate.cancel(parsed.data.id, req.user.sub);
        return plan
          ? { cancelled: true, planId: plan.id }
          : reply.code(404).send({ error: 'NotFound', planId: parsed.data.id });
      } catch (err) {
        if (err instanceof PlanOwnershipError) {
          return reply.code(404).send({ error: 'NotFound', planId: parsed.data.id });
        }
        throw err;
      }
    },
  );
}
