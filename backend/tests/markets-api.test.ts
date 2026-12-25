import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { marketsRoutes } from '../src/api/markets.js';

describe('markets API', () => {
  it('returns an explicit correction suggestion for SANK', async () => {
    const app = Fastify();
    await app.register(marketsRoutes);
    const response = await app.inject({ method: 'GET', url: '/api/markets/SANK' });
    await app.close();
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      error: 'MarketNotFound',
      suggestions: [{ canonicalSymbol: 'SNDK', reason: 'likely_typo' }],
    });
  });
});
