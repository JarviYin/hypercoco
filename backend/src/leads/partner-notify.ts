import { alertAdmins } from '../lib/admin-alert.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import {
  type TelegramUrlButton,
  isTelegramNotifyConfigured,
  sendTelegramMessage,
} from '../lib/telegram-notify.js';
import { type LeadTraderProfile, buildPartnerLinks } from './lead-profiles.js';

function shortAddr(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

/**
 * Notify Telegram-bound admins when a user submits or updates a Partner
 * fee-share application. Optional (no-op when TELEGRAM_BOT_TOKEN is unset).
 */
export async function notifyAdminsOfPartnerApplication(profile: LeadTraderProfile): Promise<void> {
  try {
    const baseWeb = env.PUBLIC_WEB_URL.replace(/\/+$/, '');
    const adminUrl = `${baseWeb}/admin`;
    const statusLabel = profile.status === 'approved' ? 'profile updated' : 'pending review';
    const lines = [
      `🔔 *Partner Application (${statusLabel})*`,
      `• Group: ${profile.telegramGroupName || profile.displayName || 'N/A'}`,
      `• Group URL: ${profile.telegramGroupUrl || 'N/A'}`,
      profile.telegramHandle ? `• Owner Telegram: ${profile.telegramHandle}` : null,
      profile.estimatedMembers ? `• Est. members: ${profile.estimatedMembers}` : null,
      `• Wallet: \`${shortAddr(profile.address)}\``,
      `• Rebate rate: ${profile.rebateRatePct}% (base ${env.HYPERCOCO_BUILDER_FEE_BPS}bps)`,
      profile.bio ? `• Notes: ${profile.bio.slice(0, 140)}` : null,
      '',
      `👉 Review in admin panel: ${adminUrl}`,
    ].filter((x): x is string => Boolean(x));

    await alertAdmins(lines.join('\n'), {
      buttons: [[{ text: '🔗 Open Admin Review', url: adminUrl }]],
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'partner-notify: admin alert failed');
  }
}

/**
 * Notify an applicant via optional Telegram DM when an admin approves, rejects,
 * or adjusts their partner rebate rate. Returns true if delivered.
 */
export async function notifyApplicantOfPartnerReview(
  application: LeadTraderProfile,
  kind: 'review' | 'rebate' = 'review',
): Promise<boolean> {
  try {
    if (!isTelegramNotifyConfigured()) return false;
    const addr = application.address.toLowerCase();
    const user = await prisma.user.findUnique({
      where: { address: addr },
      select: { telegramChatId: true, locale: true },
    });
    const chatId = user?.telegramChatId;
    if (!chatId) return false;

    const isEn = String(user?.locale ?? '')
      .toLowerCase()
      .startsWith('en');
    const links = await buildPartnerLinks(addr);
    const baseWeb = env.PUBLIC_WEB_URL.replace(/\/$/, '');
    const applyUrl = `${baseWeb}/leaderboard?apply=1`;

    let text: string;
    let buttons: TelegramUrlButton[][];

    if (kind === 'rebate') {
      text = isEn
        ? [
            `💰 *Partner Rebate Rate Updated*`,
            `Your HyperCoco Partner rebate rate is now *${application.rebateRatePct}%* of the ${env.HYPERCOCO_BUILDER_FEE_BPS}bps builder fee (settled in USDC).`,
            `• Group: ${application.telegramGroupName || application.telegramGroupUrl || 'Your Group'}`,
            `• Share Link: ${links.shareUrl}`,
          ].join('\n')
        : [
            `💰 *TG 群主返佣比例已调整*`,
            `你的 HyperCoco 群主返佣比例已更新为 *${application.rebateRatePct}%*（基础 ${env.HYPERCOCO_BUILDER_FEE_BPS}bps 手续费，USDC 结算）。`,
            `• 群组：${application.telegramGroupName || application.telegramGroupUrl || '你的 TG 群'}`,
            `• 推广链接：${links.shareUrl}`,
          ].join('\n');
      buttons = [[{ text: isEn ? '🔗 Open Partner Panel' : '🔗 查看合伙人面板', url: applyUrl }]];
    } else if (application.status === 'approved') {
      text = isEn
        ? [
            `🎉 *Partner Application Approved!*`,
            `Welcome aboard! Your active rebate rate is *${application.rebateRatePct}%* of the ${env.HYPERCOCO_BUILDER_FEE_BPS}bps builder fee.`,
            `• Group: ${application.telegramGroupName || application.telegramGroupUrl || 'Approved Group'}`,
            `• Distribution Link: ${links.shareUrl}`,
            application.reviewNote ? `• Admin Note: ${application.reviewNote}` : null,
          ]
            .filter((x): x is string => x !== null)
            .join('\n')
        : [
            `🎉 *恭喜！你的群主合作申请已通过*`,
            `当前生效返佣比例：*${application.rebateRatePct}%*（${env.HYPERCOCO_BUILDER_FEE_BPS}bps Builder Fee，USDC 结算）。`,
            `• 群组：${application.telegramGroupName || application.telegramGroupUrl || '已认证群组'}`,
            `• 专属分发链接：${links.shareUrl}`,
            application.reviewNote ? `• 审核备注：${application.reviewNote}` : null,
          ]
            .filter((x): x is string => x !== null)
            .join('\n');
      buttons = [[{ text: isEn ? '🔗 Open Partner Panel' : '🔗 查看合伙人面板', url: applyUrl }]];
    } else if (application.status === 'rejected') {
      text = isEn
        ? [
            `⚠️ *Partner Application Update*`,
            `Your application for ${application.telegramGroupName || application.telegramGroupUrl || shortAddr(addr)} was not approved at this time.`,
            application.reviewNote ? `• Reason: ${application.reviewNote}` : null,
            '',
            `You can update your group details and resubmit anytime.`,
          ]
            .filter((x): x is string => x !== null)
            .join('\n')
        : [
            `⚠️ *群主合作申请审核结果*`,
            `你的申请（${application.telegramGroupName || application.telegramGroupUrl || shortAddr(addr)}）本次暂未通过审核。`,
            application.reviewNote ? `• 审核说明：${application.reviewNote}` : null,
            '',
            `你可以补充群组信息后随时重新提交。`,
          ]
            .filter((x): x is string => x !== null)
            .join('\n');
      buttons = [[{ text: isEn ? '✏️ Edit & Resubmit' : '✏️ 修改并重新申请', url: applyUrl }]];
    } else {
      return false;
    }

    return await sendTelegramMessage(chatId, text, { buttons });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, address: application.address },
      'partner-notify: applicant DM failed',
    );
    return false;
  }
}
