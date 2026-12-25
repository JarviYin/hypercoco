import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/admin.js';
import { requireAuth } from '../auth/middleware.js';
import { getPartnerRebateRate } from '../leads/lead-profiles.js';
import { prisma } from '../lib/db.js';
import { getOrCreateReferralCode, resolveReferrerAddress } from '../lib/referral-code.js';

// ref is either a short referral code (e.g. "7KQ9M") or — for older links — a raw 0x address.
const bindBodySchema = z.object({
  ref: z.string().min(3).max(64),
});

/**
 * Referral / rebate endpoints.
 *
 * Attribution model: each user has a short shareable code (User.referralCode) used in
 * `hypercoco.com/?ref=<code>`. On bind the code resolves back to the referrer's ADDRESS, which
 * is what `referredBy` and the rebate ledger key on. Old `?ref=<address>` links still work.
 * `referredBy` is immutable after the first set (no re-attribution, no self-referral). Rebate
 * accrual happens in the rebate-sync worker (50% of the referee's builder fees).
 */
export async function referralRoutes(app: FastifyInstance): Promise<void> {
  /**
   * POST /api/referral/bind — attribute the authenticated user to a referrer.
   * Idempotent + immutable: only sets referredBy if it's currently empty, the
   * referrer isn't the user themselves, and the referrer is a real HyperCoco user.
   */
  app.post('/api/referral/bind', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = bindBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const self = req.user.sub.toLowerCase();
    // Resolve the ref (short code or address) to the referrer's address.
    const ref = await resolveReferrerAddress(parsed.data.ref);
    if (!ref) return { bound: false, reason: 'unknown_referrer' };

    if (ref === self) {
      return { bound: false, reason: 'self' };
    }

    const me = await prisma.user.findUnique({
      where: { address: self },
      select: { referredBy: true },
    });
    // The user row should exist post-login; if not, nothing to attribute yet.
    if (!me) return { bound: false, reason: 'no_user' };
    if (me.referredBy) return { bound: false, reason: 'already', referredBy: me.referredBy };

    const referrer = await prisma.user.findUnique({
      where: { address: ref },
      select: { id: true },
    });
    if (!referrer) return { bound: false, reason: 'unknown_referrer' };

    await prisma.user.update({
      where: { address: self },
      data: { referredBy: ref, referredAt: new Date() },
    });
    req.log.info({ referee: self, referrer: ref }, 'referral: bound');
    return { bound: true, referredBy: ref };
  });

  /**
   * GET /api/referral — the authenticated user's referral code + earnings stats.
   * The frontend builds the share link as `${origin}/?ref=${code}`.
   */
  app.get('/api/referral', { preHandler: [requireAuth] }, async (req) => {
    const self = req.user.sub.toLowerCase();
    const [refereeCount, paidAgg, unpaidAgg, lastPaid, me, code, rebateRate] = await Promise.all([
      prisma.user.count({ where: { referredBy: self } }),
      prisma.rebate.aggregate({
        where: { referrerAddress: self, paidAt: { not: null } },
        _sum: { rebateUsd: true },
      }),
      prisma.rebate.aggregate({
        where: { referrerAddress: self, paidAt: null },
        _sum: { rebateUsd: true },
      }),
      prisma.rebate.findFirst({
        where: { referrerAddress: self, paidTxHash: { not: null } },
        orderBy: { paidAt: 'desc' },
        select: { paidTxHash: true },
      }),
      prisma.user.findUnique({ where: { address: self }, select: { referredBy: true } }),
      getOrCreateReferralCode(self),
      getPartnerRebateRate(self),
    ]);
    const paidRebateUsd = Number(paidAgg._sum.rebateUsd ?? 0);
    const unpaidRebateUsd = Number(unpaidAgg._sum.rebateUsd ?? 0);
    return {
      // Short shareable code; fall back to the address if generation somehow failed.
      code: code ?? self,
      refereeCount,
      // Total earned (back-compat) + the paid/unpaid split so the UI can show
      // 待发放/已发放 honestly with on-chain proof, instead of one ambiguous
      // all-time number that never moves after a payout.
      totalRebateUsd: paidRebateUsd + unpaidRebateUsd,
      paidRebateUsd,
      unpaidRebateUsd,
      lastPaidTxHash: lastPaid?.paidTxHash ?? null,
      rebateRate,
      referredBy: me?.referredBy ?? null,
    };
  });

  /**
   * POST /api/admin/referral/:referrerAddress/pay  { txHash }
   * Founder paid a referrer their accrued rebate on-chain (Arbitrum USDC),
   * manually, then stamps the tx here. Marks ALL of that referrer's currently
   * unpaid rebate rows paid (paidAt + paidTxHash). Idempotent: once stamped
   * there are no unpaid rows, so a re-call returns 409 — no double payout
   * record. Mirrors the competition /pay money gate.
   */
  app.post(
    '/api/admin/referral/:referrerAddress/pay',
    { preHandler: [requireAdmin] },
    async (req, reply) => {
      const referrer = (req.params as { referrerAddress: string }).referrerAddress.toLowerCase();
      const parsed = z.object({ txHash: z.string().min(4).max(120) }).safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      const due = await prisma.rebate.aggregate({
        where: { referrerAddress: referrer, paidAt: null },
        _sum: { rebateUsd: true },
        _count: true,
      });
      if (!due._count) {
        return reply.code(409).send({ error: 'NothingDue', message: 'no unpaid rebates' });
      }
      const res = await prisma.rebate.updateMany({
        where: { referrerAddress: referrer, paidAt: null },
        data: { paidAt: new Date(), paidTxHash: parsed.data.txHash },
      });
      return {
        ok: true,
        referrer,
        rowsPaid: res.count,
        amountUsd: Number(due._sum.rebateUsd ?? 0),
      };
    },
  );
}
