# Security policy

This project is experimental. Security fixes target the latest revision of the default branch. There is no supported production release or guarantee against loss.

## Private reports

Use [GitHub private vulnerability reporting](https://github.com/JarviYin/hypercoco/security/advisories/new) if enabled. If that option is unavailable, open a public issue requesting a private contact channel and omit sensitive details. Never include a key, token, wallet signature, database URL or real user record.

Include the affected commit, component, expected behavior and an isolated reproduction with simulated data. Avoid interacting with deployed instances, real wallets or other users' accounts.

## Operator responsibilities

The operator holds encrypted Agent keys and can place trades with delegated permissions. Main-wallet custody does not prevent trading losses. Keep JWT and Agent encryption secrets independent. Isolate stores by network. Restrict database and Redis access, secure backups, and test recovery using disposable fixtures.

If exposure is uncertain, stop new openings, review orders and protective stops on the exchange, and reconcile receipts before retrying. A process restart or a pause cannot recall a submitted order. Follow the [operator guide](backend/OPERATIONS.md) for upgrade and recovery constraints.
