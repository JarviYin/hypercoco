import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { getMarketInstrument, suggestMarketInstruments } from '../markets/catalog.js';
import { getMarketRadar } from '../markets/radar.js';

const symbolParamSchema = z.object({ symbol: z.string().min(1).max(64) });

type ThemeStatRow = {
  themeKey: string;
  scoreStatus: string;
  _count: { _all: number };
  _max: { lastSyncedAt: Date | null };
};

export async function marketsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/markets/radar', async () => {
    const radar = await getMarketRadar();
    let rows: ThemeStatRow[] = [];
    let themeStatsAvailable = true;
    try {
      const groupedRows = await prisma.traderSpecialty.groupBy({
        by: ['themeKey', 'scoreStatus'],
        where: {
          metricVersion: { not: 'legacy' },
          lastSyncedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1_000) },
          smartMoney: { isActive: true },
        },
        _count: { _all: true },
        _max: { lastSyncedAt: true },
      });
      rows = groupedRows as ThemeStatRow[];
    } catch {
      // Public market prices remain useful when the specialist data store is
      // temporarily unavailable; consumers can render a clear unavailable state.
      themeStatsAvailable = false;
    }
    const themeStats = Object.fromEntries(
      radar.themes.map((theme) => {
        const related = rows.filter((row) => row.themeKey === theme.key);
        return [
          theme.key,
          {
            qualifiedSpecialistCount: related
              .filter((row) => row.scoreStatus === 'eligible')
              .reduce((sum, row) => sum + row._count._all, 0),
            observingCount: related
              .filter((row) => row.scoreStatus !== 'eligible')
              .reduce((sum, row) => sum + row._count._all, 0),
            analyzedWalletCount: related.reduce((sum, row) => sum + row._count._all, 0),
            updatedAt:
              related
                .map((row) => row._max.lastSyncedAt)
                .filter((value): value is Date => value != null)
                .sort()
                .at(-1)
                ?.toISOString() ?? null,
          },
        ];
      }),
    );
    return { ...radar, themeStats, themeStatsAvailable };
  });

  app.get('/api/markets/:symbol', async (req, reply) => {
    const parsed = symbolParamSchema.safeParse(req.params);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const instrument = getMarketInstrument(parsed.data.symbol);
    if (!instrument) {
      return reply.code(404).send({
        error: 'MarketNotFound',
        query: parsed.data.symbol,
        suggestions: suggestMarketInstruments(parsed.data.symbol),
        message: '未找到该市场。请从建议中确认标的后再继续。',
      });
    }
    const radar = await getMarketRadar();
    const live = radar.instruments.find(
      (item) => item.canonicalSymbol === instrument.canonicalSymbol,
    );
    if (!live) return reply.code(404).send({ error: 'MarketNotFound' });
    return {
      catalogVersion: radar.catalogVersion,
      generatedAt: radar.generatedAt,
      sources: radar.sources,
      instrument: live,
      disclosure:
        live.contractType === 'tradfi_perp'
          ? '该产品为股票/TradFi 永续合约，不代表持有真实股票、投票权或分红权。可用性受地区限制。'
          : '该产品为加密资产永续合约。',
    };
  });
}
