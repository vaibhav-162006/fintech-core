# Performance Benchmarks

## Environment
- Docker Compose (PostgreSQL 16, Node 22)
- Connection pool: 20
- Single machine (Apple M2 / equivalent)

## Throughput (payments/sec)

| Scenario | Median (3 runs) |
|----------|-----------------|
| Different senders → different receivers | 5,171 |
| Different senders → same receiver | 1,679 |
| Same sender → different receivers | 2,073 |
| Same sender → same receiver | 1,691 |

## Latency

| Operation | p50 | p99 |
|-----------|-----|-----|
| Transfer (no risk guard, direct call) | ~2ms | ~8ms |
| Transfer (with risk guard, HTTP) | ~15ms | ~45ms |
| Balance read (200k entries, indexed) | 22ms | - |
| Balance read (snapshot trigger) | 0.013ms | - |

## Concurrency Stress Test

- 50 simultaneous transfers from account with balance for 10
- With `FOR UPDATE`: exactly 10 succeed, sender ends at 0
- Without `FOR UPDATE`: >10 succeed, sender goes negative

## Hot Account Ceiling

One account row = one lock queue → ~1,700–2,100 payments/sec max regardless of servers.
Solutions: batch payouts, sub-accounts, balance snapshots.

## Reconciliation

Full ledger scan (1.2M entries): ~200ms. Runs in CI on every push.
