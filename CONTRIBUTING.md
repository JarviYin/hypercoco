# Contributing

Start with the [local setup](README.md#local-quick-start). Keep the executor simulated and the scheduler disabled. Use fixtures or fake providers for exchange, wallet, payment and failure-path tests.

## Before a pull request

In `backend/` run each check against the development checkout.

```bash
npm run db:generate
npm run typecheck
npm run lint
npm test
npm run build
```

In `frontend/` verify the tests, both TypeScript projects and the production bundle.

```bash
npm test
npm run typecheck
VITE_API_BASE_URL=http://localhost:3000 npm run build
```

Describe expected behavior, how to reproduce the issue, test results, compatibility and any rollout steps. Include a regression case for state changes during a request, partial failure or retry when applicable. Keep generated files and local configuration out of Git. Report sensitive findings through [SECURITY.md](SECURITY.md).
