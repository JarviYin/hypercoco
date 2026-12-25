import { createHash } from 'node:crypto';
import type { ExecutionNetwork, TradePlan } from '../hyperliquid/planner.js';

function stableJson(value: unknown): string {
  // The hashed plan is serialized to JSON both for the confirm requestHash sent
  // to the client and for Redis storage, then re-hashed after JSON.parse on
  // confirm. JSON.stringify DROPS object keys whose value is `undefined` and
  // turns `undefined` array elements into null. stableJson must apply the SAME
  // normalization, otherwise an in-memory plan with an omitted optional field
  // (e.g. no take-profit → `input.takeProfitPct: undefined`) hashes differently
  // than its JSON roundtrip and every confirm fails with RequestHashMismatch.
  if (value === undefined) return 'null';
  if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`);
  return `{${entries.join(',')}}`;
}

/**
 * Bind the final confirmation to the exact server-built plan shown in preview.
 * The hash intentionally includes resolved prices, actions and expiry, not just
 * the user's high-level request.
 */
export function tradePlanRequestHash(plan: TradePlan): string {
  const immutablePlan = {
    id: plan.id,
    network: plan.network,
    intent: plan.intent,
    createdAt: plan.createdAt,
    expiresAt: plan.expiresAt,
    input: plan.input,
    coinMeta: plan.coinMeta,
    derived: plan.derived,
    warnings: plan.warnings,
    actions: plan.actions,
  };
  return createHash('sha256').update(stableJson(immutablePlan)).digest('hex');
}

function executionNetwork(value: unknown): ExecutionNetwork | null {
  return value === 'mainnet' || value === 'testnet' ? value : null;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export interface TradeExecutionNetworkBinding {
  ok: boolean;
  planNetwork: ExecutionNetwork | null;
  recordNetwork: ExecutionNetwork | null;
  recordPlanNetwork: ExecutionNetwork | null;
  runtimeNetwork: ExecutionNetwork;
}

/**
 * Confirm may run after a redeploy while its Redis plan and DB execution row
 * were created by the previous process. Require every durable copy of the
 * network to match the currently configured executor before consuming either.
 */
export function inspectTradeExecutionNetworkBinding(
  plan: TradePlan,
  executionRequest: unknown,
  runtimeNetwork: ExecutionNetwork,
): TradeExecutionNetworkBinding {
  const request = objectValue(executionRequest);
  const storedPlan = objectValue(request?.plan);
  const planNetwork = executionNetwork((plan as { network?: unknown }).network);
  const recordNetwork = executionNetwork(request?.network);
  const recordPlanNetwork = executionNetwork(storedPlan?.network);
  return {
    ok:
      planNetwork === runtimeNetwork &&
      recordNetwork === runtimeNetwork &&
      recordPlanNetwork === runtimeNetwork,
    planNetwork,
    recordNetwork,
    recordPlanNetwork,
    runtimeNetwork,
  };
}

/** Hyperliquid client order ids are 16-byte hex values. */
export function planCloid(planId: string, step: string): `0x${string}` {
  const hex = createHash('sha256').update(`hypercoco:${planId}:${step}`).digest('hex').slice(0, 32);
  return `0x${hex}`;
}

/**
 * Attach deterministic cloids before hashing/storing the plan. A retry or
 * recovery worker can therefore query the exact same exchange order instead
 * of constructing a second identity. Durable recovery still requires the
 * TradeExecution ledger; this helper only creates the stable exchange key.
 */
export function attachPlanCloids(plan: TradePlan): TradePlan {
  return {
    ...plan,
    actions: plan.actions.map((action, actionIndex) => ({
      ...action,
      payload: {
        ...action.payload,
        ...('orders' in action.payload && Array.isArray(action.payload.orders)
          ? {
              orders: action.payload.orders.map((order, orderIndex) => ({
                ...(order as Record<string, unknown>),
                c: planCloid(plan.id, `${action.step}:${actionIndex}:${orderIndex}`),
              })),
            }
          : {}),
      },
    })),
  };
}

export function openingPlanCloid(plan: TradePlan): string | null {
  const action = plan.actions.find((item) => item.step === 'order');
  const orders = action?.payload.orders;
  if (!Array.isArray(orders)) return null;
  const first = orders[0] as { c?: unknown } | undefined;
  return typeof first?.c === 'string' ? first.c : null;
}
