import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ redisGet: vi.fn() }));
vi.mock('../src/lib/redis.js', () => ({ redis: { get: mocks.redisGet } }));

import { requireAuth } from '../src/auth/middleware.js';

function harness() {
  const sent: Array<{ status: number; body: unknown }> = [];
  const reply = {
    code(status: number) {
      return {
        send(body: unknown) {
          sent.push({ status, body });
        },
      };
    },
  };
  const req = {
    user: { sub: `0x${'1'.repeat(40)}`, chainId: 42161, jti: 'session-1' },
    jwtVerify: vi.fn().mockResolvedValue(undefined),
    log: { warn: vi.fn(), error: vi.fn() },
  };
  return { req, reply, sent };
}

describe('authenticated session revocation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects a server-revoked session', async () => {
    mocks.redisGet.mockResolvedValue('1');
    const { req, reply, sent } = harness();
    await requireAuth(req as never, reply as never);
    expect(sent).toEqual([{ status: 401, body: { error: 'Unauthorized', code: 'TOKEN_REVOKED' } }]);
  });

  it('accepts a valid non-revoked session', async () => {
    mocks.redisGet.mockResolvedValue(null);
    const { req, reply, sent } = harness();
    await requireAuth(req as never, reply as never);
    expect(sent).toEqual([]);
  });

  it('fails open on a transient revocation-store outage and records the error', async () => {
    mocks.redisGet.mockRejectedValue(new Error('redis unavailable'));
    const { req, reply, sent } = harness();
    await requireAuth(req as never, reply as never);
    expect(sent).toEqual([]);
    expect(req.log.error).toHaveBeenCalled();
  });
});
