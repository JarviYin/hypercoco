import { type HlTrafficClass, hlRequestGate } from './hl-request-gate.js';
import { logger } from './logger.js';

/**
 * A transient client-side network timeout. HL's transport aborts the fetch via
 * `AbortSignal.timeout(...)` (default 10s), and the SDK wraps the resulting
 * DOMException as `HttpRequestError: Unknown error while making an HTTP request:
 * TimeoutError: The operation was aborted due to timeout`.
 *
 * SAFETY: a client-side abort does NOT prove the exchange did not process the
 * request — the body may have reached HL before the client gave up. Retrying is
 * therefore only safe for IDEMPOTENT reads (info endpoints). It must NEVER be
 * enabled for exchange writes (order / cancel / usdSend), where a retry could
 * double-submit. Callers opt in via `retryTimeout: true` on read paths only.
 */
function isTransientTimeout(msg: string): boolean {
  return (
    msg.includes('TimeoutError') ||
    msg.includes('aborted due to timeout') ||
    msg.includes('The operation was aborted')
  );
}

/**
 * Transient upstream edge / transport errors (e.g. Hyperliquid 500/502/503/504
 * reloads or brief TCP resets). Safe to retry on idempotent read paths
 * (`retryTimeout: true`), never on exchange writes.
 */
export function isTransientUpstreamError(msg: string): boolean {
  return (
    /\b(500|502|503|504)\b/.test(msg) ||
    /Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out/i.test(msg) ||
    /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|fetch failed|socket hang up|other side closed/i.test(
      msg,
    )
  );
}

/**
 * Any transient Hyperliquid info-read failure (upstream 5xx, 429 rate-limit,
 * client read timeout, or socket reset) — used by polling workers like
 * copy-engine so single-tick blips don't fire immediate pager spam.
 */
export function isTransientReadError(msg: string): boolean {
  return (
    isTransientUpstreamError(msg) ||
    isTransientTimeout(msg) ||
    /\b429\b|Too Many Requests/i.test(msg)
  );
}

/**
 * Strip raw HTML bodies (such as nginx 502 pages) and collapse whitespace so
 * logs, health checks, and Telegram alerts remain concise and readable.
 */
export function sanitizeUpstreamError(err: unknown, maxLen = 160): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let cleaned = raw;
  if (/<html[\s>]|<title>/i.test(raw)) {
    const titleMatch = raw.match(/<title>\s*([^<]+?)\s*<\/title>/i);
    const prefix = raw
      .split(/<html|<head|<!doctype/i)[0]
      ?.replace(/[-\s:]+$/, '')
      .trim();
    const title = titleMatch?.[1]?.trim();
    if (title && prefix && !prefix.toLowerCase().includes(title.toLowerCase())) {
      cleaned = `${prefix} (${title})`;
    } else {
      cleaned = title || prefix || 'Upstream HTTP gateway error';
    }
  } else {
    cleaned = raw.replace(/<[^>]+>/g, ' ');
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length > maxLen) {
    cleaned = `${cleaned.slice(0, maxLen - 1)}…`;
  }
  return cleaned || 'Unknown upstream error';
}

/**
 * Retry a Hyperliquid call on 429 (rate limit) with exponential backoff, and —
 * when `retryTimeout` is set — also on transient client-side timeouts and
 * transient upstream 502/503/504/network blips.
 *
 * Use this around every HL info / exchange call in user-facing flows.
 * Info reads are idempotent so retry is always safe. Exchange writes
 * are NOT idempotent in general (an order could partial-fill before
 * 429/502, then a retry would double-fill) — so `retryTimeout` defaults to
 * FALSE for exchange writes, keeping strict 429-only behavior on orders.
 */
export async function withRetry429<T>(
  fn: () => Promise<T>,
  opts: {
    attempts?: number;
    baseDelayMs?: number;
    label?: string;
    traffic?: HlTrafficClass;
    weight?: number;
    actualWeight?: (result: T) => number;
    /** Idempotent reads only: also retry transient timeouts and 502/503/504 upstream blips. */
    retryTimeout?: boolean;
  } = {},
): Promise<T> {
  const {
    attempts = 4,
    baseDelayMs = 1200,
    label = 'hl',
    traffic = 'interactive',
    weight = 1,
    actualWeight,
    retryTimeout = false,
  } = opts;
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await hlRequestGate.run(fn, { traffic, weight, actualWeight });
    } catch (err) {
      const msg = (err as Error)?.message ?? '';
      const is429 = msg.includes('429') || msg.includes('Too Many Requests');
      const isTimeout = retryTimeout && isTransientTimeout(msg);
      const isUpstream5xx = retryTimeout && isTransientUpstreamError(msg);
      if (!is429 && !isTimeout && !isUpstream5xx) throw err;
      lastErr = err;
      if (is429) hlRequestGate.noteRateLimit();
      if (i === attempts - 1) break;
      const base = baseDelayMs * 2 ** i;
      const delay = Math.max(1, Math.round(base * (0.85 + Math.random() * 0.3)));
      logger.warn(
        {
          label,
          traffic,
          weight,
          attempt: i + 1,
          delayMs: delay,
          is429,
          isTimeout,
          isUpstream5xx,
          err: sanitizeUpstreamError(err),
        },
        'withRetry429: HL call failed transiently, backing off',
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr ?? new Error('withRetry429: attempts exhausted');
}
