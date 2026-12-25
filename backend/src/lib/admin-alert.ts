import { prisma } from './db.js';
import { env } from './env.js';
import { logger } from './logger.js';
import { redis } from './redis.js';
import {
  type TelegramUrlButton,
  isTelegramNotifyConfigured,
  sendTelegramMessage,
} from './telegram-notify.js';

function adminAddressList(): string[] {
  return env.ADMIN_ADDRESSES.split(',')
    .map((a) => a.trim().toLowerCase())
    .filter((a) => /^0x[a-f0-9]{40}$/.test(a));
}

/** Admin wallets that have bound a Telegram chat (the only ones we can DM). */
export async function getAdminChatIds(): Promise<string[]> {
  const addrs = adminAddressList();
  if (addrs.length === 0) return [];
  const users = await prisma.user.findMany({
    where: { address: { in: addrs }, telegramChatId: { not: null } },
    select: { telegramChatId: true },
  });
  return users.map((u) => u.telegramChatId).filter((c): c is string => !!c);
}

/**
 * Optional fire-and-forget Telegram alert to admins (when TELEGRAM_BOT_TOKEN is set).
 * Never throws; dedupes repeated alerts via Redis.
 */
export async function alertAdmins(
  message: string,
  opts?: { dedupeKey?: string; dedupeTtlSec?: number; buttons?: TelegramUrlButton[][] },
): Promise<void> {
  try {
    if (!isTelegramNotifyConfigured()) return;
    if (opts?.dedupeKey) {
      const k = `admin-alert:${opts.dedupeKey}`;
      if (await redis.get(k)) return;
      await redis.set(k, '1', 'EX', opts.dedupeTtlSec ?? 3600);
    }
    const chatIds = await getAdminChatIds();
    if (chatIds.length === 0) return;
    for (const chatId of chatIds) {
      try {
        await sendTelegramMessage(chatId, message, { buttons: opts?.buttons });
      } catch (err) {
        logger.warn({ err: (err as Error).message, chatId }, 'admin-alert: send failed');
      }
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'admin-alert: failed');
  }
}
