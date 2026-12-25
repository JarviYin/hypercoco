# Operator guide

## Deployment checklist

1. Use separate PostgreSQL, Redis and environment secrets per instance and network. Start with `EXECUTOR_MODE=simulated`, `COPY_ENGINE_MODE=shadow` and `ENABLE_SCHEDULER=false`. The local Compose database is for development only.
2. For a new development checkout, run `node scripts/init-local-env.mjs` from `backend/`. For a hosted instance generate two independent high-entropy secrets in its secret manager. Both `JWT_SECRET` and `AGENT_KEY_ENC_SECRET` are required. Back up keys separately from database backups. Never regenerate them as part of a restart.
3. Build the API from `backend/` with Node 24. Use `npm ci`, then `npm run db:generate` and `npm run build`. Review pending Prisma migrations and backups before an authorized release step runs `npm run db:migrate:deploy` on the intended database. Start with `npm start`. Set `NODE_ENV=production` for the running service.
4. Set `PUBLIC_WEB_URL` to the frontend URL. Set `FRONTEND_ORIGIN` to exact comma-separated HTTPS origins, including the public web origin. Omit paths and trailing slashes. CORS and SIWE share this allowlist. The login message must identify the frontend host and HTTPS URI.
5. Build from `frontend/` using `npm ci` followed by `npm run build`. Set `VITE_API_BASE_URL` to the API origin and `VITE_PUBLIC_SITE_URL` to the public web URL before building. Serve `dist/` with SPA fallback. Never put secrets into a Vite variable.
6. Check `/health/deploy` for a migrated Follow table and Redis connectivity. Check `/health/ready` for worker health. The manually triggered **Fresh install check** workflow provisions disposable services, applies repository migrations, starts the simulated API and checks health, CORS and SIWE origin validation. This workflow does not validate trading.
7. Keep live execution off until separate testnet acceptance, reconciliation drills and an explicit release decision. Use matching Hyperliquid HTTP and WebSocket endpoints for the selected network. The built-in web wallet flow supports Arbitrum One and Hyperliquid mainnet only. A custom RPC or API proxy must be trusted and independently checked.

## Upgrading an existing instance

- Retain the original JWT secret for legacy v1 Agent ciphertext. New encryptions require a separate v2 Agent secret. Verify the existing key inventory and restore procedure before rotating either secret. Loss of the required key can make stored Agent keys unreadable.
- Deploy frontend and backend together. Browser POSTs to `/api/trading/*` and `/api/onboarding/*` must include `X-HyperCoco-Account` matching the authenticated address. New exposure from the order ticket also submits the reviewed fee in tenths of a basis point via `X-HyperCoco-Fee-Tenths`. The order endpoint is `POST /api/trading/order`.
- After upgrading, old unversioned Redis settings cannot authorize new exposure. The engine reads a complete snapshot at `follow:risk:<id>:<authorizationRevision>`. A stale, corrupt or absent snapshot blocks new exposure. The list shows `riskConfigAvailable: false`. Review every setting and explicitly reauthorize the follow. Do not copy default settings over a missing authorization.
- The Postgres authorization update and Redis snapshot are separate writes. A failed snapshot write can leave an active row blocked. Use persistent, isolated Redis, disable eviction and monitor write errors. Confirm both the revision and the saved limits before resuming. Preserve pending payout manifests across restarts.
- A pause invalidates queued opening work. Check in-flight orders independently. Verify a reduction against the managed quantity attributable to that follow. Treat partial emergency exits, ambiguous ownership and unverified child orders as unresolved. Review exchange fills and protective orders before allowing new risk.

## Fees and manual payouts

The operator must satisfy the exchange's [Builder Code requirements](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes). The readiness endpoint distinguishes the approval cap, the effective fee after rounding to 0.1 bps, the operator state and the reconciliation worker. An absent Builder can leave the permission step complete while the operator remains unavailable.

For automatic referral accrual, a fill needs a matching submitted execution, network, Builder, order ID, referrer and fee snapshot. Unknown orders, historical rows without a policy and orders from other platforms are skipped. Review exceptions against the Builder's official fill export. The worker revisits recent fills with a one-day overlap. Delayed receipts outside that overlap require separate reconciliation. Audit pre-upgrade ledger entries before paying them.

Payout recording is disabled until `REBATE_RPC_URL` and `REBATE_PAYER_ADDRESS` are configured for Arbitrum One and an administrator is allowlisted. Use a trusted read-only RPC supporting finalized blocks. This API cannot initiate transfers.

1. An administrator requests `POST /api/admin/referral/:referrerAddress/batch` before any payment. Save the returned manifest including the batch ID, exact row IDs, recipient, payer, token, chain, reference block and decimal amount. Each batch covers at most 1,000 rows. The total rounds up once to six decimal places.
2. Coordinate a single authorized operator for any payment outside this application. A second request can return the same pending manifest. A manifest is never proof that a transfer is still needed. If Redis state is lost or a response is uncertain, stop and reconcile against the payer's records.
3. To record a payment, submit `batchId` and `txHash` to `POST /api/admin/referral/:referrerAddress/pay`. The service checks a canonical, finalized receipt after the reference block and a matching [native USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses) transfer. It updates only the reserved unpaid rows in a serializable transaction. A conflict or missing batch calls for ledger verification before any further action.
