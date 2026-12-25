import { env } from './env.js';

type Sleeper = (delayMs: number) => Promise<void>;

export type HlTrafficClass = 'interactive' | 'background';

export interface HlRequestAdmission<T = unknown> {
  traffic?: HlTrafficClass;
  /** Hyperliquid REST request weight. Used to pace background work. */
  weight?: number;
  /**
   * Optional post-response actual HL weight (e.g. `20 + Math.floor(rows.length / 20)`
   * for `userFills*`). On background traffic, reconciles the reserved background
   * clock against actual weight (refunding unused budget or charging extra rows).
   */
  actualWeight?: (result: T) => number;
}

/** Hyperliquid charges 20 base weight + 1 per 20 returned rows on userFills*. */
export function hlUserFillsWeight(rows: unknown): number {
  if (!Array.isArray(rows)) return 20;
  return 20 + Math.floor(rows.length / 20);
}

const defaultSleep: Sleeper = (delayMs) =>
  new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });

/**
 * One process-wide admission gate for Hyperliquid requests.
 *
 * It bounds concurrent calls, spaces request starts, and applies a shared
 * cooldown after any 429. Without a shared gate, independent workers all retry
 * together and turn one upstream rate-limit into a sustained retry storm.
 */
export class HlRequestGate {
  private active = 0;
  private readonly interactiveWaiters: Array<() => void> = [];
  private readonly backgroundWaiters: Array<() => void> = [];
  private nextStartAt = 0;
  private nextBackgroundStartAt = 0;
  private backgroundChain: Promise<void> = Promise.resolve();
  private wakeBackgroundSleep: (() => void) | null = null;
  private cooldownUntil = 0;

  constructor(
    private readonly maxConcurrent: number,
    private readonly minIntervalMs: number,
    private readonly cooldownMs: number,
    private readonly sleep: Sleeper = defaultSleep,
    private readonly now: () => number = Date.now,
    private readonly backgroundWeightPerMinute = 240,
  ) {}

  async run<T>(request: () => Promise<T>, admission: HlRequestAdmission<T> = {}): Promise<T> {
    const traffic = admission.traffic ?? 'interactive';
    const reservedWeight = Math.max(1, admission.weight ?? 1);
    // A historical background query can reserve tens of seconds of public API
    // budget. Pace it before acquiring a concurrency slot so Telegram and live
    // execution reads never sit behind sleeping batch work.
    if (traffic === 'background') await this.waitForBackgroundBudget(reservedWeight);
    await this.acquire(traffic);
    try {
      await this.waitForStartSlot();
      const result = await request();
      if (traffic === 'background' && admission.actualWeight) {
        const computed = admission.actualWeight(result);
        if (Number.isFinite(computed)) {
          this.adjustBackgroundBudget(reservedWeight, Math.max(1, Math.ceil(computed)));
        }
      }
      return result;
    } finally {
      this.release();
    }
  }

  noteRateLimit(): void {
    this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + this.cooldownMs);
  }

  private async acquire(traffic: HlTrafficClass): Promise<void> {
    const ownQueue = traffic === 'interactive' ? this.interactiveWaiters : this.backgroundWaiters;
    const canStartImmediately =
      this.active < this.maxConcurrent &&
      this.interactiveWaiters.length === 0 &&
      (traffic === 'interactive' || this.backgroundWaiters.length === 0);
    if (canStartImmediately) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => {
      ownQueue.push(resolve);
      this.drainWaiters();
    });
  }

  private release(): void {
    this.active--;
    this.drainWaiters();
  }

  private drainWaiters(): void {
    while (this.active < this.maxConcurrent) {
      const next = this.interactiveWaiters.shift() ?? this.backgroundWaiters.shift();
      if (!next) return;
      this.active++;
      next();
    }
  }

  private async waitForStartSlot(): Promise<void> {
    const now = this.now();
    const startAt = Math.max(now, this.nextStartAt, this.cooldownUntil);
    this.nextStartAt = startAt + this.minIntervalMs;
    if (startAt > now) await this.sleep(startAt - now);
  }

  private sleepInterruptible(delayMs: number): Promise<void> {
    if (this.sleep === defaultSleep) {
      return new Promise<void>((resolve) => {
        const done = () => {
          if (this.wakeBackgroundSleep === cancel) this.wakeBackgroundSleep = null;
          resolve();
        };
        const timer = setTimeout(done, delayMs);
        const cancel = () => {
          clearTimeout(timer);
          done();
        };
        this.wakeBackgroundSleep = cancel;
      });
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (this.wakeBackgroundSleep === done) this.wakeBackgroundSleep = null;
        resolve();
      };
      this.wakeBackgroundSleep = done;
      this.sleep(delayMs).then(done, (err) => {
        if (settled) return;
        settled = true;
        if (this.wakeBackgroundSleep === done) this.wakeBackgroundSleep = null;
        reject(err);
      });
    });
  }

  private async waitForBackgroundBudget(weight: number): Promise<void> {
    const myTurn = this.backgroundChain;
    let releaseTurn!: () => void;
    this.backgroundChain = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    await myTurn;
    try {
      while (true) {
        const now = this.now();
        const readyAt = Math.max(this.nextBackgroundStartAt, this.cooldownUntil);
        if (readyAt <= now) {
          const intervalMs = Math.ceil((weight * 60_000) / this.backgroundWeightPerMinute);
          this.nextBackgroundStartAt = now + intervalMs;
          return;
        }
        await this.sleepInterruptible(readyAt - now);
      }
    } finally {
      releaseTurn();
    }
  }

  private adjustBackgroundBudget(reservedWeight: number, actualWeight: number): void {
    const deltaWeight = actualWeight - reservedWeight;
    if (deltaWeight === 0) return;
    const deltaMs = Math.round((deltaWeight * 60_000) / this.backgroundWeightPerMinute);
    const now = this.now();
    if (deltaMs > 0) {
      this.nextBackgroundStartAt = Math.max(now, this.nextBackgroundStartAt) + deltaMs;
    } else {
      this.nextBackgroundStartAt = Math.max(now, this.nextBackgroundStartAt + deltaMs);
      this.wakeBackgroundSleep?.();
    }
  }
}

export const hlRequestGate = new HlRequestGate(
  env.HL_MAX_CONCURRENT_REQUESTS,
  env.HL_MIN_REQUEST_INTERVAL_MS,
  env.HL_429_COOLDOWN_MS,
  undefined,
  undefined,
  env.HL_BACKGROUND_WEIGHT_PER_MINUTE,
);
