import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearHlReadCache, withHlReadCache } from '../src/lib/hl-read-cache.js';

describe('withHlReadCache', () => {
  beforeEach(() => clearHlReadCache());

  it('coalesces concurrent identical reads', async () => {
    const read = vi.fn(async () => ({ equity: 42 }));
    const [a, b, c] = await Promise.all([
      withHlReadCache('account:a:perp', 1000, read),
      withHlReadCache('account:a:perp', 1000, read),
      withHlReadCache('account:a:perp', 1000, read),
    ]);

    expect(read).toHaveBeenCalledOnce();
    expect(a).toEqual({ equity: 42 });
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('does not cache rejected reads', async () => {
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('429'))
      .mockResolvedValueOnce('recovered');

    await expect(withHlReadCache('account:a:stock', 1000, read)).rejects.toThrow('429');
    await expect(withHlReadCache('account:a:stock', 1000, read)).resolves.toBe('recovered');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('isolates inflight deduplication by traffic class so interactive never blocks behind background', async () => {
    let releaseBg!: (v: string) => void;
    const bgRead = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseBg = resolve;
        }),
    );
    const interactiveRead = vi.fn(async () => 'interactive-fast');

    const bgPromise = withHlReadCache('account:z:perp', 5_000, bgRead, 'background');
    const interactiveResult = await withHlReadCache(
      'account:z:perp',
      5_000,
      interactiveRead,
      'interactive',
    );

    expect(interactiveResult).toBe('interactive-fast');
    expect(interactiveRead).toHaveBeenCalledOnce();
    expect(bgRead).toHaveBeenCalledOnce();

    // Subsequent background call gets the cached value populated by interactive without waiting
    const cachedResult = await withHlReadCache(
      'account:z:perp',
      5_000,
      vi.fn(async () => 'should-not-run'),
      'background',
    );
    expect(cachedResult).toBe('interactive-fast');

    releaseBg('bg-slow');
    await expect(bgPromise).resolves.toBe('bg-slow');
  });
});
