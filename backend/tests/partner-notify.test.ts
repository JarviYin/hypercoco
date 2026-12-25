import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  alertAdmins: vi.fn(),
  sendMessage: vi.fn(),
  findUnique: vi.fn(),
  buildPartnerLinks: vi.fn(),
}));

vi.mock('../src/lib/admin-alert.js', () => ({
  alertAdmins: mocks.alertAdmins,
}));
vi.mock('../src/lib/telegram-notify.js', () => ({
  isTelegramNotifyConfigured: () => true,
  sendTelegramMessage: mocks.sendMessage,
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: { user: { findUnique: mocks.findUnique } },
}));
vi.mock('../src/leads/lead-profiles.js', () => ({
  buildPartnerLinks: mocks.buildPartnerLinks,
}));

import {
  notifyAdminsOfPartnerApplication,
  notifyApplicantOfPartnerReview,
} from '../src/leads/partner-notify.js';

const sampleProfile = {
  address: '0x1111111111111111111111111111111111111111',
  displayName: 'Alpha Perps',
  bio: '24/7 US Stocks & Crypto group',
  primarySector: 'us_stocks',
  focusAssets: ['NVDA', 'BTC'],
  xHandle: null,
  telegramHandle: '@alphalead',
  telegramGroupUrl: 'https://t.me/alpha_perps',
  telegramGroupName: 'Alpha Perps Lounge',
  estimatedMembers: 1200,
  status: 'pending' as const,
  rebateRatePct: 50,
  reviewedAt: null,
  reviewedBy: null,
  reviewNote: null,
  telegramGroupChatId: null,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
};

describe('partner-notify', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.alertAdmins.mockResolvedValue(undefined);
    mocks.sendMessage.mockResolvedValue(true);
    mocks.buildPartnerLinks.mockResolvedValue({
      shareUrl: 'https://hypercoco.com/?ref=alpha',
      botInviteUrl: 'https://t.me/hypercocobot?startgroup=ref_alpha',
    });
  });

  it('alerts admins with group URL and admin review button on application', async () => {
    await notifyAdminsOfPartnerApplication(sampleProfile);
    expect(mocks.alertAdmins).toHaveBeenCalledTimes(1);
    const [msg, opts] = mocks.alertAdmins.mock.calls[0] as [string, { buttons?: unknown }];
    expect(msg).toContain('Alpha Perps Lounge');
    expect(msg).toContain('https://t.me/alpha_perps');
    expect(msg).toContain('/admin');
    expect(opts.buttons).toBeDefined();
  });

  it('DMs bound applicant on approval with active rebate rate', async () => {
    mocks.findUnique.mockResolvedValue({ telegramChatId: '998877', locale: 'zh' });
    const sent = await notifyApplicantOfPartnerReview(
      { ...sampleProfile, status: 'approved', rebateRatePct: 60 },
      'review',
    );
    expect(sent).toBe(true);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const [chatId, text] = mocks.sendMessage.mock.calls[0] as [string, string];
    expect(chatId).toBe('998877');
    expect(text).toContain('60%');
    expect(text).toContain('已通过');
  });

  it('DMs bound applicant in English on rejection with reason', async () => {
    mocks.findUnique.mockResolvedValue({ telegramChatId: '998877', locale: 'en' });
    const sent = await notifyApplicantOfPartnerReview(
      { ...sampleProfile, status: 'rejected', reviewNote: 'Group link expired' },
      'review',
    );
    expect(sent).toBe(true);
    const [, text] = mocks.sendMessage.mock.calls[0] as [string, string];
    expect(text).toContain('Group link expired');
    expect(text).toContain('not approved');
  });

  it('returns false gracefully when applicant has not bound Telegram', async () => {
    mocks.findUnique.mockResolvedValue({ telegramChatId: null, locale: 'zh' });
    const sent = await notifyApplicantOfPartnerReview(
      { ...sampleProfile, status: 'approved' },
      'review',
    );
    expect(sent).toBe(false);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
});
