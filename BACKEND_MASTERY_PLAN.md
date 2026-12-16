# Backend Engineering Mastery Plan — 12 Stages to "Unrejectable"

**Goal**: Build a portfolio so strong that no backend role can say no.
**Current State**: Stages 1-9 ~70% covered via `fintech-core`. Stages 10-12 ~5%.
**Approach**: One major project per stage, each extending `fintech-core` or a companion repo. Public artifacts at each step.

---

## Stage Coverage Map

| Stage | Topic | Current | Target | Primary Project | Public Artifact |
|-------|-------|---------|--------|-----------------|-----------------|
| 1 | Distributed Systems & Consistency | 15% | 90% | Multi-region ledger (CockroachDB) | Architecture teardown blog |
| 2 | Database Internals & Storage | 40% | 90% | LSM vs B-tree benchmark + pg internals deep-dive | Benchmark repo + blog |
| 3 | Event-Driven & Streaming | 0% | 85% | Kafka outbox + CQRS read model | `fintech-events` repo |
| 4 | High-Performance API Design | 10% | 85% | gRPC/Protobuf internal API + Gateway | `fintech-grpc` repo |
| 5 | Caching Strategies | 5% | 85% | Multi-tier cache (local + Redis) with invalidation | `fintech-cache` repo |
| 6 | Concurrency, Async & Pooling | 50% | 90% | PgBouncer + worker queue + backpressure | Config + load test results |
| 7 | IaC & Container Orchestration | 10% | 85% | Terraform + Helm + K8s (kind/GKE) | `infra/` repo |
| 8 | Observability & SRE | 5% | 85% | OpenTelemetry + Grafana + SLI/SLO + alerting | Dashboard screenshots + runbook |
| 9 | Security & Compliance | 30% | 80% | mTLS, secrets rotation, audit logging | Security hardening PR |
| 10 | Deployment & Release Engineering | 5% | 90% | Blue/green + canary + expand/contract migrations | `deploy/` pipeline + ADRs |
| 11 | FinOps, Scaling & Profiling | 5% | 80% | Flame graphs, memory profiling, cloud cost model | Cost analysis report |
| 12 | Open Source & System Design Portfolio | 20% | 95% | 5 published teardowns + ADRs + conference talk | Blog + GitHub portfolio |

---

## Execution Order (Dependency-Aware)

```
Phase 1 (Weeks 1-4):  Foundation Hardening
  ├─ 10A: Expand/contract migration tooling
  ├─ 10B: Blue/green deploy pipeline (GitHub Actions → staging)
  ├─ 6:  PgBouncer + structured logging + OpenTelemetry
  └─ 2:  Postgres internals deep-dive (benchmark + blog)

Phase 2 (Weeks 5-8):  Distributed & Async
  ├─ 3:  Kafka outbox pattern + worker (BullMQ)
  ├─ 4:  gRPC internal API (split transfer service)
  ├─ 5:  Redis cache layer with invalidation via outbox
  └─ 1:  CockroachDB multi-region deploy (simulate partition)

Phase 3 (Weeks 9-12): Production & Scale
  ├─ 7:  Terraform + Helm + K8s (kind → GKE free tier)
  ├─ 8:  Full observability stack (OTel → Tempo → Grafana)
  ├─ 11: Profiling (clinic.js, 0x, heap) + cloud cost model
  └─ 9:  Security hardening (mTLS, Vault, rotation)

Phase 4 (Weeks 13-16): Portfolio & Polish
  ├─ 12: 5 system design teardowns (blog + GitHub)
  ├─ 12: ADR collection (docs/adr/)
  ├─ 12: Conference-style talk recording
  └─ 12: Profile README + pinned repos + metrics
```

---

## Success Criteria Per Stage

### Stage 10 — Deployment & Release Engineering
- [ ] Migration tool that generates expand/contract SQL from TypeScript schema
- [ ] Blue/green deploy to staging (zero-downtime, auto-rollback on health check failure)
- [ ] Canary deploy to production (10% → 100% over 15 min, automated rollback on error budget burn)
- [ ] 3 ADRs: migration strategy, deploy strategy, rollback strategy
- [ ] Documented runbook: "How to deploy fintech-core with zero downtime"

### Stage 11 — FinOps, Scaling & Profiling
- [ ] CPU flame graph of `transfer()` under load (clinic.js)
- [ ] Memory leak detection script + heap snapshot analysis
- [ ] PgBouncer tuned config with connection pool metrics
- [ ] Cloud cost model: $/million transfers at p99 < 50ms
- [ ] Spot instance worker pool for async jobs (simulated)
- [ ] Read-replica routing for balance queries (HAProxy/PgPool)

