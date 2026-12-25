import { describe, expect, it, vi } from 'vitest';
import { HlRequestGate, hlUserFillsWeight } from '../src/lib/hl-request-gate.js';

describe('HlRequestGate', () => {
  it('bounds concurrent Hyperliquid requests', async () => {
    const gate = new HlRequestGate(1, 0, 1000);
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const second = vi.fn(async () => 'second');

    const firstPromise = gate.run(async () => {
      await firstGate;
      return 'first';
    });
    const secondPromise = gate.run(second);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(second).not.toHaveBeenCalled();

    releaseFirst?.();
    await expect(firstPromise).resolves.toBe('first');
    await expect(secondPromise).resolves.toBe('second');
  });

  it('spaces starts and applies a shared cooldown after 429', async () => {
    let now = 1000;
    const delays: number[] = [];
    const gate = new HlRequestGate(
      2,
      100,
      500,
      async (delayMs) => {
        delays.push(delayMs);
        now += delayMs;
      },
      () => now,
    );

    await gate.run(async () => 'first');
    await gate.run(async () => 'second');
    gate.noteRateLimit();
    await gate.run(async () => 'after-429');

    expect(delays).toEqual([100, 500]);
  });

  it('does not occupy a concurrency slot while background work is being paced', async () => {
    let now = 0;
    let releaseSleep: (() => void) | undefined;
    let markSleepStarted: (() => void) | undefined;
    const sleepStarted = new Promise<void>((resolve) => {
      markSleepStarted = resolve;
    });
    const gate = new HlRequestGate(
      1,
      0,
      1000,
      async (delayMs) => {
        markSleepStarted?.();
        await new Promise<void>((sleepResolve) => {
          releaseSleep = () => {
            now += delayMs;
            sleepResolve();
          };
        });
      },
      () => now,
      60,
    );
    await gate.run(async () => 'seed', { traffic: 'background', weight: 1 });
    const backgroundRequest = vi.fn(async () => 'background');
    const background = gate.run(backgroundRequest, { traffic: 'background', weight: 1 });

    await sleepStarted;
    await expect(gate.run(async () => 'interactive')).resolves.toBe('interactive');
    expect(backgroundRequest).not.toHaveBeenCalled();

    releaseSleep?.();
    await expect(background).resolves.toBe('background');
  });

  it('serves queued interactive work before queued background work', async () => {
    const gate = new HlRequestGate(1, 0, 1000, async () => {}, Date.now, 1_000_000);
    const order: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = gate.run(async () => {
      await firstBlocked;
      order.push('first');
    });
    const background = gate.run(
      async () => {
        order.push('background');
      },
      { traffic: 'background' },
    );
    const interactive = gate.run(async () => {
      order.push('interactive');
    });

    releaseFirst?.();
    await Promise.all([first, background, interactive]);
    expect(order).toEqual(['first', 'interactive', 'background']);
  });

  it('computes Hyperliquid userFills actual weight as 20 + floor(rows / 20)', () => {
    expect(hlUserFillsWeight([])).toBe(20);
    expect(hlUserFillsWeight(new Array(19))).toBe(20);
    expect(hlUserFillsWeight(new Array(20))).toBe(21);
    expect(hlUserFillsWeight(new Array(2000))).toBe(120);
  });

  it('refunds unused background weight after sparse responses and charges extra rows on dense responses', async () => {
    let now = 0;
    const delays: number[] = [];
    // 240 weight/min => 250ms per weight unit (20w = 5000ms, 120w = 30000ms)
    const gate = new HlRequestGate(
      2,
      0,
      5000,
      async (delayMs) => {
        delays.push(delayMs);
        now += delayMs;
      },
      () => now,
      240,
    );

    // 1. Pre-reserve 120w, return 10 rows (actual 20w) => refunds 100w => next call waits 5000ms, NOT 30000ms
    await gate.run(async () => new Array(10), {
      traffic: 'background',
      weight: 120,
      actualWeight: hlUserFillsWeight,
    });
    await gate.run(async () => 'after-refund', { traffic: 'background', weight: 2 });
    expect(delays[0]).toBe(5_000);

    // 2. Pre-reserve 20w, return 2000 rows (actual 120w) => charges +100w => next call waits 30000ms
    delays.length = 0;
    now += 10_000;
    await gate.run(async () => new Array(2000), {
      traffic: 'background',
      weight: 20,
      actualWeight: hlUserFillsWeight,
    });
    await gate.run(async () => 'after-topup', { traffic: 'background', weight: 2 });
    expect(delays[0]).toBe(30_000);
  });

  it('guards non-array results in hlUserFillsWeight without throwing', () => {
    expect(hlUserFillsWeight(null)).toBe(20);
    expect(hlUserFillsWeight(undefined)).toBe(20);
    expect(hlUserFillsWeight({})).toBe(20);
  });

  it('wakes a sleeping background waiter early when an in-flight call refunds reserved weight', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      // 240 weight/min => 250ms per weight unit (120w = 30000ms, 20w = 5000ms)
      const gate = new HlRequestGate(2, 0, 5000, undefined, () => Date.now(), 240);
      let finishFirst!: (rows: unknown[]) => void;
      const starts: Array<{ label: string; at: number }> = [];

      const first = gate.run(
        () => {
          starts.push({ label: 'first', at: Date.now() });
          return new Promise<unknown[]>((resolve) => {
            finishFirst = resolve;
          });
        },
        { traffic: 'background', weight: 120, actualWeight: hlUserFillsWeight },
      );

      // Advance 100ms so first has reserved 30s and second starts sleeping for 29.9s
      await vi.advanceTimersByTimeAsync(100);
      const second = gate.run(
        async () => {
          starts.push({ label: 'second', at: Date.now() });
          return 'ok';
        },
        { traffic: 'background', weight: 2 },
      );

      // At t=300ms, first completes with 0 rows (actual 20w => refunds 25s -> ready at t=5000ms)
      await vi.advanceTimersByTimeAsync(200);
      finishFirst([]);
      await first;

      // Second MUST wake and run at t=5000ms, NOT wait until t=30000ms!
      await vi.advanceTimersByTimeAsync(4_700);
      await second;
      expect(starts).toEqual([
        { label: 'first', at: 0 },
        { label: 'second', at: 5_000 },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('enforces concurrent 3-caller top-up pacing without deadlocking when a waiter throws', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      // 240 w/min => 20w = 5000ms, 120w = 30000ms, 4w = 1000ms
      const gate = new HlRequestGate(3, 0, 5000, undefined, () => Date.now(), 240);
      let finishFirst!: (rows: unknown[]) => void;
      const starts: Array<{ label: string; at: number }> = [];

      const first = gate.run(
        () => {
          starts.push({ label: 'first', at: Date.now() });
          return new Promise<unknown[]>((resolve) => {
            finishFirst = resolve;
          });
        },
        { traffic: 'background', weight: 20, actualWeight: hlUserFillsWeight },
      );

      await vi.advanceTimersByTimeAsync(100);
      const second = gate
        .run(
          async () => {
            starts.push({ label: 'second', at: Date.now() });
            throw new Error('boom');
          },
          { traffic: 'background', weight: 4 },
        )
        .catch(() => 'caught');

      const third = gate.run(
        async () => {
          starts.push({ label: 'third', at: Date.now() });
          return 'ok';
        },
        { traffic: 'background', weight: 4 },
      );

      // At t=500ms, first finishes with 2000 rows (actual 120w => +25000ms top-up -> t=30000ms)
      await vi.advanceTimersByTimeAsync(400);
      finishFirst(new Array(2000));
      await first;

      // Advance past t=5000ms (initial window) -> second MUST NOT have started yet!
      await vi.advanceTimersByTimeAsync(10_000);
      expect(starts).toEqual([{ label: 'first', at: 0 }]);

      // Advance to t=30000ms -> second runs and throws, then third runs at t=31000ms
      await vi.advanceTimersByTimeAsync(21_000);
      await expect(second).resolves.toBe('caught');
      await expect(third).resolves.toBe('ok');
      expect(starts).toEqual([
        { label: 'first', at: 0 },
        { label: 'second', at: 30_000 },
        { label: 'third', at: 31_000 },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
