# fintech-core

A production-grade **double-entry ledger** with zero-drift guarantees.

## Guarantees

| Guarantee | Enforcement |
|-----------|-------------|
| Money never lost/duplicated | Idempotency key + deferred constraint (debits = credits) |
| No overdrafts under concurrency | `SELECT ... FOR UPDATE` — proven by 50-thread stress test |
| Fraud held before money moves | Rule engine (velocity, unusual amount, daily limit) → review queue |
| History never rewritten | Append-only ledger; corrections via new balanced transfers |
| Whole-system audit | `npm run reconcile` — catches drift from ANY code path |

## Architecture

```mermaid
flowchart LR
    C[Client] -->|POST /transfers + Idempotency-Key| A[Express API]
    A --> G[Risk Guard: facts → rules → score]
    G -->|ALLOW| T[Transfer: lock → check → write debit+credit]
    G -->|REVIEW| Q[Reviews table: held payment]
    G -->|BLOCK| D[403 TRANSFER_DECLINED]
    T --> P[(PostgreSQL)]
    Q --> P
    R[Reviewer] -->|approve/reject| A
    A -->|approve: same transaction| T
    J[Reconcile Job] -->|audits whole ledger| P
```

## Performance (single machine, Docker Compose)

| Scenario | Throughput |
|----------|------------|
| Different senders → different receivers | 5,171 payments/sec |
| Different senders → same receiver | 1,679 payments/sec |
| Same sender → different receivers | 2,073 payments/sec |
| Same sender → same receiver | 1,691 payments/sec |

| Operation | Time |
|-----------|------|
| Balance read (200k entries, indexed) | 22 ms |
| Balance read (snapshot trigger) | 0.013 ms |

## Quick Start

```bash
docker compose up --build
# API: http://localhost:4001
# Demo login: http://localhost:4001/login.html
# Race demo: http://localhost:4001/race.html
```

## Run Checks

```bash
npm ci
npm test            # API tests (via tsx)
npm run test:risk   # Risk engine unit tests
npm run stress      # 50 concurrent transfers
npm run reconcile   # Full ledger audit
```

## Tech Stack

- **Runtime:** Node 22, TypeScript
- **Database:** PostgreSQL 16 (triggers, deferred constraints, row locks)
- **API:** Express, JWT auth (customer/reviewer roles)
- **Testing:** Node test runner, black-box API tests, concurrency stress
- **CI/CD:** GitHub Actions (PostgreSQL service container)

## Project Structure
src/
├── transfer.ts # Core ledger write (BEGIN → lock → check → write → COMMIT)
├── guard.ts # Risk engine (pure functions + ledger facts)
├── features.ts # SQL queries for risk facts
├── reconcile.ts # Full-ledger audit job
├── auth.ts # JWT + scrypt password hash
├── app.ts # Express routes + middleware
└── demo-race.ts # Concurrency visualization endpoint


## License

MIT — use freely, including commercially.
