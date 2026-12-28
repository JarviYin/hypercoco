import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const LEAD_ADDR = '0x1111111111111111111111111111111111111111';
const ADMIN_ADDR = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const store = vi.hoisted(() => ({
  kv: new Map<string, string>(),
  index: new Set<string>(),
  followCount: 3,
  copiedVolumeUsd: 200_000,
}));

vi.mock('../src/auth/middleware.js', () => ({
  requireAuth: vi.fn(async (req: { user?: unknown }) => {
    req.user = { sub: LEAD_ADDR, chainId: 42161 };
  }),
}));
vi.mock('../src/auth/admin.js', () => ({
  requireAdmin: vi.fn(async (req: { user?: unknown }) => {
    req.user = { sub: ADMIN_ADDR, chainId: 42161 };
  }),
}));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: async (k: string) => store.kv.get(k) ?? null,
    mget: async (...keys: string[]) => keys.map((k) => store.kv.get(k) ?? null),
    set: async (k: string, v: string) => {
      store.kv.set(k, v);
      return 'OK';
    },
    sadd: async (_k: string, v: string) => {
      store.index.add(v);
      return 1;
    },
    smembers: async () => [...store.index],
  },
}));
vi.mock('../src/lib/referral-code.js', () => ({
  getOrCreateReferralCode: vi.fn(async () => 'ALPHA50'),
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: {
    smartMoney: {
      upsert: vi.fn().mockResolvedValue({ id: 'sm1' }),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    follow: {
      count: vi.fn(async () => store.followCount),
    },
    copyTrade: {
      aggregate: vi.fn(async () => ({ _sum: { filledNotionalUsd: store.copiedVolumeUsd } })),
    },
    traderSpecialty: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  },
}));

import { adminRoutes } from '../src/api/admin.js';
import { leadsRoutes } from '../src/api/leads.js';
import {
  bindTelegramGroupChat,
  buildPartnerLinks,
  getApprovedPartnerByGroupChat,
  getPartnerRebateRate,
} from '../src/leads/lead-profiles.js';
import { env } from '../src/lib/env.js';

describe('TG group owner partner onboarding, admin review & 50% rebate', () => {
  beforeEach(() => {
    store.kv.clear();
    store.index.clear();
    store.followCount = 3;
    store.copiedVolumeUsd = 200_000;
  });

  it('requires telegramGroupUrl, starts pending at 50%, and supports admin approval + rebate adjustment', async () => {
    const app = Fastify();
    await app.register(leadsRoutes);
    await app.register(adminRoutes);

    const badRes = await app.inject({
      method: 'POST',
      url: '/api/leads/apply',
      payload: {
        displayName: 'Missing Group',
        bio: 'Should fail without telegramGroupUrl',
      },
    });
    expect(badRes.statusCode).toBe(400);

    const applyRes = await app.inject({
      method: 'POST',
      url: '/api/leads/apply',
      payload: {
        telegramGroupUrl: 't.me/nvda_alpha_lounge',
        telegramGroupName: 'NVDA Alpha Lounge',
        telegramHandle: '@nvda_owner',
        estimatedMembers: 420,
        displayName: 'NVDA Alpha Desk',
        bio: 'Systematic AI chips & Nasdaq swing desk.',
        primarySector: 'ai_chips',
        focusAssets: ['xyz:NVDA', 'TSM', 'MU'],
      },
    });
    expect(applyRes.statusCode).toBe(200);
    const applied = applyRes.json();
    expect(applied.status).toBe('pending');
    expect(applied.rebateRatePct).toBe(50);
    expect(applied.botInviteUrl).toBeNull();

    // When TELEGRAM_BOT_USERNAME is configured, buildPartnerLinks emits a bot invite URL
    const prevBotUsername = env.TELEGRAM_BOT_USERNAME;
    try {
      env.TELEGRAM_BOT_USERNAME = 'example_oss_bot';
      const configuredLinks = await buildPartnerLinks(LEAD_ADDR);
      expect(configuredLinks.botInviteUrl).toBe(
        'https://t.me/example_oss_bot?startgroup=ref_ALPHA50',
      );
    } finally {
      env.TELEGRAM_BOT_USERNAME = prevBotUsername;
    }
    expect(applied.profile).toMatchObject({
      address: LEAD_ADDR,
      telegramGroupUrl: 'https://t.me/nvda_alpha_lounge',
      telegramGroupName: 'NVDA Alpha Lounge',
      telegramHandle: 'nvda_owner',
      estimatedMembers: 420,
      status: 'pending',
      verified: false,
      rebateRatePct: 50,
      focusAssets: ['NVDA', 'TSM', 'MU'],
    });

    // Pending applicant is NOT in public verified directory yet
    const publicBefore = await app.inject({ method: 'GET', url: '/api/leads/profiles' });
    expect(publicBefore.statusCode).toBe(200);
    expect(publicBefore.json().total).toBe(0);

    // Admin lists applications
    const adminList = await app.inject({ method: 'GET', url: '/api/admin/lead-applications' });
    expect(adminList.statusCode).toBe(200);
    expect(adminList.json().summary).toEqual({
      total: 1,
      pending: 1,
      approved: 0,
      rejected: 0,
    });

    // Admin approves & sets custom 65% rebate
    const reviewRes = await app.inject({
      method: 'POST',
      url: `/api/admin/lead-applications/${LEAD_ADDR}/review`,
      payload: { status: 'approved', rebateRatePct: 65, reviewNote: 'Verified active group' },
    });
    expect(reviewRes.statusCode).toBe(200);
    expect(reviewRes.json().application).toMatchObject({
      status: 'approved',
      verified: true,
      rebateRatePct: 65,
      reviewNote: 'Verified active group',
    });

    // Public directory now includes approved partner
    const publicAfter = await app.inject({ method: 'GET', url: '/api/leads/profiles' });
    expect(publicAfter.json().total).toBe(1);

    // Admin adjusts rebate rate via PATCH to 70%
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/admin/lead-applications/${LEAD_ADDR}/rebate`,
      payload: { rebateRatePct: 70 },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().application.rebateRatePct).toBe(70);

    expect(await getPartnerRebateRate(LEAD_ADDR)).toBe(0.7);

    // Re-applying metadata preserves approved status and 70% rebate
    const reapplyRes = await app.inject({
      method: 'POST',
      url: '/api/leads/apply',
      payload: {
        telegramGroupUrl: 'https://t.me/nvda_alpha_lounge_v2',
        telegramGroupName: 'NVDA Alpha Lounge v2',
      },
    });
    expect(reapplyRes.statusCode).toBe(200);
    expect(reapplyRes.json().status).toBe('approved');
    expect(reapplyRes.json().rebateRatePct).toBe(70);

    // TG group chat binding for eng-tgbot
    const bindRes = await bindTelegramGroupChat('-10099887766', LEAD_ADDR);
    expect(bindRes).toMatchObject({
      chatId: '-10099887766',
      ownerAddress: LEAD_ADDR,
      approved: true,
      rebateRatePct: 70,
    });
    const boundPartner = await getApprovedPartnerByGroupChat('-10099887766');
    expect(boundPartner?.rebateRatePct).toBe(70);

    const myRes = await app.inject({ method: 'GET', url: '/api/leads/my-application' });
    expect(myRes.statusCode).toBe(200);
    const me = myRes.json();
    expect(me.status).toBe('approved');
    expect(me.rebateRatePct).toBe(70);
    // 200,000 * 4bps (0.0004) * 70% = $56
    expect(me.stats).toMatchObject({
      activeFollowers: 3,
      copiedVolumeUsd: 200_000,
      estimatedRebateUsd: 56,
      rebateRatePct: 70,
    });
  });
});
