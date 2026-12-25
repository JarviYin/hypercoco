import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth/admin.js';
import { requireAuth } from '../auth/middleware.js';
import { ALL_COHORTS } from '../hyperliquid/cohort.js';
import { ApiKeyMissingError, HyperTrackerHttpError } from '../hyperliquid/leaderboard-client.js';
import { syncLeaderboardToDb } from '../hyperliquid/leaderboard-sync.js';
import { analyzeWallet } from '../hyperliquid/wallet-analysis.js';
import { buildAutoMatch } from '../leads/auto-match.js';
import { getKolLivePositions } from '../leads/kol-positions.js';
import {
  DEFAULT_PARTNER_REBATE_PCT,
  applyAsLeadTrader,
  buildPartnerLinks,
  getLeadProfileStats,
  listLeadProfiles,
  readLeadProfile,
} from '../leads/lead-profiles.js';
import {
  LEADERBOARD_MODES,
  LEADERBOARD_ORDERS,
  LEADERBOARD_SECTORS,
  buildLeaderboard,
  leadExtras,
} from '../leads/leaderboard-service.js';
import { notifyAdminsOfPartnerApplication } from '../leads/partner-notify.js';
import { buildSignalStream } from '../leads/signal-stream.js';
import { buildSimPreview } from '../leads/sim-preview.js';
import { deleteTraderNote, readTraderNotes, upsertTraderNote } from '../leads/trader-notes.js';
import { getTraderLivePositions } from '../leads/trader-positions.js';
import { prisma } from '../lib/db.js';
import { redis } from '../lib/redis.js';
import { MARKET_CATALOG_VERSION, getMarketTheme } from '../markets/catalog.js';

const cohortSlugs = ALL_COHORTS.map((c) => c.slug);

const leaderboardQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
  orderBy: z.enum(LEADERBOARD_ORDERS).optional(),
  mode: z.enum(LEADERBOARD_MODES).optional(),
  sector: z.enum(LEADERBOARD_SECTORS).optional(),
  cohort: z.enum(cohortSlugs as [string, ...string[]]).optional(),
  /** When true (default): serve the curated Steady-Alpha board (active, size-neutral,
   *  institutional market makers excluded). Set to false for the unfiltered universe
   *  (power-user mode, institutional/dormant wallets included but score-demoted). */
  curated: z
    .union([z.literal('true'), z.literal('false'), z.boolean()])
    .optional()
    .default('true')
    .transform((v) => v === true || v === 'true'),
  boutique: z
    .union([z.literal('true'), z.literal('false'), z.boolean()])
    .optional()
    .default('false')
    .transform((v) => v === true || v === 'true'),
});

const simPreviewBodySchema = z.object({
  capitalUsd: z.number().finite().min(10).max(10_000_000),
  ratioPct: z.number().finite().min(1).max(100).optional(),
  maxLeverage: z.number().int().min(1).max(50).default(5),
  stopLossPct: z.number().finite().min(0.5).max(50).optional(),
});

const autoMatchBodySchema = z.object({
  capitalUsd: z.number().finite().min(50).max(10_000_000).default(1000),
  riskProfile: z.enum(['conservative', 'balanced', 'aggressive']).default('balanced'),
  assetFocus: z.enum(['rwa', 'all']).default('rwa'),
});

const signalStreamQuerySchema = z.object({
  assetClass: z.enum(['rwa', 'all']).default('all'),
});

const applyLeadBodySchema = z.object({
  telegramGroupUrl: z
    .string()
    .trim()
    .min(6)
    .max(200)
    .regex(
      /^(https?:\/\/)?(t\.me|telegram\.me)\/[A-Za-z0-9_+/\-]{3,}$/i,
      'Must be a valid Telegram group link (https://t.me/...)',
    ),
  telegramGroupName: z.string().trim().min(1).max(80).optional(),
  telegramHandle: z.string().trim().max(48).optional(),
  displayName: z.string().trim().min(1).max(32).optional(),
  bio: z.string().trim().max(240).optional(),
  primarySector: z.string().trim().min(1).max(32).optional(),
  xHandle: z.string().trim().max(48).optional(),
  estimatedMembers: z.coerce.number().int().min(1).max(10_000_000).optional(),
  focusAssets: z.array(z.string().trim().min(1).max(24)).max(8).optional(),
});

