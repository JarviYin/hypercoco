# HyperCoco — Open-Source Hyperliquid Builder Code Terminal & Copy-Trading Stack

HyperCoco is a lean, non-custodial, self-hostable **Hyperliquid Builder Code** full-stack platform for perpetual trading (Crypto + HIP-3 equities & commodities) and capital-protected Smart Money copy trading.

Built with **TypeScript (Node.js 24)** across a single monorepo:
- [`backend/`](./backend) — Fastify + Prisma + Redis API, Hyperliquid Builder Code (`approveBuilderFee` / `{ b, f }`) routing, non-custodial Agent Wallet (`approveAgent`), Smart Money leaderboard & KOL tracker, capital-protected copy-trading engine + WebSocket mirror, and partner fee-share review.
- [`frontend/`](./frontend) — Vue 3 + Vite pro trading terminal, live orderbook & chart, positions / open orders / TP-SL controls, direct Arbitrum USDC → Hyperliquid Bridge2 deposit, Smart Money Copy Workbench, and partner fee-share admin panel.

## Architecture

```text
hypercoco/
├── README.md                 # Project overview & quick start
├── LICENSE                   # MIT
├── docker-compose.yml        # Local PostgreSQL 16 + Redis 7
├── .github/workflows/ci.yml  # Monorepo CI (backend + frontend jobs)
├── backend/                  # Fastify API, Prisma schema, Hyperliquid SDK & Copy Engine
└── frontend/                 # Vue 3 + Vite Trading Terminal & Copy Workbench
```

## Key Features

- **Hyperliquid Builder Code Native**:
  - Configurable `HYPERCOCO_BUILDER_ADDRESS` and `HYPERCOCO_BUILDER_FEE_BPS` (default `4` bps = `0.04%`, max `10` bps).
  - Two-step non-custodial onboarding: SIWE wallet authentication (`EIP-1193` / `EIP-6963`) → `approveAgent` (trading-only key, protocol-forbidden withdrawals) → `approveBuilderFee`.
  - Optional partner fee-share application & admin review workflow (`/admin`) with configurable rebate share.
- **Pro Trading Terminal**:
  - Core crypto perpetuals and HIP-3 (`xyz:*`) tokenized equities & commodities.
  - Real-time WebSocket orderbook, candlesticks, positions, open orders, fills, leverage controls, and reduce-only TP/SL triggers.
  - Direct non-custodial Arbitrum USDC deposit via Hyperliquid Bridge2.
- **Capital-Protected Copy Trading Engine**:
  - Real-time Hyperliquid WebSocket mirror with REST reconciliation and per-lead concurrency locks.
  - Hard liquidation guardrail (`stopLossPct * maxLeverage <= 0.70`), adverse entry-drift protection, post-stop-loss cooldowns, daily realized loss circuit breaker, and orphan TP/SL auto-cleanup.
- **Safety-First Self-Hosting Defaults**:
  - `EXECUTOR_MODE=simulated`, `COPY_ENGINE_MODE=shadow`, `ENABLE_SCHEDULER=false`, and empty `HYPERCOCO_BUILDER_ADDRESS=` by default.
  - Zero hardcoded operator wallets, API keys, or proprietary billing/ops services.

## Prerequisites

- **Node.js >= 24**
- **Docker** (for local PostgreSQL 16 + Redis 7 via `docker-compose.yml`), or your own Postgres 16 + Redis 7 instances

## Quick Start (5 Minutes)

### 1. Start PostgreSQL & Redis

```bash
docker compose up -d
```

### 2. Run the Backend (`http://localhost:3000`)

```bash
cd backend
cp .env.example .env
# Optional for mainnet Builder Code fees:
# set HYPERCOCO_BUILDER_ADDRESS to your Hyperliquid wallet (Standard mode, >=100 USDC perps equity)
npm ci
npm run db:generate
npx prisma migrate deploy
npm run dev
```

### 3. Run the Frontend (`http://localhost:3006`)

```bash
cd frontend
cp .env.local.example .env.local
# Default VITE_API_BASE_URL=http://localhost:3000 matches backend/.env.example
npm ci
npm run dev
```

Open `http://localhost:3006` in your browser and connect any EIP-1193 wallet (MetaMask, Rabby, OKX, etc.).

## Verification

```bash
# Backend
cd backend && npm run typecheck && npm run lint && npm test && npm run build

# Frontend
cd frontend && npm test && npm run typecheck && VITE_API_BASE_URL=http://localhost:3000 npm run build
```

## Deploying Separately

Keeping `backend/` and `frontend/` in one monorepo does not couple deployment:
- **Backend** (Railway / Fly.io / Docker): set Root Directory to `backend`, build `npm ci && npm run db:generate && npm run build`, start `npm start`.
- **Frontend** (Vercel / Cloudflare Pages / S3 + CloudFront): set Root Directory to `frontend`, build `npm ci && npm run build`, output directory `dist`, and configure `VITE_API_BASE_URL` + `VITE_PUBLIC_SITE_URL`.

## Security Model

- **Non-Custodial**: Users retain full custody of their main Hyperliquid wallet; the encrypted trading Agent Wallet (`AGENT_KEY_ENC_SECRET`, AES-256-GCM) can only sign trade actions and cannot withdraw funds.
- **Zero Hardcoded Secrets**: Never commit `.env` or `.env.local`. All admin wallets (`ADMIN_ADDRESSES`) and builder parameters are environment-driven.

## License

MIT — see [LICENSE](./LICENSE).