### Stage 12 — Open Source & System Design Portfolio
- [ ] 5 published technical articles (dev.to / personal blog / GitHub Pages):
  1. "Zero-Drift Ledger: Deferred Constraints vs App-Level Checks"
  2. "Deadlock Detection & Lock Ordering in Postgres: A Case Study"
  3. "Hot Account Contention: Why 1,700 TPS Is Your Ceiling"
  4. "Risk Engine: Rule-Based vs ML — Precision/Recall Tradeoffs"
  5. "A/B Testing with Statistical Rigor: The Flagsmith Experiment"
- [ ] 8 ADRs in `docs/adr/`
- [ ] 1 recorded conference talk (20 min): "Building a Production-Grade Ledger"
- [ ] GitHub profile README with metrics, architecture diagram, live demo link
- [ ] At least 1 PR merged to an external OSS project (Postgres, BullMQ, OpenTelemetry, etc.)

---

## Tracking System

Each stage gets a **tracking issue** in `fintech-core` with:
- Checklist of deliverables
- Links to PRs, blog posts, benchmarks
- "Definition of Done" verified by: CI passes, benchmark runs, article published

---

## Current Sprint: Phase 1, Week 1

**Focus**: Stage 10A (Expand/Contract Migrations) + Stage 6 (PgBouncer + OTel)

### Week 1 Deliverables
1. **Migration Tool** (`scripts/migrate.ts`)
   - Read TypeScript schema → generate expand/contract SQL
   - Support: add column (nullable), backfill, add constraint, drop column
   - Dry-run mode, rollback SQL generation
   
2. **PgBouncer Integration** (docker-compose + config)
   - Transaction pooling mode
   - Metrics endpoint (`/metrics` via Prometheus exporter)
   - Benchmark: connection count vs latency at 500 concurrent

3. **OpenTelemetry Setup**
   - Auto-instrumentation for Express + pg
   - Trace `transfer()` end-to-end
   - Export to Jaeger (local) + console

4. **Structured Logging** (pino)
   - JSON logs with `trace_id`, `span_id`
   - Request/response logging middleware
   - Log levels per environment

---

## Repository Structure After Full Plan

```
fintech-core/                 # Core ledger (TypeScript, Express, Postgres)
├── src/
├── scripts/
│   ├── migrate.ts            # Expand/contract migration generator
│   ├── profile.ts            # Clinic.js/0x profiling runners
│   └── cost-model.ts         # FinOps calculator
├── docs/
│   ├── adr/                  # 8 Architecture Decision Records
│   ├── runbooks/             # Deploy, incident, scaling
│   └── architecture.md       # System design doc
├── loadtest/                 # Autocannon + k6 scripts
├── profiling/                # Flame graphs, heap snapshots
├── .github/workflows/
│   ├── ci.yml
│   ├── deploy-staging.yml
│   ├── deploy-production.yml
│   └── benchmark.yml
└── docker-compose.yml        # Local dev + PgBouncer + Jaeger + Prometheus

infra/                        # Terraform + Helm (separate repo)
├── terraform/
│   ├── modules/              # VPC, RDS, GKE, Redis, Kafka
│   └── environments/         # dev, staging, prod
└── helm/
    └── fintech-core/         # K8s deployment + HPA + PodDisruptionBudget

fintech-events/               # Kafka outbox + workers (separate repo)
fintech-grpc/                 # gRPC service + gateway (separate repo)
fintech-cache/                # Redis cache layer (separate repo)

blog/                         # GitHub Pages / Astro site
├── posts/                    # 5+ technical articles
└── talks/                    # Conference talk slides + recording
```

---

## Commitment Contract

**I will:**
- Push code to GitHub **every weekday** (even WIP commits)
- Publish **one artifact per week** (PR, benchmark, blog post, ADR)
- Run **benchmarks on every deploy** (CI-enforced)
- Write **one ADR per major decision** (no exceptions)
- Complete **all 12 stages** before applying to senior backend roles

**Definition of "Unrejectable":**
> A hiring manager opens my GitHub, sees: production-grade code, live benchmarks, published system designs, documented operational excellence, and evidence of shipping at scale. They cannot find a gap.

---

*Plan created: 2026-12-15*
*Next review: 2026-12-22 (end of Week 1)*