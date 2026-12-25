import { afterEach, describe, expect, it, vi } from 'vitest';
import { startScheduler, stopScheduler } from '../src/workers/scheduler.js';

describe('worker scheduler phase offsets', () => {
  afterEach(() => {
    stopScheduler();
    vi.useRealTimers();
  });

  it('stagger-starts jobs and preserves their recurring phase offset', async () => {
    vi.useFakeTimers();
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});

    startScheduler([
      { name: 'first', intervalMs: 60_000, run: first },
      { name: 'second', intervalMs: 60_000, run: second },
    ]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(second).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(58_000);
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('honors explicit initialDelayMs overrides for heavy backfill jobs', async () => {
    vi.useFakeTimers();
    const fast = vi.fn(async () => {});
    const delayed = vi.fn(async () => {});

    startScheduler([
      { name: 'fast', intervalMs: 60_000, initialDelayMs: 15_000, run: fast },
      { name: 'delayed', intervalMs: 60_000, initialDelayMs: 75_000, run: delayed },
    ]);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(fast).toHaveBeenCalledTimes(1);
    expect(delayed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(59_000);
    expect(delayed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(delayed).toHaveBeenCalledTimes(1);
  });
});
