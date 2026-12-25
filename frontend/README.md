# HyperCoco Frontend — Open-Source Hyperliquid Builder Code Terminal

Lean, open-source Vue 3 + Vite web terminal for **Hyperliquid Builder Code** perpetual trading (crypto + HIP-3 US equities/commodities), Smart Money copy trading, and partner fee-share onboarding.

## Highlights

- **Non-Custodial Browser Wallet Auth & Onboarding**: Pure EIP-1193 / EIP-6963 browser wallet connection + SIWE sign-in + two-step `approveAgent` & `approveBuilderFee` (4 bps) authorization + direct Arbitrum USDC → Hyperliquid Bridge2 deposit & withdraw.
- **Pro Trading Terminal**: Live WebSocket L2 orderbook & trades tape, candlestick chart (`lightweight-charts`), market & limit orders with reduce-only and TP/SL triggers, leverage controls, positions, open orders, and fills history across Core Perps and HIP-3 (`xyz:`) markets.
- **Smart Money Copy Workbench**: Curated steady-alpha leaderboard, verified KOL live positions, trader inspector & live positions drawer, personal copy desk (`LiveFollowTable`) with liquidation-safe stop-loss guardrails, trader notes/favorites, and shareable PnL posters.
- **Partner Fee-Share Admin**: Lightweight `/admin` console for reviewing TG group partner applications and configuring rebate rates.

## Prerequisites

- **Node.js >= 24**

## Quick Start

```bash
cp .env.local.example .env.local
# Point VITE_API_BASE_URL to your hypercoco-backend instance (default http://localhost:3000)
npm install
npm run dev
```

## Build & Test

```bash
npm run typecheck
VITE_API_BASE_URL=http://localhost:3000 npm run build
npm test
```

## License

MIT — see [LICENSE](../LICENSE).
