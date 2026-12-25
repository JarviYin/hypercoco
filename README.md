# HyperCoco

A self-hosted Hyperliquid trading terminal with configurable copy-trading risk controls. The Vue 3 client covers core perpetuals and HIP-3 markets. The Fastify backend manages authorization, execution, order reconciliation and referral accounting.

> **Experimental software.** Start in simulation with an empty local database. Trading can cause losses even when stops and limits are configured. The operator can use authorized Agent keys to place trades. See [security and reporting](./SECURITY.md) before connecting a wallet.

[Backend](./backend) · [Frontend](./frontend) · [Contributing](./CONTRIBUTING.md) · [Operator guide](./backend/OPERATIONS.md)

## What runs where

| Environment | Browser | Backend |
| --- | --- | --- |
| Default demo | Markets and account views. SIWE login may request a message signature. Wallet transfers and trading approvals are disabled. | Simulated execution, shadow copy mode, scheduled jobs off |
| Testnet | The web client uses mainnet market infrastructure. Keep the wallet UI disabled. | Use a separate instance, matching testnet endpoints and isolated stores for backend tests |
| Mainnet live | The wallet owner approves the agent and fee cap. Each transfer requires a separate confirmation. | Openings require a funded account, permissions, a ready operator and a healthy reconciliation worker. Copying also requires explicit follow authorization. |

A pause blocks new copy exposure after the server sees the change. It cannot revoke orders already submitted to the exchange. Verified reductions can still run. A stop can fail or fill partly. Review unresolved positions directly on Hyperliquid before retrying.

## Architecture

```mermaid
flowchart LR
    Browser[Vue terminal] -->|SIWE and reviewed orders| API[Fastify API]
    Browser -->|Explicit wallet approvals and transfers| Wallet[User wallet]
    API --> DB[(PostgreSQL)]
    API --> Cache[(Redis)]
    Worker[Copy and reconciliation workers] --> DB
    Worker --> Cache
    API --> Exchange[Hyperliquid]
    Worker --> Exchange
    Wallet --> Exchange
```

## Local quick start

Use Node.js 24 and Docker Compose. Start each section from the repository root. The local database and cache listen on loopback. Keep the supplied database credentials confined to an isolated development machine.

```bash
docker compose up -d
```

### Backend

On a fresh checkout the initializer writes two independent secrets once. It refuses to overwrite an existing file. Check that `DATABASE_URL` points at the new local database before applying migrations.

```bash
cd backend
node scripts/init-local-env.mjs
npm ci
npm run db:generate
npm run db:migrate:deploy
npm run dev
```

Check [deployment readiness](http://localhost:3000/health/deploy). It should report both the migrated database and Redis as available.

### Frontend

In a second terminal, start from the repository root.

```bash
cd frontend
cp .env.local.example .env.local
npm ci
npm run dev
```

Open [the local terminal](http://localhost:3006). Exploring public markets does not require an Agent key. The demo still depends on public market data.

## Self-hosting

Deploy the services separately using `backend/` and `frontend/` as their respective roots. Configure the API origin, SIWE origin, secrets, stores and build-time frontend URLs using the [deployment checklist](./backend/OPERATIONS.md). Keep the execution switches off until the checks pass.

Existing deployments need to review their keys and reauthorize follows whose risk settings have no matching revision. Fee settings are operator-specific. The default fee cap is 4 bps (0.04%). The actual order fee can be lower for referred users.

## License

[MIT](./LICENSE)
