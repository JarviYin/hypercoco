import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import type { HlFill } from './fill-sync.js';

const policySchema = z.object({
  builder: z.string(),
  referrer: z.string(),
  baseTenths: z.number().int().min(1).max(100),
  chargedTenths: z.number().int().min(1).max(100),
  rebateRate: z.number().min(0).max(1),
});
type Policy = z.infer<typeof policySchema>;
type Obj = Record<string, unknown>;
function obj(input: unknown): Obj {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Obj) : {};
}
function list(input: unknown): Obj[] {
  return Array.isArray(input) ? input.map(obj) : [];
}

// An account's fill stream also contains orders from other builders. Credit only
// exchange order IDs observed on this user's own, submitted, fee-bearing orders.
export function matchedFees(request: unknown, response: unknown, referrer: string) {
  const req = obj(request);
  const result = obj(response);
  const manual = req.kind === 'manual_order_v1';
  if (!manual && req.kind !== 'copy_trade_v1' && req.kind !== 'copy_trade_v2') return null;
  if (req.network !== (env.HL_MAINNET ? 'mainnet' : 'testnet')) return null;
  const parsed = policySchema.safeParse(manual ? req.feePolicy : obj(req.metadata).feePolicy);
  if (!parsed.success) return null;
  const policy = parsed.data;
  if (
    policy.builder !== env.HYPERCOCO_BUILDER_ADDRESS?.toLowerCase() ||
    policy.referrer !== referrer.toLowerCase() ||
    policy.chargedTenths > policy.baseTenths
  )
    return null;
  const reconciliation = obj(result.reconciliation);
  const ids: unknown[] = [obj(reconciliation.opening).oid];
  if (manual) {
    const envelope = obj(result.exchangeResponse ?? response);
    for (const status of list(obj(obj(envelope.response).data).statuses)) {
      ids.push(obj(status.filled).oid, obj(status.resting).oid);
    }
    ids.push(...list(reconciliation.children).map((child) => child.oid));
  } else {
    if (obj(req.plan).intent !== 'open') return null;
    const order = list(obj(req.plan).actions).find((item) => item.step === 'order');
    const builder = obj(obj(order?.payload).builder);
    if (
      typeof builder.b !== 'string' ||
      builder.b.toLowerCase() !== policy.builder ||
      builder.f !== policy.chargedTenths
    )
      return null;
    ids.push(
      list(result.actions).find((item) => item.step === 'order')?.oid,
      obj(result.exposure).oid,
    );
  }
  return {
    policy,
    ids: ids.filter(
      (id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0,
    ),
  };
}

export async function attributedFees(
  userId: string,
  referrer: string,
  since: Date,
  fills: HlFill[],
) {
  const pending = new Set(fills.flatMap((f) => (f.oid && Number(f.builderFee) > 0 ? [f.oid] : [])));
  const matched = new Map<number, Policy>();
  let cursor: string | undefined;
  while (pending.size) {
    const page: Array<{
      id: string;
      request: Prisma.JsonValue;
      response: Prisma.JsonValue | null;
    }> = await prisma.tradeExecution.findMany({
      where: { userId, simulated: false, submittedAt: { gte: since } },
      select: { id: true, request: true, response: true },
      orderBy: { id: 'desc' },
      take: 250,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const row of page) {
      const match = matchedFees(row.request, row.response, referrer);
      if (match) for (const id of match.ids) if (pending.delete(id)) matched.set(id, match.policy);
    }
    if (page.length < 250) break;
    cursor = page[page.length - 1]?.id;
  }
  return matched;
}

export function rebateForFill(fee: string, policy: Policy) {
  return new Prisma.Decimal(fee)
    .mul(policy.baseTenths)
    .mul(policy.rebateRate)
    .div(policy.chargedTenths)
    .toDecimalPlaces(8, Prisma.Decimal.ROUND_DOWN);
}
