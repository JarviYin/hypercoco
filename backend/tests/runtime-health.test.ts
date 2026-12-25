import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearRuntimeHealth,
  getRuntimeHealth,
  recordRuntimeHealth,
} from '../src/lib/runtime-health.js';

describe('runtime health registry', () => {
  beforeEach(() => clearRuntimeHealth());

  it('records a degraded component and its reason', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234);
    recordRuntimeHealth('copy-engine', 'degraded', '2/2 leads failed');
    expect(getRuntimeHealth('copy-engine')).toEqual({
      name: 'copy-engine',
      status: 'degraded',
      updatedAt: 1234,
      message: '2/2 leads failed',
    });
    vi.restoreAllMocks();
  });

  it('allows a healthy tick to clear the degraded state', () => {
    recordRuntimeHealth('copy-engine', 'degraded', '429');
    recordRuntimeHealth('copy-engine', 'healthy');
    expect(getRuntimeHealth('copy-engine')?.status).toBe('healthy');
    expect(getRuntimeHealth('copy-engine')?.message).toBeUndefined();
  });
});