const addressSchema = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'invalid EVM address'),
});

const syncBodySchema = z
  .object({
    limit: z.union([z.literal(25), z.literal(50), z.literal(100)]).default(100),
  })
  .default({});

const specialistQuerySchema = z.object({
  theme: z.string().min(1).max(64),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

const watchWalletBodySchema = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'invalid EVM address'),
});

function specialtyResponse(row: {
  themeKey: string;
  catalogVersion: string;
  status: string;
  metricVersion?: string;
  scoreStatus?: string;
  score: number;
  confidence: number;
  realizedPnl90d: unknown;
  netRealizedPnl90d?: unknown;
  fees90d?: unknown;
  profitFactor: unknown;
  winRate90d: unknown;
  payoffRatio90d: unknown;
  maxDrawdownUsd90d: unknown;
  activeDays90d: number;
  closedTrades90d: number;
  roundTripTrades90d?: number;
  avgHoldingMinutes: number | null;
  avgLeverage: unknown;
  longBias90d: unknown;
  themeVolumeUsd90d: unknown;
  themeVolumeShare90d: unknown;
  weeklyConsistency90d: unknown;
  sampledFills: number;
  partialSample: boolean;
  currentThemePositions: unknown;
  coverageFrom?: Date | null;
  coverageTo?: Date | null;
  positionSnapshotAt?: Date | null;
  sourceMetadata?: unknown;
  performanceSeries?: unknown;
  assetContributions?: unknown;
  recentRoundTrips?: unknown;
  agentDiligence?: unknown;
  lastSyncedAt: Date;
}) {
  const numberOrNull = (value: unknown): number | null => {
    if (value == null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  return {
    themeKey: row.themeKey,
    catalogVersion: row.catalogVersion,
    status: row.status,
    metricVersion: row.metricVersion ?? 'legacy',
    scoreStatus: row.scoreStatus ?? 'legacy',
    score: row.score,
    confidence: row.confidence,
    realizedPnl90d: numberOrNull(row.realizedPnl90d) ?? 0,
    netRealizedPnl90d: numberOrNull(row.netRealizedPnl90d),
    fees90d: numberOrNull(row.fees90d),
    profitFactor: numberOrNull(row.profitFactor),
    winRate90d: numberOrNull(row.winRate90d) ?? 0,
    payoffRatio90d: numberOrNull(row.payoffRatio90d),
    maxDrawdownUsd90d: numberOrNull(row.maxDrawdownUsd90d) ?? 0,
    activeDays90d: row.activeDays90d,
    closedTrades90d: row.closedTrades90d,
    roundTripTrades90d: row.roundTripTrades90d ?? row.closedTrades90d,
    avgHoldingMinutes: row.avgHoldingMinutes,
    avgLeverage: numberOrNull(row.avgLeverage),
    longBias90d: numberOrNull(row.longBias90d),
    themeVolumeUsd90d: numberOrNull(row.themeVolumeUsd90d) ?? 0,
    themeVolumeShare90d: numberOrNull(row.themeVolumeShare90d) ?? 0,
    weeklyConsistency90d: numberOrNull(row.weeklyConsistency90d) ?? 0,
    sampledFills: row.sampledFills,
    partialSample: row.partialSample,
    currentThemePositions: Array.isArray(row.currentThemePositions)
      ? row.currentThemePositions
      : [],
    coverageFrom: row.coverageFrom?.toISOString() ?? null,
    coverageTo: row.coverageTo?.toISOString() ?? null,
    positionSnapshotAt: row.positionSnapshotAt?.toISOString() ?? null,
    sourceMetadata: row.sourceMetadata ?? null,
    performanceSeries: Array.isArray(row.performanceSeries) ? row.performanceSeries : [],
    assetContributions: Array.isArray(row.assetContributions) ? row.assetContributions : [],
    recentRoundTrips: Array.isArray(row.recentRoundTrips) ? row.recentRoundTrips : [],
    agentDiligence: row.agentDiligence ?? null,
    lastSyncedAt: row.lastSyncedAt.toISOString(),
  };
}

function monthlyReturnsFromPerformanceSeries(value: unknown): Array<{
  month: string;
  netPnlUsd: number;
}> {
  if (!Array.isArray(value)) return [];
  const months = new Map<string, number>();
  let previousCumulative = 0;
  for (const item of value) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) continue;
    const point = item as Record<string, unknown>;
    const at = typeof point.at === 'string' ? new Date(point.at) : null;
    const cumulative = Number(point.cumulativeNetPnlUsd);
    if (!at || Number.isNaN(at.getTime()) || !Number.isFinite(cumulative)) continue;
    const month = at.toISOString().slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + cumulative - previousCumulative);
    previousCumulative = cumulative;
  }
  return [...months.entries()].map(([month, netPnlUsd]) => ({ month, netPnlUsd }));
}

