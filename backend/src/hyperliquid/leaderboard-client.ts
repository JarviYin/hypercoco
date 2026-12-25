import { env } from '../lib/env.js';

const DEFAULT_BASE_URL = 'https://ht-api.coinmarketman.com';

export class ApiKeyMissingError extends Error {
  constructor() {
    super(
      'HYPERTRACKER_API_KEY is not configured. Get one at https://app.coinmarketman.com/hypertracker/api-dashboard',
    );
    this.name = 'ApiKeyMissingError';
  }
}

export class HyperTrackerHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
    message?: string,
  ) {
    super(message ?? `HyperTracker HTTP ${status}: ${body.slice(0, 200)}`);
    this.name = 'HyperTrackerHttpError';
  }
}

export interface PerpLeaderboardEntry {
  address: string;
  age: string; // ISO 8601
  perpEquity: number;
  openValue: number;
  openValueLong: number;
  exposureRatio: number | null;
  bias: number | null;
  pnlDay: number;
  pnlWeek: number;
  pnlMonth: number;
  pnlAllTime: number;
  volumeDay: number;
  volumeWeek: number;
  volumeMonth: number;
  volumeAllTime: number;
  pnlPercentDay: number;
  pnlPercentWeek: number;
  pnlPercentMonth: number;
  pnlPercentAllTime: number;
  rank: number;
}

export interface PerpLeaderboardResponse {
  totalCount: number;
  data: PerpLeaderboardEntry[];
}

export interface SegmentDefinition {
  id: number;
  name: string;
  category: 'size' | 'pnl';
  criteria: {
    minSize?: number;
    maxSize?: number;
    minPnl?: number;
    maxPnl?: number;
  };
  emoji: string;
}

export interface GetPerpLeaderboardOptions {
  limit?: 25 | 50 | 100;
  offset?: number;
  order?: 'asc' | 'desc';
  orderBy?: 'pnlDay' | 'pnlWeek' | 'pnlMonth' | 'pnlAllTime';
  rankBy?: 'pnlDay' | 'pnlWeek' | 'pnlMonth' | 'pnlAllTime';
}

export interface HyperTrackerClientOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

/**
 * HTTP client for HyperTracker (CoinMarketMan) API.
 * Includes timeout, exponential-backoff retry, and 429 rate-limit handling.
 */
export class HyperTrackerClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HyperTrackerClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? env.HYPERTRACKER_API_URL ?? DEFAULT_BASE_URL;
    this.apiKey = opts.apiKey ?? env.HYPERTRACKER_API_KEY ?? '';
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  async getPerpLeaderboard(opts: GetPerpLeaderboardOptions = {}): Promise<PerpLeaderboardResponse> {
    const params = new URLSearchParams();
    params.set('limit', String(opts.limit ?? 25));
    params.set('offset', String(opts.offset ?? 0));
    params.set('order', opts.order ?? 'desc');
    params.set('orderBy', opts.orderBy ?? 'pnlAllTime');
    params.set('rankBy', opts.rankBy ?? 'pnlAllTime');
    return this.request<PerpLeaderboardResponse>(`/api/external/leaderboards/perp-pnl?${params}`);
  }

  async getSegments(): Promise<SegmentDefinition[]> {
    return this.request<SegmentDefinition[]>('/api/external/segments');
  }

  private async request<T>(path: string): Promise<T> {
    if (!this.isConfigured) throw new ApiKeyMissingError();

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });

        if (res.status === 429) {
          // Rate limited: respect Retry-After if present, otherwise exponential backoff.
          const retryAfter = Number(res.headers.get('retry-after') ?? 0);
          const wait = retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 500;
          await sleep(wait);
          continue;
        }

        if (!res.ok) {
          const body = await safeText(res);
          // 5xx → retry. 4xx (non-429) → fail fast.
          if (res.status >= 500 && attempt < this.maxRetries) {
            await sleep(2 ** attempt * 500);
            continue;
          }
          throw new HyperTrackerHttpError(res.status, body);
        }

        return (await res.json()) as T;
      } catch (err) {
        lastError = err;
        // AbortError or network error → retry until budget exhausted
        if (attempt < this.maxRetries && isRetryable(err)) {
          await sleep(2 ** attempt * 500);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError ?? new Error('HyperTracker request exhausted retries');
  }
}

function isRetryable(err: unknown): boolean {
  if (err instanceof HyperTrackerHttpError) return err.status >= 500;
  if (err instanceof Error && (err.name === 'AbortError' || err.message.includes('fetch failed'))) {
    return true;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}
