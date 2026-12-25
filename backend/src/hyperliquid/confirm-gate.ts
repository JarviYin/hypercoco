import type { Redis } from 'ioredis';
import { redis as defaultRedis } from '../lib/redis.js';
import { PLAN_TTL_MS, type TradePlan } from './planner.js';

const KEY_PREFIX = 'tradeplan:';

export class PlanNotFoundError extends Error {
  constructor(id: string) {
    super(`Plan ${id} not found`);
    this.name = 'PlanNotFoundError';
  }
}

export class PlanExpiredError extends Error {
  constructor(id: string) {
    super(`Plan ${id} expired`);
    this.name = 'PlanExpiredError';
  }
}

export class PlanAlreadyResolvedError extends Error {
  constructor(id: string, status: string) {
    super(`Plan ${id} already resolved (status=${status})`);
    this.name = 'PlanAlreadyResolvedError';
  }
}

export class PlanBlockedError extends Error {
  constructor(public readonly warnings: TradePlan['warnings']) {
    super(`Plan blocked by risk guard: ${warnings.map((w) => w.code).join(', ')}`);
    this.name = 'PlanBlockedError';
  }
}

/** Thrown when someone tries to confirm/cancel a plan that isn't theirs. */
export class PlanOwnershipError extends Error {
  constructor(id: string) {
    super(`Plan ${id} does not belong to the requester`);
    this.name = 'PlanOwnershipError';
  }
}

function ownsPlan(plan: TradePlan, expectedAddress?: string): boolean {
  if (!expectedAddress) return true; // caller opted out (internal/trusted)
  return plan.input.address.toLowerCase() === expectedAddress.toLowerCase();
}

export type ExecutorErrorCode =
  | 'AGENT_NOT_APPROVED'
  | 'AGENT_NOT_REGISTERED'
  | 'BUILDER_NOT_APPROVED'
  | 'BUILDER_FEE_POLICY_MISMATCH'
  | 'LIVE_READINESS_REQUIRED'
  | 'AGENT_KEY_MISSING'
  | 'LEVERAGE_FAILED'
  | 'INSUFFICIENT_MARGIN'
  | 'ORDER_FAILED'
  | 'ORDER_NOT_FILLED'
  | 'COPY_EXECUTOR_NOT_LIVE'
  | 'STOPLOSS_FAILED'
  | 'NAKED_POSITION_EMERGENCY_CLOSED';

export class ExecutorError extends Error {
  constructor(
    public readonly code: ExecutorErrorCode,
    message?: string,
    /**
     * Exchange evidence retained when an opening order exposed the account but
     * its protective stop could not be established. Callers must not infer the
     * requested plan size from this error: IOC orders may fill partially.
     */
    public readonly exposure?: {
      filledSize: number;
      oid?: number;
      closedSize: number;
      closeOid?: number;
    },
  ) {
    super(message ?? code);
    this.name = 'ExecutorError';
  }
}

export interface ConfirmGateOptions {
  redis?: Redis;
}

export class ConfirmGate {
  private readonly redis: Redis;

  constructor(opts: ConfirmGateOptions = {}) {
    this.redis = opts.redis ?? defaultRedis;
  }

  async store(plan: TradePlan): Promise<void> {
    await this.redis.set(`${KEY_PREFIX}${plan.id}`, JSON.stringify(plan), 'PX', PLAN_TTL_MS);
  }

  async get(id: string): Promise<TradePlan | null> {
    const raw = await this.redis.get(`${KEY_PREFIX}${id}`);
    return raw ? (JSON.parse(raw) as TradePlan) : null;
  }

  /**
   * Validate a pending plan without consuming it. User-facing clients can run
   * fallible read-only readiness checks after this step; a transient upstream
   * outage then leaves the same confirmation available for a safe retry.
   * `confirm()` still performs the final atomic consume immediately before any
   * execution, so inspection never weakens double-submit protection.
   */
  async inspect(id: string, expectedAddress?: string): Promise<TradePlan> {
    const plan = await this.get(id);
    if (!plan) throw new PlanNotFoundError(id);
    if (!ownsPlan(plan, expectedAddress)) throw new PlanOwnershipError(id);
    if (plan.status !== 'pending') throw new PlanAlreadyResolvedError(id, plan.status);
    if (Date.now() > plan.expiresAt) {
      plan.status = 'expired';
      await this.redis.del(`${KEY_PREFIX}${id}`);
      throw new PlanExpiredError(id);
    }
    if (plan.blocked) throw new PlanBlockedError(plan.warnings);
    return plan;
  }

  /**
   * Validate and consume a plan. Atomically marks it confirmed and removes it
   * from Redis so it can only execute once.
   */
  async confirm(id: string, expectedAddress?: string): Promise<TradePlan> {
    const plan = await this.inspect(id, expectedAddress);
    // The DEL is the consume: GET-then-status-check is NOT atomic, so two
    // concurrent confirms (double-tap / TG+web / retry) both pass the checks
    // above. Redis DEL is atomic and returns how many keys it removed — exactly
    // ONE caller gets 1, the rest get 0 and are rejected. Without this the plan
    // would executePlan twice = double real-money order.
    const removed = await this.redis.del(`${KEY_PREFIX}${id}`);
    if (removed === 0) throw new PlanAlreadyResolvedError(id, 'confirmed');
    plan.status = 'confirmed';
    return plan;
  }

  async cancel(id: string, expectedAddress?: string): Promise<TradePlan | null> {
    const plan = await this.get(id);
    if (!plan) return null;
    if (!ownsPlan(plan, expectedAddress)) throw new PlanOwnershipError(id);
    await this.redis.del(`${KEY_PREFIX}${id}`);
    plan.status = 'cancelled';
    return plan;
  }
}
