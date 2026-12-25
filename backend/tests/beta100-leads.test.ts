import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ADDR = '0x1111111111111111111111111111111111111111';
const LEAD_ADDR = '0x321f7193eadbacb67eff00f76b975a487e5b1c84';

const mocks = vi.hoisted(() => ({
  kv: new Map<string, string>(),
  getPositions: vi.fn(),
  getAccountSummary: vi.fn(),
  getOpenOrders: vi.fn(),
  getFillsByTime: vi.fn(),
  getRecentFills: vi.fn(),
}));

vi.mock('../src/auth/middleware.js', () => ({
  requireAuth: vi.fn(async (req: { user?: unknown }) => {
    req.user = { sub: USER_ADDR, chainId: 42161 };
  }),
}));
vi.mock('../src/auth/admin.js', () => ({ requireAdmin: vi.fn() }));
vi.mock('../src/lib/redis.js', () => ({
  redis: {
    get: vi.fn(async (k: string) => mocks.kv.get(k) ?? null),
    mget: vi.fn(async () => []),
    set: vi.fn(async (k: string, v: string) => {
      mocks.kv.set(k, v);
      return 'OK';
    }),
    sadd: vi.fn(async () => 1),
    srem: vi.fn(async () => 1),
    smembers: vi.fn(async () => []),
  },
}));
vi.mock('../src/hyperliquid/account.js', () => ({
  getPositions: mocks.getPositions,
  getAccountSummary: mocks.getAccountSummary,
  getOpenOrders: mocks.getOpenOrders,
  getFillsByTime: mocks.getFillsByTime,
  getRecentFills: mocks.getRecentFills,
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: {
    smartMoney: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
    },
    traderSpecialty: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  },
}));

import { leadsRoutes } from '../src/api/leads.js';
import { kolBadge } from '../src/leads/kol-registry.js';
import { clearTraderPositionsCache, deriveOpenedAtByCoin } from '../src/leads/trader-positions.js';

