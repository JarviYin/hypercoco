import { HlAccountClient } from '../hyperliquid/account-client.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import { withRetry429 } from '../lib/retry.js';
import { isTelegramNotifyConfigured, sendTelegramMessage } from '../lib/telegram-notify.js';

/**
 * Transfer monitor — DMs TG-bound users when money moves in or out of their
 * Hyperliquid account (deposit / withdraw / transfer in / transfer out).
 *
 * Why: "someone moved my money and I didn't know" is the scariest moment for
 * a trader. HL exposes the full money-movement ledger via
 * userNonFundingLedgerUpdates; we poll it per user on a Redis time cursor.
 *
 * Deliberately NOT notified: accountClassTransfer (spot↔perp, the user's own
 * slot shuffling — including the one our withdraw auto-bridge performs, which
 * would otherwise double-ping every withdrawal) and subAccountTransfer. Those
 * still appear in the web Funds History view.
 *
 * Restart-safe: cursor seeds to NOW on first sight (no historical replay —
 * a Redis wipe can at worst miss a few minutes, never re-notify), and advances
 * per message only after a successful send, so a Telegram failure resumes
 * exactly where it stopped without duplicates.
 */

const CURSOR_PREFIX = 'transfer:cursor:';

interface LedgerDelta {
  type: string;
  usdc?: string;
  amount?: string;
  token?: string;
  fee?: string;
  user?: string;
  destination?: string;
}
interface LedgerUpdate {
  time: number;
  hash: string;
  delta: LedgerDelta;
}

const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');

const fmtUtcTime = (ms: number) =>
  `${new Date(ms).toISOString().replace('T', ' ').slice(0, 16)} UTC`;

const fmtAmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** Build the DM for one ledger event, or null when it shouldn't notify. */
export function formatTransferNotification(
  meAddress: string,
  u: LedgerUpdate,
  locale?: string | null,
): string | null {
  const d = u.delta;
  const amt = Number(d.usdc ?? d.amount ?? 0) || 0;
  if (amt <= 0) return null;
  const isZh = String(locale ?? '')
    .toLowerCase()
    .startsWith('zh');
  const token = d.usdc != null ? 'USDC' : (d.token ?? 'USDC').split(':')[0];
  const utc = fmtUtcTime(u.time);
  const when = isZh ? `时间 ${utc}` : `Time: ${utc}`;
  const tx = isZh
    ? `[查看交易](https://app.hyperliquid.xyz/explorer/tx/${u.hash})`
    : `[View transaction](https://app.hyperliquid.xyz/explorer/tx/${u.hash})`;

  switch (d.type) {
    case 'deposit':
      return isZh
        ? `💰 *资金到账 · 充值*\n+${fmtAmt(amt)} ${token} 已充值到你的 Hyperliquid 账户\n${when}\n${tx}`
        : `💰 *Deposit Received*\n+${fmtAmt(amt)} ${token} deposited to your Hyperliquid account\n${when}\n${tx}`;
    case 'withdraw': {
      const fee = Number(d.fee) || 0;
      const feeText =
        fee > 0 ? (isZh ? `（手续费 $${fmtAmt(fee)}）` : ` (fee $${fmtAmt(fee)})`) : '';
      return isZh
        ? `📤 *资金转出 · 提现*\n−${fmtAmt(amt)} ${token} 已从 Hyperliquid 提现${feeText}\n${when}\n${tx}`
        : `📤 *Withdrawal Sent*\n−${fmtAmt(amt)} ${token} withdrawn from Hyperliquid${feeText}\n${when}\n${tx}`;
    }
    case 'send':
    case 'spotSend':
    case 'internalTransfer': {
      const incoming = (d.destination ?? '').toLowerCase() === meAddress.toLowerCase();
      if (incoming) {
        return isZh
          ? `📥 *资金到账 · 转入*\n+${fmtAmt(amt)} ${token} 来自 \`${short(d.user)}\`\n${when}\n${tx}`
          : `📥 *Transfer Received*\n+${fmtAmt(amt)} ${token} from \`${short(d.user)}\`\n${when}\n${tx}`;
      }
      return isZh
        ? `📤 *资金转出 · 转账*\n−${fmtAmt(amt)} ${token} 发往 \`${short(d.destination)}\`\n${when}\n${tx}`
        : `📤 *Transfer Sent*\n−${fmtAmt(amt)} ${token} to \`${short(d.destination)}\`\n${when}\n${tx}`;
    }
    default:
      return null; // accountClassTransfer / subAccountTransfer / anything new — no DM
  }
}

export async function runTransferMonitor(): Promise<void> {
  if (!isTelegramNotifyConfigured()) return;
  const users = await prisma.user.findMany({
    where: { telegramChatId: { not: null } },
    select: { address: true, telegramChatId: true, locale: true },
  });
  if (users.length === 0) return;

  const client = new HlAccountClient();
  let notified = 0;
  for (const u of users) {
    try {
      const cursorKey = `${CURSOR_PREFIX}${u.address.toLowerCase()}`;
      const cursorRaw = await redis.get(cursorKey);
      if (!cursorRaw) {
        // First sight (or Redis wipe): seed to now, never replay history.
        await redis.set(cursorKey, String(Date.now()));
        continue;
      }
      const cursor = Number(cursorRaw);
      const updates = (await withRetry429(
        () =>
          client.info.userNonFundingLedgerUpdates({
            user: u.address as `0x${string}`,
            startTime: cursor + 1,
          }),
        { label: 'transfer-monitor' },
      )) as unknown as LedgerUpdate[];
      if (!Array.isArray(updates) || updates.length === 0) continue;

      for (const upd of [...updates].sort((a, b) => a.time - b.time)) {
        const msg = formatTransferNotification(u.address, upd, u.locale);
        if (msg) {
          // Throws on failure → per-user catch; cursor stays at the last
          // SENT event, so the retry resumes without duplicating.
          await sendTelegramMessage(u.telegramChatId as string, msg);
          notified++;
        }
        await redis.set(cursorKey, String(upd.time));
      }
    } catch (err) {
      logger.warn(
        { user: u.address, err: (err as Error).message },
        'transfer-monitor: user failed (continuing)',
      );
    }
  }
  if (notified > 0) logger.info({ notified }, 'transfer-monitor: notifications sent');
}
