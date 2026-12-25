import { describe, expect, it, vi } from 'vitest';
import {
  isTransientReadError,
  isTransientUpstreamError,
  sanitizeUpstreamError,
  withRetry429,
} from '../src/lib/retry.js';

describe('retry — Hyperliquid 502/503/504 handling & HTML sanitization', () => {
  it('recognizes nginx 500/502/503/504 and transient socket errors', () => {
    expect(isTransientUpstreamError('500 Internal Server Error - null')).toBe(true);
    expect(
      isTransientUpstreamError('502 Bad Gateway - <html><title>502 Bad Gateway</title></html>'),
    ).toBe(true);
    expect(isTransientUpstreamError('503 Service Unavailable')).toBe(true);
    expect(isTransientUpstreamError('504 Gateway Timeout')).toBe(true);
    expect(isTransientUpstreamError('fetch failed: ECONNRESET')).toBe(true);
    expect(isTransientUpstreamError('Insufficient margin')).toBe(false);
  });

  it('recognizes 429, 500, and read timeouts as transient read errors', () => {
    expect(isTransientReadError('429 Too Many Requests - null')).toBe(true);
    expect(isTransientReadError('500 Internal Server Error - null')).toBe(true);
    expect(isTransientReadError('TimeoutError: The operation was aborted due to timeout')).toBe(
      true,
    );
    expect(isTransientReadError('User or API Wallet does not exist')).toBe(false);
  });

  it('strips raw nginx HTML error pages cleanly', () => {
    const raw = new Error(
      '502 Bad Gateway - <html>\n<head><title>502 Bad Gateway</title></head>\n<body>\n<center><h1>502 Bad Gateway</h1></center>\n<hr><center>nginx/1.30.6</center>\n</body>\n</html>',
    );
    const cleaned = sanitizeUpstreamError(raw);
    expect(cleaned).not.toContain('<html>');
    expect(cleaned).not.toContain('<h1>');
    expect(cleaned).toContain('502 Bad Gateway');
  });

  it('retries 502 Bad Gateway on idempotent read paths (retryTimeout: true)', async () => {
    let calls = 0;
    const result = await withRetry429(
      async () => {
        calls++;
        if (calls < 3) {
          throw new Error('502 Bad Gateway - <html><title>502 Bad Gateway</title></html>');
        }
        return 'ok';
      },
      { attempts: 4, baseDelayMs: 5, retryTimeout: true, label: 'test-502-read' },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('retries 500 Internal Server Error on idempotent read paths but NOT on write paths', async () => {
    let readCalls = 0;
    const readRes = await withRetry429(
      async () => {
        readCalls++;
        if (readCalls < 2) throw new Error('500 Internal Server Error - null');
        return 'recovered';
      },
      { attempts: 3, baseDelayMs: 5, retryTimeout: true, label: 'test-500-read' },
    );
    expect(readRes).toBe('recovered');
    expect(readCalls).toBe(2);

    const writeFn = vi.fn().mockRejectedValue(new Error('500 Internal Server Error - null'));
    await expect(withRetry429(writeFn, { attempts: 3, baseDelayMs: 5 })).rejects.toThrow(
      '500 Internal Server Error - null',
    );
    expect(writeFn).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry 502 on write paths (retryTimeout: false default)', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('502 Bad Gateway'));
    await expect(withRetry429(fn, { attempts: 3, baseDelayMs: 5 })).rejects.toThrow(
      '502 Bad Gateway',
    );
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
