import { onChainAgentStatus } from '../hyperliquid/info.js';
import { alertAdmins } from '../lib/admin-alert.js';
import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import { isTelegramNotifyConfigured, sendTelegramMessage } from '../lib/telegram-notify.js';

export type Locale = 'zh' | 'en';

function resolveLocale(raw?: string | null): Locale {
  return String(raw ?? '')
    .toLowerCase()
    .startsWith('zh')
    ? 'zh'
    : 'en';
}

/**
 * Agent Wallet authorization expiry watchdog.
 *
 * Hyperliquid expires/prunes API wallets (default 90 days; we register with a
 * `valid_until` suffix up to 180) — and prunes them early when the registering
 * account stops holding funds. Our DB `agentApprovedAt` stays "approved" while
 * the chain no longer recognizes the agent, so every order then fails with the
 * cryptic "User or API Wallet 0x… does not exist". The executor/readiness now
 * fail closed with a friendly message; this worker closes the loop PROACTIVELY:
 *
 *   - 7/3/1 days before expiry → DM the TG-bound user to re-approve.
 *   - already expired/missing → re-nudge every 3 days until they re-approve.
 *   - aggregated count alert to admins (once/day) when expired users exist.
 *
 * Re-approval is a one-signature action at /onboard; funds and
 * positions are untouched. Deduped per (user, authorization epoch, threshold)
 * in Redis, so re-approval resets the reminder cycle. Read-only at the
 * exchange: one weight-20 extraAgents info call per TG-bound approved user
 * per tick — trivial vs the shared HL IP budget at current scale (revisit
 * past ~1k users). Ticks hourly; sends only at the target UTC hour.
 */

const TARGET_UTC_HOUR = 2; // 02:00 UTC daily reminder window
const DAY_MS = 86_400_000;
const REMIND_THRESHOLDS_DAYS = [7, 3, 1] as const;
const FLAG_TTL_SECONDS = 200 * 86_400; // outlives any single authorization epoch
const EXPIRED_RENUDGE_TTL_SECONDS = 3 * 86_400;

/** Most recent reminder milestone passed at `daysLeft` (7/3/1), else null. */
export function reminderThreshold(daysLeft: number): number | null {
  if (daysLeft > REMIND_THRESHOLDS_DAYS[0]) return null; // outside the window
  // Thresholds are descending, so the first one ≤ daysLeft is the most recent
  // milestone passed (e.g. 6 → 3: the 7-day milestone is already past, the
  // 3-day one is still ahead). daysLeft ≤ 0 is the expired path → null.
  for (const t of REMIND_THRESHOLDS_DAYS) {
    if (t <= daysLeft) return t;
  }
  return null;
}

export function agentAuthReminderMessage(
  locale: Locale,
  daysLeft: number | null,
  webUrl: string = env.PUBLIC_WEB_URL,
): string {
  const base = webUrl?.replace(/\/+$/, '');
  const onboardUrl = base ? `${base}/onboard` : '/onboard';
  const onboardLabel = onboardUrl.replace(/^https?:\/\//i, '');
  if (daysLeft == null || daysLeft <= 0) {
    return locale === 'zh'
      ? `⚠️ *Agent 授权已失效*\n你的 HyperCoco Agent Wallet 授权在 Hyperliquid 上已过期或被清除，目前无法通过 HyperCoco 下单。\n\n👉 打开 [${onboardLabel}](${onboardUrl}) 重新完成一次「启用交易」签名即可恢复（资金与仓位不受影响）。`
      : `⚠️ *Agent authorization inactive*\nYour HyperCoco Agent Wallet authorization has expired or been removed on Hyperliquid, so orders can no longer be placed through HyperCoco.\n\n👉 Re-sign "Enable trading" at [${onboardLabel}](${onboardUrl}) to restore it (funds and positions are unaffected).`;
  }
  return locale === 'zh'
    ? `⏰ *Agent 授权即将到期（剩 ${daysLeft} 天）*\n到期后你将无法通过 HyperCoco 下单。\n\n👉 现在去 [${onboardLabel}](${onboardUrl}) 重新签名一次即可续期，避免交易中断。`
    : `⏰ *Agent authorization expires in ${daysLeft}d*\nAfter that you won't be able to place orders through HyperCoco.\n\n👉 Re-sign now at [${onboardLabel}](${onboardUrl}) to renew and avoid trading downtime.`;
}

export async function runAgentAuthExpiryReminder(): Promise<void> {
  const now = new Date();
  if (now.getUTCHours() !== TARGET_UTC_HOUR) return;
  if (!isTelegramNotifyConfigured()) return;

  const users = await prisma.user.findMany({
    where: {
      agentApprovedAt: { not: null },
      agentAddress: { not: null },
      telegramChatId: { not: null },
    },
    select: { address: true, agentAddress: true, telegramChatId: true, locale: true },
  });
  if (users.length === 0) return;

  const nowMs = Date.now();
  let reminded = 0;
  let expiredNotified = 0;
  for (const u of users) {
    const addr = u.address.toLowerCase();
    try {
      const status = await onChainAgentStatus(addr, u.agentAddress as string, nowMs);
      if (!status.known) continue; // info-endpoint hiccup — next tick retries
      const chatId = u.telegramChatId as string;
      const locale = resolveLocale(u.locale);

      if (status.registered) {
        const daysLeft = status.validUntil
          ? Math.ceil((status.validUntil - nowMs) / DAY_MS)
          : Number.POSITIVE_INFINITY;
        const threshold = reminderThreshold(daysLeft);
        if (threshold == null) continue;
        // Epoch = expiry day, so a re-approval (new validUntil) resets the cycle.
        const epoch = Math.floor((status.validUntil as number) / DAY_MS);
        const flagKey = `agentexp:${addr}:remind:${epoch}:${threshold}`;
        if (await redis.get(flagKey)) continue;
        await sendTelegramMessage(chatId, agentAuthReminderMessage(locale, daysLeft));
        await redis.set(flagKey, '1', 'EX', FLAG_TTL_SECONDS);
        reminded++;
      } else {
        const flagKey = `agentexp:${addr}:expired`;
        if (await redis.get(flagKey)) continue;
        await sendTelegramMessage(chatId, agentAuthReminderMessage(locale, null));
        await redis.set(flagKey, '1', 'EX', EXPIRED_RENUDGE_TTL_SECONDS);
        expiredNotified++;
      }
    } catch (err) {
      logger.warn(
        { addr, err: (err as Error).message },
        'agent-auth-expiry: user failed (continuing)',
      );
    }
  }

  if (reminded > 0 || expiredNotified > 0) {
    logger.info({ reminded, expiredNotified }, 'agent-auth-expiry: notifications sent');
  }
  if (expiredNotified > 0) {
    const base = env.PUBLIC_WEB_URL?.replace(/\/+$/, '');
    const onboardUrl = base ? `${base}/onboard` : '/onboard';
    await alertAdmins(
      `⚠️ *Agent authorization expired*: notified ${expiredNotified} user(s) to re-approve their Agent Wallet at ${onboardUrl}.`,
      {
        dedupeKey: `agentexp-admin:${now.toISOString().slice(0, 10)}`,
        dedupeTtlSec: 48 * 3600,
      },
    );
  }
}
