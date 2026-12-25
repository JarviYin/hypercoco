# HyperCoco Backend — Open-Source Hyperliquid Builder Code & Copy-Trading Engine

Experimental TypeScript/Fastify backend for building a **Hyperliquid Builder Code** trading & smart-money copy-trading platform (crypto perpetuals + `xyz:*` HIP-3 equities & commodities).

## Core Architecture

- **Hyperliquid Builder Code (`src/onboarding/`, `src/hyperliquid/`)**:
  - Configurable `HYPERCOCO_BUILDER_ADDRESS` and `HYPERCOCO_BUILDER_FEE_BPS` (default `4` bps = `0.04%`, protocol cap `10` bps).
  - Non-custodial `approveAgent` + `approveBuilderFee` EIP-712 onboarding and on-chain verification.
  - Direct server-signed Builder Code order execution (`{ b, f }`), positions, open orders, fills, leverage, TP/SL, and cancel via `/api/trading/*`.
- **Copy trading with configurable risk controls (`src/follows/`, `src/api/follows.ts`)**:
  - Real-time Hyperliquid WebSocket mirror (`ws-mirror.ts`) + REST fallback with per-lead concurrency locks.
  - Hard `stopLossPct * maxLeverage <= 0.70` liquidation guardrail, adverse entry-drift protection, stop-loss cooldowns, daily realized loss circuit breaker, and orphan TP/SL auto-cleanup.
- **Smart-Money Leaderboard & Live Positions (`src/leads/`, `src/api/leads.ts`, `src/markets/`)**:
  - Steady-Alpha & Copyable-Alpha scoring, curated KOL live positions (`Core` + `xyz:*` HIP-3), signal stream, trader notes/favorites, and partner fee-share application & admin review workflow (`/api/leads/apply`, `/api/admin/lead-applications`).
- **Referral & Builder-Fee Rebate Accounting (`src/api/referral.ts`, `src/workers/rebate-sync.ts`)**:
  - Attribution links, invitee fee discount (`INVITEE_FEE_DISCOUNT`), automated fill/rebate accrual (`fill-sync`, `rebate-sync`), and manual on-chain payout stamping (`/api/admin/referral/:referrerAddress/pay`).
- **Safety-First Defaults**: `EXECUTOR_MODE=simulated`, `COPY_ENGINE_MODE=shadow`, `ENABLE_SCHEDULER=false`, and `SPECIALTY_METRICS_ENABLED=false` by default. No custodial payout or relayer private keys.

## REST API Surface

| Prefix | Responsibility |
| --- | --- |
| `/health`, `/health/db`, `/health/deploy`, `/health/ready` | Liveness, DB/Redis readiness, WS mirror & reconciliation health |
| `/api/auth/*` | SIWE wallet auth (`/nonce`, `/verify`, `/me`, `/logout`) + optional Web3Auth embedded identity |
| `/api/onboarding/*` | Live readiness, `approveAgent`, and `approveBuilderFee` flows |
| `/api/markets/*` | Hyperliquid Core perps + `xyz:*` HIP-3 equities/commodities catalog & market radar |
| `/api/account/*` | Account summary, positions, open orders, fills, and user API key management |
| `/api/trading/*` | Builder Code order planning, execution, leverage, TP/SL, and cancellation |
| `/api/leads/*` | Leaderboard, KOL live positions, signal stream, trader positions/analysis/notes/favorites, partner apply |
| `/api/follows/*` | Copy-trading preflight, CRUD, pause/resume/stop, managed trades, portfolio summary |
| `/api/referral/*` | Referral code binding, rebate accounting, verified manual payout batches |
| `/api/admin/*` | Platform stats, users/follows/fills views, partner fee-share application review & rebate rate updates |

## Prerequisites

- **Node.js >= 24** (see `.nvmrc`)
- **PostgreSQL 16** and **Redis 7** (or Docker via `../docker-compose.yml`)

## Quick Start

```bash
# From repository root:
docker compose up -d

cd backend
node scripts/init-local-env.mjs
npm ci
npm run db:generate
npm run db:migrate:deploy
npm run dev
```

## Key Environment Variables

See [`.env.example`](./.env.example) for the complete annotated list:

- **Core**: `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `AGENT_KEY_ENC_SECRET`
- **Hyperliquid & Builder Code**: `HL_MAINNET`, `HL_HTTP_URL`, `HL_WS_URL`, `HYPERCOCO_BUILDER_ADDRESS`, `HYPERCOCO_BUILDER_FEE_BPS`, `INVITEE_FEE_DISCOUNT`
- **Safety Switches**: `ENABLE_SCHEDULER`, `EXECUTOR_MODE`, `COPY_ENGINE_MODE`, `COPY_ENGINE_INTERVAL_SECONDS`, `SPECIALTY_METRICS_ENABLED`
- **Compliance & Admin**: `ADMIN_ADDRESSES`, `GEOBLOCK_ENABLED`, `GEOBLOCK_COUNTRIES`, `GEOBLOCK_STOCK_COUNTRIES`, `FRONTEND_ORIGIN`, `PUBLIC_WEB_URL`
- **Optional Integrations**: `HYPERTRACKER_API_KEY`, `HYPERTRACKER_API_URL`, `TELEGRAM_BOT_TOKEN` (lightweight fetch alerts), `WEB3AUTH_CLIENT_ID`

## Verification

```bash
npm run typecheck
npm run lint
npm run build
npm test
```

## Security Model

Read the [operator guide](./OPERATIONS.md) before upgrading existing instances. Never replace the signing or encryption secrets without a tested recovery plan.

- **Non-Custodial**: Users retain full custody of their Hyperliquid wallet and only authorize a scoped trading-only Agent Wallet (cannot withdraw funds).
- **Encrypted Agent Keys**: Agent keys are encrypted at rest with AES-256-GCM derived from `AGENT_KEY_ENC_SECRET`.
- **Zero Hardcoded Secrets**: Never commit `.env`. Admin wallets (`ADMIN_ADDRESSES`) and builder wallets (`HYPERCOCO_BUILDER_ADDRESS`) are strictly env-driven.

## License

MIT — see [LICENSE](../LICENSE).
