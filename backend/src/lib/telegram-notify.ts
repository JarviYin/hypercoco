import { env } from './env.js';
import { logger } from './logger.js';

export interface TelegramUrlButton {
  text: string;
  url: string;
}

export interface TelegramSendOptions {
  parseMode?: 'Markdown' | 'HTML';
  buttons?: TelegramUrlButton[][];
}

/**
 * Optional, zero-dependency Telegram Bot API notifier.
 * No-ops cleanly when TELEGRAM_BOT_TOKEN is unset.
 */
export async function sendTelegramMessage(
  chatId: string,
  text: string,
  opts?: TelegramSendOptions,
): Promise<boolean> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return false;

  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: opts?.parseMode ?? 'Markdown',
    link_preview_options: { is_disabled: true },
  };
  if (opts?.buttons && opts.buttons.length > 0) {
    body.reply_markup = { inline_keyboard: opts.buttons };
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    logger.warn(
      { status: res.status, chatId, detail: detail.slice(0, 200) },
      'telegram-notify failed',
    );
    throw new Error(`Telegram API ${res.status}: ${detail.slice(0, 200)}`);
  }
  return true;
}

export function isTelegramNotifyConfigured(): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN);
}