export async function leadsRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/leads/leaderboard  (alias: GET /api/leaderboard)
   * v2.0 Steady-Alpha board. Serves the cached SmartMoney table joined with the
   * Redis activity enrichment (Sharpe, trades/day, last-active, KOL badge).
   */
  const leaderboardHandler = async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const parsed = leaderboardQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      return await buildLeaderboard(parsed.data);
    } catch (err) {
      req.log.error({ err }, 'leaderboard build failed');
      return reply.code(503).send({ error: 'LeaderboardUnavailable' });
    }
  };
  app.get('/api/leads/leaderboard', leaderboardHandler);
  app.get('/api/leaderboard', leaderboardHandler);

  /**
   * GET /api/leads/kol-positions
   * Live Hyperliquid positions (Core + xyz dex) across verified public KOLs.
   */
  app.get('/api/leads/kol-positions', async (req, reply) => {
    try {
      return await getKolLivePositions();
    } catch (err) {
      req.log.error({ err }, 'kol-positions failed');
      return reply.code(503).send({ error: 'KolPositionsUnavailable' });
    }
  });

  const favoritesKey = (userAddr: string) => `user:favorites:${userAddr.toLowerCase()}`;

  /**
   * GET /api/leads/favorites
   * Authenticated user's starred trader/KOL addresses.
   */
  app.get('/api/leads/favorites', { preHandler: [requireAuth] }, async (req) => {
    const members = await redis.smembers(favoritesKey(req.user.sub));
    return { addresses: members.map((a) => a.toLowerCase()).sort() };
  });

  /**
   * POST /api/leads/favorites/:address
   */
  app.post('/api/leads/favorites/:address', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = addressSchema.safeParse(req.params ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const key = favoritesKey(req.user.sub);
    await redis.sadd(key, parsed.data.address.toLowerCase());
    const members = await redis.smembers(key);
    return { ok: true, addresses: members.map((a) => a.toLowerCase()).sort() };
  });

  /**
   * DELETE /api/leads/favorites/:address
   */
  app.delete('/api/leads/favorites/:address', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = addressSchema.safeParse(req.params ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const key = favoritesKey(req.user.sub);
    await redis.srem(key, parsed.data.address.toLowerCase());
    const members = await redis.smembers(key);
    return { ok: true, addresses: members.map((a) => a.toLowerCase()).sort() };
  });

  const traderNoteBodySchema = z.object({
    alias: z.string().max(40).optional(),
    note: z.string().max(300).optional(),
  });

  /**
   * GET /api/leads/notes
   * Authenticated user's custom aliases & strategy notes for smart-money wallets.
   */
  app.get('/api/leads/notes', { preHandler: [requireAuth] }, async (req) => {
    const notes = await readTraderNotes(req.user.sub);
    return { notes };
  });

  /**
   * PUT /api/leads/notes/:address
   */
  app.put('/api/leads/notes/:address', { preHandler: [requireAuth] }, async (req, reply) => {
    const addrParsed = addressSchema.safeParse(req.params ?? {});
    if (!addrParsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: addrParsed.error.flatten() });
    }
    const bodyParsed = traderNoteBodySchema.safeParse(req.body ?? {});
    if (!bodyParsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: bodyParsed.error.flatten() });
    }
    const notes = await upsertTraderNote(req.user.sub, addrParsed.data.address, bodyParsed.data);
    return { ok: true, notes };
  });

  /**
   * DELETE /api/leads/notes/:address
   */
  app.delete('/api/leads/notes/:address', { preHandler: [requireAuth] }, async (req, reply) => {
    const addrParsed = addressSchema.safeParse(req.params ?? {});
    if (!addrParsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: addrParsed.error.flatten() });
    }
    const notes = await deleteTraderNote(req.user.sub, addrParsed.data.address);
    return { ok: true, notes };
  });

  /**
   * GET /api/leads/:address/positions
   * Rich live Hyperliquid positions (entryPx, markPx, liqPx, openedAt, holdDurationMs)
   * and open limit/trigger orders for any smart-money trader. 15s cached.
   */
  app.get('/api/leads/:address/positions', async (req, reply) => {
    const parsed = addressSchema.safeParse(req.params ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      return await getTraderLivePositions(parsed.data.address);
    } catch (err) {
      req.log.error({ err }, 'trader positions failed');
      return reply.code(503).send({ error: 'TraderPositionsUnavailable' });
    }
  });

  /**
   * GET /api/leads/signal-stream
   * Recent real fills / position changes across the top Steady-Alpha wallets and
   * live verified KOLs. 15s cached; served from Redis (no live HL traffic).
   */
  app.get('/api/leads/signal-stream', async (req, reply) => {
    const parsed = signalStreamQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      return await buildSignalStream(Date.now(), { assetClass: parsed.data.assetClass });
    } catch (err) {
      req.log.error({ err }, 'signal stream failed');
      return reply.code(503).send({ error: 'SignalStreamUnavailable' });
    }
  });

  /**
   * POST /api/leads/apply
   * Application-gated TG Group Owner Partner onboarding (default 50% Builder Fee Rebate).
   */
  app.post('/api/leads/apply', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = applyLeadBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      const result = await applyAsLeadTrader(req.user.sub, parsed.data);
      void notifyAdminsOfPartnerApplication(result.profile);
      return result;
    } catch (err) {
      req.log.error({ err }, 'lead apply failed');
      return reply.code(500).send({ error: 'InternalError' });
    }
  });

  /**
   * GET /api/leads/my-application (and /api/leads/profile/me alias)
   * Authenticated TG Group Owner Partner application status, rebate %, links & stats.
   */
  const myApplicationHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const [profile, stats, links] = await Promise.all([
        readLeadProfile(req.user.sub),
        getLeadProfileStats(req.user.sub),
        buildPartnerLinks(req.user.sub),
      ]);
      return {
        profile,
        status: profile?.status ?? null,
        rebateRatePct: profile?.rebateRatePct ?? DEFAULT_PARTNER_REBATE_PCT,
        telegramGroupUrl: profile?.telegramGroupUrl ?? null,
        shareUrl: links.shareUrl,
        botInviteUrl: links.botInviteUrl,
        stats,
      };
    } catch (err) {
      req.log.error({ err }, 'lead my-application failed');
      return reply.code(500).send({ error: 'InternalError' });
    }
  };
  app.get('/api/leads/my-application', { preHandler: [requireAuth] }, myApplicationHandler);
  app.get('/api/leads/profile/me', { preHandler: [requireAuth] }, myApplicationHandler);

  /**
   * GET /api/leads/profiles
   * Public directory of verified opted-in Lead Traders with live stats.
   */
  app.get('/api/leads/profiles', async (_req, reply) => {
    try {
      const profiles = await listLeadProfiles();
      const entries = await Promise.all(
        profiles.map(async (profile) => ({
          profile,
          stats: await getLeadProfileStats(profile.address),
        })),
      );
      return { total: entries.length, profiles: entries };
    } catch (err) {
      return reply.code(503).send({ error: 'LeadProfilesUnavailable' });
    }
  });

  /**
   * POST /api/leads/auto-match
   * v2.1 AI Auto-Match Top-3 low-correlation copyable traders for capital + riskProfile.
   */
  app.post(
    '/api/leads/auto-match',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = autoMatchBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      try {
        return await buildAutoMatch(parsed.data);
      } catch (err) {
        req.log.error({ err }, 'auto-match failed');
        return reply.code(503).send({ error: 'AutoMatchUnavailable' });
      }
    },
  );

  /**
   * POST /api/leads/:address/sim-preview
   * Public, zero-wallet simulated copy against the lead's REAL live positions.
   */
  app.post(
    '/api/leads/:address/sim-preview',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const params = addressSchema.safeParse(req.params);
      const body = simPreviewBodySchema.safeParse(req.body ?? {});
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: 'BadRequest',
          details: {
            params: params.success ? undefined : params.error.flatten(),
            body: body.success ? undefined : body.error.flatten(),
          },
        });
      }
      const address = params.data.address.toLowerCase();
      // Only tracked leads: bounds upstream Hyperliquid cost for a public route.
      const tracked = await prisma.smartMoney.findUnique({
        where: { address },
        select: { id: true },
      });
      if (!tracked) return reply.code(404).send({ error: 'LeadNotTracked' });
      try {
        return await buildSimPreview(address, body.data);
      } catch (err) {
        req.log.warn({ err, address }, 'sim-preview upstream failed');
        return reply.code(502).send({ error: 'UpstreamError', message: (err as Error).message });
      }
    },
  );

  /**
   * GET /api/leads/cohorts
   * Static cohort definitions (16 segments).
   */
  app.get('/api/leads/cohorts', async () => ({
    cohorts: ALL_COHORTS.map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      category: c.category,
      emoji: c.emoji,
    })),
  }));

  /** Add a publicly visible Hyperliquid wallet to the shared observation pool.
   * Metrics remain unqualified until the scheduled 90-day evidence job passes
   * the exact sample and performance thresholds. */
  app.post('/api/leads/watch', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = watchWalletBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const address = parsed.data.address.toLowerCase();
    await prisma.smartMoney.upsert({
      where: { address },
      create: { address, source: 'manual-watch', isActive: true },
      update: { isActive: true, specialtiesSyncedAt: null },
    });
    return reply.code(202).send({
      address,
      status: 'queued',
      message: 'Wallet queued for 90-day theme evidence analysis.',
    });
  });

  /**
   * GET /api/leads/specialists?theme=memory_storage
   * Theme-qualified traders only. Global PnL and follower counts are not used
   * as the primary sort; the evidence-derived specialty score is.
   */
  app.get('/api/leads/specialists', async (req, reply) => {
    const parsed = specialistQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const { theme: themeKey, limit, offset } = parsed.data;
    const theme = getMarketTheme(themeKey);
    if (!theme) {
      return reply.code(404).send({ error: 'ThemeNotFound', theme: themeKey });
    }
    const freshnessCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const where = {
      themeKey,
      status: 'qualified',
      scoreStatus: 'eligible',
      metricVersion: { not: 'legacy' },
      lastSyncedAt: { gte: freshnessCutoff },
      smartMoney: { isActive: true },
    };
    try {
      const [total, rows] = await Promise.all([
        prisma.traderSpecialty.count({ where }),
        prisma.traderSpecialty.findMany({
          where,
          orderBy: [{ score: 'desc' }, { netRealizedPnl90d: 'desc' }],
          skip: offset,
          take: limit,
          include: {
            smartMoney: {
              select: {
                address: true,
                perpEquity: true,
                pnlMonth: true,
                volumeMonth: true,
              },
            },
          },
        }),
      ]);
      return {
        catalogVersion: MARKET_CATALOG_VERSION,
        theme,
        total,
        limit,
        offset,
        specialists: rows.map((row) => ({
          address: row.smartMoney.address,
          account: {
            perpEquity: Number(row.smartMoney.perpEquity ?? 0),
            pnlMonth: Number(row.smartMoney.pnlMonth ?? 0),
            volumeMonth: Number(row.smartMoney.volumeMonth ?? 0),
          },
          specialty: specialtyResponse(row),
        })),
      };
    } catch (error) {
      req.log.error({ err: error, themeKey }, 'specialist evidence query failed');
      return reply.code(503).send({ error: 'SpecialistDataUnavailable' });
    }
  });

  /**
   * GET /api/leads/:address/specialties/:theme
   * Persisted evidence only: no LLM call and no synthetic data at read time.
   */
  app.get('/api/leads/:address/specialties/:theme', async (req, reply) => {
    const address = addressSchema.safeParse(req.params);
    const themeParam = z
      .object({ address: z.string(), theme: z.string().min(1).max(64) })
      .safeParse(req.params);
    if (!address.success || !themeParam.success) {
      return reply.code(400).send({ error: 'BadRequest' });
    }
    if (!getMarketTheme(themeParam.data.theme)) {
      return reply.code(404).send({ error: 'ThemeNotFound', theme: themeParam.data.theme });
    }
    try {
      const row = await prisma.traderSpecialty.findFirst({
        where: {
          themeKey: themeParam.data.theme,
          smartMoney: { address: address.data.address.toLowerCase() },
        },
        include: { smartMoney: { select: { address: true } } },
      });
      if (!row) return reply.code(404).send({ error: 'SpecialtyNotFound' });
      return {
        address: row.smartMoney.address,
        theme: getMarketTheme(row.themeKey),
        specialty: specialtyResponse(row),
        performanceSeries: Array.isArray(row.performanceSeries) ? row.performanceSeries : [],
        monthlyReturns: monthlyReturnsFromPerformanceSeries(row.performanceSeries),
        assetContributions: Array.isArray(row.assetContributions) ? row.assetContributions : [],
        recentRoundTrips: Array.isArray(row.recentRoundTrips) ? row.recentRoundTrips : [],
        agentDiligence: row.agentDiligence ?? {},
      };
    } catch (error) {
      req.log.error(
        { err: error, address: address.data.address, theme: themeParam.data.theme },
        'specialty evidence detail query failed',
      );
      return reply.code(503).send({ error: 'SpecialistDataUnavailable' });
    }
  });

  /** GET /api/leads/:address/specialties — all observed theme abilities. */
  app.get('/api/leads/:address/specialties', async (req, reply) => {
    const parsed = addressSchema.safeParse(req.params);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      const lead = await prisma.smartMoney.findUnique({
        where: { address: parsed.data.address.toLowerCase() },
        select: {
          address: true,
          specialtiesSyncedAt: true,
          specialties: { orderBy: [{ status: 'asc' }, { score: 'desc' }] },
        },
      });
      if (!lead) return reply.code(404).send({ error: 'NotFound' });
      return {
        address: lead.address,
        catalogVersion: MARKET_CATALOG_VERSION,
        specialtiesSyncedAt: lead.specialtiesSyncedAt?.toISOString() ?? null,
        specialties: lead.specialties.map(specialtyResponse),
      };
    } catch (error) {
      req.log.error({ err: error, address: parsed.data.address }, 'specialist detail query failed');
      return reply.code(503).send({ error: 'SpecialistDataUnavailable' });
    }
  });

  /**
   * GET /api/leads/:address/analysis
   * AI-generated wallet behaviour analysis (近7天 fills + 当前持仓 → LLM).
   * Cached 1h in Redis per address so repeat clicks cost ~0.
   */
  app.get(
    '/api/leads/:address/analysis',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = addressSchema.safeParse(req.params);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
      }
      try {
        const result = await analyzeWallet(parsed.data.address);
        return result;
      } catch (err) {
        req.log.error({ err, address: parsed.data.address }, 'wallet analysis failed');
        return reply.code(502).send({ error: 'AnalysisFailed', message: (err as Error).message });
      }
    },
  );

  /**
   * GET /api/leads/:address
   * Single wallet lookup.
   */
  app.get('/api/leads/:address', async (req, reply) => {
    const parsed = addressSchema.safeParse(req.params);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    const wallet = await prisma.smartMoney.findUnique({
      where: { address: parsed.data.address.toLowerCase() },
    });
    if (!wallet) {
      return reply.code(404).send({ error: 'NotFound', address: parsed.data.address });
    }
    return { ...wallet, ...(await leadExtras(wallet)) };
  });

  /**
   * POST /api/leads/sync
   * Admin trigger to refresh from HyperTracker. TODO: protect with admin auth.
   */
  app.post('/api/leads/sync', { preHandler: [requireAdmin] }, async (req, reply) => {
    const parsed = syncBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'BadRequest', details: parsed.error.flatten() });
    }
    try {
      const result = await syncLeaderboardToDb({ limit: parsed.data.limit });
      return result;
    } catch (err) {
      if (err instanceof ApiKeyMissingError) {
        return reply.code(503).send({
          error: 'ApiKeyMissing',
          message: err.message,
          hint: 'Set HYPERTRACKER_API_KEY in .env (register at https://app.coinmarketman.com/hypertracker/api-dashboard)',
        });
      }
      if (err instanceof HyperTrackerHttpError) {
        return reply.code(502).send({
          error: 'UpstreamError',
          status: err.status,
          body: err.body.slice(0, 500),
        });
      }
      req.log.error({ err }, 'leaderboard sync failed');
      return reply.code(500).send({ error: 'InternalError' });
    }
  });
}
