import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/admin.js';
import {
  listLeadApplications,
  reviewLeadApplication,
  updatePartnerRebateRate,
} from '../leads/lead-profiles.js';
import { notifyApplicantOfPartnerReview } from '../leads/partner-notify.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';

const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/admin/stats
   * Core platform summary (users, tracked leads, active follows, copy trades, builder fees).
   */
  app.get('/api/admin/stats', { preHandler: [requireAdmin] }, async () => {
    const [
      userCount,
      smartMoneyCount,
      followsActive,
      copyTradesTotal,
      copyTradesLast24h,
      userFillsTotal,
      builderFeeAgg,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.smartMoney.count({ where: { isActive: true } }),
      prisma.follow.count({ where: { enabled: true } }),
      prisma.copyTrade.count(),
      prisma.copyTrade.count({
        where: { triggeredAt: { gte: new Date(Date.now() - 86_400_000) } },
      }),
      prisma.userFill.count(),
      prisma.userFill.aggregate({
        _sum: { builderFee: true, fee: true },
      }),
    ]);

    return {
      users: userCount,
      smartMoney: smartMoneyCount,
      followsActive,
      copyTrades: {
        total: copyTradesTotal,
        last24h: copyTradesLast24h,
      },
      userFills: {
        total: userFillsTotal,
        sumBuilderFee: builderFeeAgg._sum.builderFee?.toString() ?? '0',
        sumFee: builderFeeAgg._sum.fee?.toString() ?? '0',
      },
      generatedAt: Date.now(),
    };
  });

  /**
   * GET /api/admin/users?limit&offset
   */
  app.get('/api/admin/users', { preHandler: [requireAdmin] }, async (req, reply) => {
    const parsed = pageQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const [total, rows] = await Promise.all([
      prisma.user.count(),
      prisma.user.findMany({
        orderBy: { createdAt: 'desc' },
        skip: parsed.data.offset,
        take: parsed.data.limit,
        select: {
          address: true,
          agentAddress: true,
          agentApprovedAt: true,
          builderApproved: true,
          builderMaxFeeBps: true,
          telegramChatId: true,
          createdAt: true,
        },
      }),
    ]);
    return { total, ...parsed.data, users: rows };
  });

  /**
   * GET /api/admin/follows
   */
  app.get('/api/admin/follows', { preHandler: [requireAdmin] }, async (req, reply) => {
    const parsed = pageQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const [total, rows] = await Promise.all([
      prisma.follow.count(),
      prisma.follow.findMany({
        orderBy: { createdAt: 'desc' },
        skip: parsed.data.offset,
        take: parsed.data.limit,
        include: {
          user: { select: { address: true } },
          smartMoney: { select: { address: true, cohort: true, pnlAllTime: true } },
        },
      }),
    ]);
    return { total, ...parsed.data, follows: rows };
  });

  /**
   * GET /api/admin/recent-fills?limit
   */
  app.get('/api/admin/recent-fills', { preHandler: [requireAdmin] }, async (req, reply) => {
    const parsed = pageQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const [total, rows] = await Promise.all([
      prisma.userFill.count(),
      prisma.userFill.findMany({
        orderBy: { filledAt: 'desc' },
        skip: parsed.data.offset,
        take: parsed.data.limit,
        include: { user: { select: { address: true } } },
      }),
    ]);
    return { total, ...parsed.data, fills: rows };
  });

  /**
   * GET /api/admin/lead-applications
   * List all partner fee-share applications (pending first, then approved, then rejected).
   */
  app.get('/api/admin/lead-applications', { preHandler: [requireAdmin] }, async () => {
    const applications = await listLeadApplications();
    return {
      applications,
      summary: {
        total: applications.length,
        pending: applications.filter((a) => a.status === 'pending').length,
        approved: applications.filter((a) => a.status === 'approved').length,
        rejected: applications.filter((a) => a.status === 'rejected').length,
      },
      builderFeeBps: env.HYPERCOCO_BUILDER_FEE_BPS,
    };
  });

  /**
   * POST /api/admin/lead-applications/:address/review
   * Approve or reject a partner fee-share application (and optionally set rebateRatePct 0..80).
   */
  app.post(
    '/api/admin/lead-applications/:address/review',
    { preHandler: [requireAdmin] },
    async (req, reply) => {
      const addrParsed = z
        .object({ address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'invalid EVM address') })
        .safeParse(req.params);
      if (!addrParsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: addrParsed.error.flatten() });
      }
      const bodyParsed = z
        .object({
          status: z.enum(['approved', 'rejected', 'pending']),
          rebateRatePct: z.coerce.number().int().min(0).max(80).optional(),
          reviewNote: z.string().trim().max(300).optional(),
        })
        .safeParse(req.body ?? {});
      if (!bodyParsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: bodyParsed.error.flatten() });
      }
      const application = await reviewLeadApplication(addrParsed.data.address, {
        ...bodyParsed.data,
        reviewedBy: req.user.sub,
      });
      if (!application) {
        return reply.code(404).send({ error: 'NotFound', message: 'Application not found' });
      }
      const notifiedViaTelegram = await notifyApplicantOfPartnerReview(application, 'review');
      return { ok: true, application, notifiedViaTelegram };
    },
  );

  /**
   * PATCH /api/admin/lead-applications/:address/rebate
   * Adjust an applicant / partner's rebate percentage (0..80).
   */
  app.patch(
    '/api/admin/lead-applications/:address/rebate',
    { preHandler: [requireAdmin] },
    async (req, reply) => {
      const addrParsed = z
        .object({ address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'invalid EVM address') })
        .safeParse(req.params);
      if (!addrParsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: addrParsed.error.flatten() });
      }
      const bodyParsed = z
        .object({
          rebateRatePct: z.coerce.number().int().min(0).max(80),
        })
        .safeParse(req.body ?? {});
      if (!bodyParsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: bodyParsed.error.flatten() });
      }
      const application = await updatePartnerRebateRate(
        addrParsed.data.address,
        bodyParsed.data.rebateRatePct,
        req.user.sub,
      );
      if (!application) {
        return reply.code(404).send({ error: 'NotFound', message: 'Application not found' });
      }
      const notifiedViaTelegram = await notifyApplicantOfPartnerReview(application, 'rebate');
      return { ok: true, application, notifiedViaTelegram };
    },
  );
}
