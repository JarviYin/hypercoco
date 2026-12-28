import { config } from 'dotenv';
import { z } from 'zod';
import { parseEnvBoolean } from './env-boolean.js';

config();

const optionalString = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());
const optionalUrl = z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional());

const secret = z
  .string()
  .min(32)
  .refine(
    (value) =>
      value.trim().length >= 32 &&
      !/^(change|replace|example|placeholder|your[-_ ]|ci-(jwt|agent)-|vitest-default-)/i.test(
        value.trim(),
      ),
    'Use a fresh private random secret, not a template placeholder',
  );

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),

    // Network safety switch. Explicit boolean parsing prevents Boolean('false') === true.
    HL_MAINNET: z.preprocess((v) => parseEnvBoolean(v, true), z.boolean()),
    HL_WS_URL: z.string().url().default('wss://api.hyperliquid.xyz/ws'),
    HL_HTTP_URL: z.string().url().default('https://api.hyperliquid.xyz'),
    HL_MAX_CONCURRENT_REQUESTS: z.coerce.number().int().positive().max(20).default(3),
    HL_MIN_REQUEST_INTERVAL_MS: z.coerce.number().int().min(0).default(100),
    HL_429_COOLDOWN_MS: z.coerce.number().int().min(1000).default(5000),
    HL_BACKGROUND_WEIGHT_PER_MINUTE: z.coerce.number().int().positive().max(600).default(480),

    // Hyperliquid Builder Code (4 bps default, 0.1% = 10 bps protocol cap)
    HYPERCOCO_BUILDER_ADDRESS: z.preprocess(
      (v) => (v === '' || (typeof v === 'string' && /^0x0{40}$/i.test(v.trim())) ? undefined : v),
      z
        .string()
        .regex(/^0x[a-fA-F0-9]{40}$/, 'must be a valid EVM address')
        .optional(),
    ),
    HYPERCOCO_BUILDER_FEE_BPS: z.coerce.number().int().min(0).max(10).default(4),
    INVITEE_FEE_DISCOUNT: z.coerce.number().min(0).max(0.9).default(0.2),

    // Auth & Agent Key Encryption (AES-256-GCM at rest)
    JWT_SECRET: secret,
    AGENT_KEY_ENC_SECRET: secret,
    WEB3AUTH_CLIENT_ID: optionalString,

    // Optional smart-money leaderboard data source (HyperTracker)
    HYPERTRACKER_API_URL: optionalUrl,
    HYPERTRACKER_API_KEY: optionalString,

    // Optional lightweight Telegram notifications (alertAdmins / copy-trade DMs)
    TELEGRAM_BOT_TOKEN: optionalString,
    TELEGRAM_BOT_USERNAME: z.preprocess((v) => {
      if (typeof v !== 'string') return undefined;
      const cleaned = v.trim().replace(/^@+/, '');
      return cleaned.length > 0 ? cleaned : undefined;
    }, z.string().optional()),

    // Web & CORS
    PUBLIC_WEB_URL: z.string().url().default('https://hypercoco.com'),
    FRONTEND_ORIGIN: z.string().default('https://hypercoco.local:3006,http://localhost:3006'),

    // Scheduler & Execution Safety Switches (safe defaults: off / simulated / shadow)
    ENABLE_SCHEDULER: z.preprocess((v) => parseEnvBoolean(v, false), z.boolean()),
    EXECUTOR_MODE: z.enum(['simulated', 'live']).default('simulated'),
    COPY_ENGINE_MODE: z.enum(['shadow', 'live']).default('shadow'),
    COPY_ENGINE_INTERVAL_SECONDS: z.coerce.number().int().positive().default(45),
    SPECIALTY_METRICS_ENABLED: z.preprocess((v) => parseEnvBoolean(v, false), z.boolean()),

    // Admin & Compliance Geoblock
    REBATE_RPC_URL: optionalUrl,
    REBATE_PAYER_ADDRESS: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .regex(/^0x[a-fA-F0-9]{40}$/)
        .optional(),
    ),
    ADMIN_ADDRESSES: z.string().default(''),
    GEOBLOCK_ENABLED: z
      .string()
      .default('true')
      .transform((v) => v !== 'false' && v !== '0'),
    GEOBLOCK_COUNTRIES: z.string().default('CN,CU,IR,KP,SY,MM'),
    GEOBLOCK_STOCK_COUNTRIES: z.string().default('US,CA,GB'),
  })
  .superRefine((value, ctx) => {
    if (value.JWT_SECRET.trim() === value.AGENT_KEY_ENC_SECRET.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['AGENT_KEY_ENC_SECRET'],
        message: 'Use independent secrets',
      });
    }
    const configuredNetworks = [value.HL_HTTP_URL, value.HL_WS_URL]
      .filter((url) => URL.canParse(url))
      .map((url) => new URL(url).hostname);
    const wrongNetwork = value.HL_MAINNET ? 'api.hyperliquid-testnet.xyz' : 'api.hyperliquid.xyz';
    if (configuredNetworks.includes(wrongNetwork)) {
      ctx.addIssue({
        code: 'custom',
        path: ['HL_MAINNET'],
        message: 'Match Hyperliquid HTTP and WS endpoints to the configured network',
      });
    }
    if (value.NODE_ENV === 'production') {
      const origins = value.FRONTEND_ORIGIN.split(',').map((o) => o.trim());
      if (
        !URL.canParse(value.PUBLIC_WEB_URL) ||
        !origins.includes(new URL(value.PUBLIC_WEB_URL).origin) ||
        origins.some(
          (o) => !URL.canParse(o) || !o.startsWith('https://') || new URL(o).origin !== o,
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['FRONTEND_ORIGIN'],
          message: 'Use exact HTTPS origins including PUBLIC_WEB_URL',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  // biome-ignore lint/suspicious/noConsole: bootstrap-time error reporting before logger is ready
  console.error('❌ Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env: Env = parsed.data;