describe('HyperCoco Beta 1.0.0 trader notes, X links & rich positions', () => {
  beforeEach(() => {
    mocks.kv.clear();
    clearTraderPositionsCache();
  });

  it('exposes verified xHandle and twitterUrl on KOL badges', () => {
    const james = kolBadge('0x5078c2fbea2b2ad61bc840bc023e35fce56bedb6');
    expect(james).toMatchObject({
      xHandle: 'JamesWynnReal',
      twitterUrl: 'https://x.com/JamesWynnReal',
    });
    const machi = kolBadge('0x020ca66c30bec2c4fe3861a94e4db4a498a35872');
    expect(machi).toMatchObject({
      xHandle: 'machibigbrother',
      twitterUrl: 'https://x.com/machibigbrother',
    });
  });

  it('derives openedAt from the current open wave and stops at prior close fills', () => {
    const now = Date.UTC(2026, 11, 9, 10, 0, 0);
    const waveStart = now - 5 * 3_600_000;
    const scaleIn = now - 2 * 3_600_000;
    const priorClose = now - 10 * 3_600_000;
    const priorOpen = now - 20 * 3_600_000;

    const map = deriveOpenedAtByCoin(
      [{ coin: 'xyz:NVDA', side: 'long' }],
      [
        {
          coin: 'xyz:NVDA',
          side: 'buy',
          px: '130',
          size: '5',
          closedPnl: '0',
          direction: 'Open Long',
          feeToken: 'USDC',
          fee: '0.1',
          time: scaleIn,
          hash: '0x2',
          oid: 2,
          tid: 2,
        },
        {
          coin: 'xyz:NVDA',
          side: 'buy',
          px: '126',
          size: '10',
          closedPnl: '0',
          direction: 'Open Long',
          feeToken: 'USDC',
          fee: '0.2',
          time: waveStart,
          hash: '0x1',
          oid: 1,
          tid: 1,
        },
        {
          coin: 'xyz:NVDA',
          side: 'sell',
          px: '124',
          size: '8',
          closedPnl: '20',
          direction: 'Close Long',
          feeToken: 'USDC',
          fee: '0.1',
          time: priorClose,
          hash: '0x0b',
          oid: 10,
          tid: 10,
        },
        {
          coin: 'xyz:NVDA',
          side: 'buy',
          px: '120',
          size: '8',
          closedPnl: '0',
          direction: 'Open Long',
          feeToken: 'USDC',
          fee: '0.1',
          time: priorOpen,
          hash: '0x0a',
          oid: 9,
          tid: 9,
        },
      ],
      now,
    );

    const nvda = map.get('xyz:NVDA');
    expect(nvda?.openedAt).toBe(new Date(waveStart).toISOString());
    expect(nvda?.holdDurationMs).toBe(5 * 3_600_000);
    expect(nvda?.recentEntryFills).toHaveLength(2);
  });

  it('supports trader notes CRUD and GET /api/leads/:address/positions', async () => {
    const now = Date.now();
    mocks.getPositions.mockResolvedValue([
      {
        coin: 'xyz:NVDA',
        side: 'long',
        size: '10',
        entryPx: '125',
        positionValue: '1320',
        unrealizedPnl: '70',
        returnOnEquity: '0.25',
        liquidationPx: '102.5',
        marginUsed: '264',
        maxLeverage: 10,
        leverage: { type: 'cross', value: 5 },
        funding: { allTime: '1.2', sinceOpen: '0.4' },
      },
    ]);
    mocks.getAccountSummary.mockResolvedValue({ totalEquity: '50000' });
    mocks.getOpenOrders.mockResolvedValue([
      {
        coin: 'xyz:NVDA',
        side: 'sell',
        oid: 777,
        limitPx: '140',
        origSize: '5',
        remainingSize: '5',
        reduceOnly: true,
        orderType: 'Take Profit Limit',
        triggerPx: '139.5',
        isTrigger: true,
        timestamp: now - 60_000,
      },
    ]);
    mocks.getRecentFills.mockResolvedValue([
      {
        coin: 'xyz:NVDA',
        side: 'buy',
        px: '125',
        size: '10',
        closedPnl: '0',
        direction: 'Open Long',
        feeToken: 'USDC',
        fee: '0.2',
        time: now - 7_200_000,
        hash: '0xabc',
        oid: 55,
        tid: 55,
      },
    ]);

    const app = Fastify();
    await app.register(leadsRoutes);

    const putRes = await app.inject({
      method: 'PUT',
      url: `/api/leads/notes/${LEAD_ADDR}`,
      payload: { alias: '美股低回撤神单', note: '擅长做空高估科技股' },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().notes[LEAD_ADDR]).toMatchObject({
      alias: '美股低回撤神单',
      note: '擅长做空高估科技股',
    });

    const getNotesRes = await app.inject({ method: 'GET', url: '/api/leads/notes' });
    expect(getNotesRes.statusCode).toBe(200);
    expect(getNotesRes.json().notes[LEAD_ADDR].alias).toBe('美股低回撤神单');

    const posRes = await app.inject({
      method: 'GET',
      url: `/api/leads/${LEAD_ADDR}/positions`,
    });
    expect(posRes.statusCode).toBe(200);
    const posJson = posRes.json();
    expect(posJson.equityUsd).toBe(50000);
    expect(posJson.positions[0]).toMatchObject({
      coin: 'xyz:NVDA',
      side: 'long',
      entryPx: 125,
      markPx: 132,
      liquidationPx: 102.5,
      marginMode: 'cross',
      leverage: 5,
      unrealizedPnlUsd: 70,
    });
    expect(posJson.positions[0].openedAt).toBeTruthy();
    expect(posJson.openOrders[0]).toMatchObject({
      oid: 777,
      coin: 'xyz:NVDA',
      reduceOnly: true,
      isTrigger: true,
    });

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/leads/notes/${LEAD_ADDR}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().notes[LEAD_ADDR]).toBeUndefined();
  });
});
