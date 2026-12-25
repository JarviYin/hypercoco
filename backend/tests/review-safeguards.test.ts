import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  redis: { mget: vi.fn(), set: vi.fn() },
  address: '0x1111111111111111111111111111111111111111',
  broadcast: vi.fn(),
  agent: vi.fn(),
}));
vi.mock('../src/lib/redis.js', () => ({ redis: mocks.redis }));
vi.mock('../src/lib/logger.js', () => ({ logger: { warn: vi.fn() } }));
vi.mock('../src/live-agent/readiness.js', () => ({ getLiveReadiness: vi.fn() }));
vi.mock('../src/hyperliquid/info.js', () => ({ maxBuilderFeeForHyperCoco: vi.fn() }));
vi.mock('../src/auth/middleware.js', () => ({
  requireAuth: async (req: { user: unknown }) => {
    req.user = { sub: mocks.address };
  },
}));
vi.mock('../src/onboarding/index.js', () => ({
  broadcastUserSignedAction: mocks.broadcast,
  ensureAgentWallet: mocks.agent,
}));

import { onboardingRoutes } from '../src/api/onboarding.js';
import {
  DEFAULT_FOLLOW_V21_CONFIG,
  persistRiskConfig,
  readExecutionConfigs,
  validatedRiskConfig,
} from '../src/follows/follow-config.js';
import { feePolicy } from '../src/hyperliquid/fees.js';
import { env, envSchema } from '../src/lib/env.js';

describe('fresh-install safety', () => {
  const key = () => randomBytes(32).toString('hex');
  const base = {
    DATABASE_URL: env.DATABASE_URL,
    REDIS_URL: env.REDIS_URL,
    JWT_SECRET: key(),
    AGENT_KEY_ENC_SECRET: key(),
  };
  it('requires two private secrets and an explicit production origin', () => {
    expect(envSchema.safeParse(base).success).toBe(true);
    for (const patch of [
      { JWT_SECRET: '' },
      { AGENT_KEY_ENC_SECRET: undefined },
      { JWT_SECRET: `replace-with-${'x'.repeat(40)}` },
      { JWT_SECRET: base.AGENT_KEY_ENC_SECRET },
      { NODE_ENV: 'production' },
    ]) {
      expect(envSchema.safeParse({ ...base, ...patch }).success).toBe(false);
    }
  });
  it('blocks both preparation and broadcast in demo mode', async () => {
    const app = Fastify();
    await app.register(onboardingRoutes);
    for (const route of [
      'agent-wallet',
      'builder-fee',
      'agent-wallet/confirm',
      'builder-fee/confirm',
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/onboarding/${route}`,
        headers: { 'x-hypercoco-account': mocks.address },
        payload: {},
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('WALLET_ACTIONS_DISABLED');
    }
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(mocks.agent).not.toHaveBeenCalled();
    await app.close();
  });
  it('rounds a custom discount once, to the exchange wire unit', () => {
    const prev = { ...env };
    try {
      env.HYPERCOCO_BUILDER_ADDRESS = mocks.address;
      env.HYPERCOCO_BUILDER_FEE_BPS = 7;
      env.INVITEE_FEE_DISCOUNT = 0.235;
      expect(feePolicy(mocks.address)?.chargedTenths).toBe(54);
      expect(feePolicy(null)?.chargedTenths).toBe(70);
    } finally {
      Object.assign(env, prev);
    }
  });
});

describe('revision-bound copy risk settings', () => {
  const follow = { id: 'fixed', authorizationRevision: 2 };
  const config = {
    ...DEFAULT_FOLLOW_V21_CONFIG,
    sizingMode: 'fixed_notional' as const,
    fixedOrderUsd: 30,
  };
  beforeEach(() => vi.resetAllMocks());
  it('refuses malformed, incomplete, stale or unavailable data without a proportional fallback', async () => {
    for (const value of [
      null,
      '{',
      JSON.stringify({ ...follow, config: {} }),
      JSON.stringify({ ...follow, authorizationRevision: 1, config }),
      JSON.stringify({ ...follow, config: { ...config, fixedOrderUsd: null } }),
    ]) {
      mocks.redis.mget.mockResolvedValueOnce([value]);
      expect((await readExecutionConfigs([follow])).size).toBe(0);
    }
    mocks.redis.mget.mockRejectedValueOnce(new Error('store unavailable'));
    expect((await readExecutionConfigs([follow])).size).toBe(0);
    expect(validatedRiskConfig({ sizingMode: 'fixed_notional' })).toBeNull();
  });
  it('isolates a corrupt neighbour and explicitly fails a lost config write', async () => {
    mocks.redis.mget.mockResolvedValueOnce(['{', JSON.stringify({ ...follow, config })]);
    const configs = await readExecutionConfigs([{ ...follow, id: 'bad' }, follow]);
    expect(configs.size).toBe(1);
    expect(configs.get(follow.id)).toEqual(config);
    mocks.redis.set.mockRejectedValueOnce(new Error('write failed'));
    await expect(persistRiskConfig(follow, config)).rejects.toThrow('write failed');
  });
});
