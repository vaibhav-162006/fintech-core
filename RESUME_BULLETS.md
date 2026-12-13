## fintech-core — Double-Entry Ledger & Risk Engine
**Node.js / TypeScript / PostgreSQL** • 37 days • 146 commits • [GitHub](https://github.com/vaibhav-162006/fintech-core)

### Core Achievements
- **Zero-drift ledger**: Double-entry bookkeeping with idempotent transfers (UNIQUE key + replay), deferred constraints (debits=credits at COMMIT), and automated reconciliation auditing the full ledger.
- **Concurrency safety**: Row-level locking (`SELECT ... FOR UPDATE`) prevents overdrafts under load — proven by 50-thread stress test (exactly 10/50 succeed, sender balance = 0).
- **Risk engine**: Rule-based guard (velocity, amount anomalies, daily limits) scores transfers → ALLOW / REVIEW / BLOCK. Human review queue with re-validation at approval time.
- **Balance snapshots**: PostgreSQL trigger maintains `accounts.balance_minor` in sync with ledger; deadlock-free lock ordering (lower ID first) reduced read latency from 22ms → 0.013ms on 200k-entry accounts.
- **CI/CD**: GitHub Actions runs API tests, risk unit tests, concurrency stress test, and full reconciliation on every push.

### Technical Highlights
- **Append-only architecture**: History never rewritten; corrections via new balanced transfers (treasury account).
- **Pure risk functions**: `assessTransfer(features) → decision` — unit-testable, no DB, enables ML comparison.
- **Idempotency at every layer**: Transfer API, review creation, review approval — all survive retries safely.
- **Separation of duties**: Reviewers cannot approve own-account transfers; JWT carries role, server enforces ownership.

### Performance
- 5,171 payments/sec (different senders/receivers) | 2,073 payments/sec (single sender)
- Hot account ceiling: ~1,700 payments/sec (single-row lock contention)
- Reconciliation: 1.2M entries in ~200ms

### What I'd Build Next (if asked)
- Outbox pattern for reliable event publishing
- Multi-tenancy + webhooks for Ledger-as-a-Service
- Refresh tokens + short-lived access tokens + IdP integration
