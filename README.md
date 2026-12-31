# FinanceAxiom — Open Finance Pulse

[English](./README.md) | [한국어](./README.ko.md)

**[FinanceAxiom](https://financeaxiom.com)** is a public data dashboard deployed at `financeaxiom.com`. This repository contains **Open Finance Pulse** — the data engine and web application behind it, built on a Cloudflare-first architecture with explicit legal/compliance controls for data-source usage and release-time audit checks.

<img width="984" height="1284" alt="image" src="https://github.com/user-attachments/assets/44c21eb4-1f08-42e9-aa5c-1c12448b197e" />

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Key Capabilities](#2-key-capabilities)
3. [System Architecture](#3-system-architecture)
4. [Repository Layout](#4-repository-layout)
5. [API Surface](#5-api-surface)
6. [Compliance and Security Controls](#6-compliance-and-security-controls)
7. [Quality Gates and Test Strategy](#7-quality-gates-and-test-strategy)
8. [Local Development](#8-local-development)
9. [Environment Configuration](#9-environment-configuration)
10. [Deployment Playbook](#10-deployment-playbook)
11. [Operational Documentation](#11-operational-documentation)
12. [Known Constraints](#12-known-constraints)
13. [License](#13-license)

## 1. Executive Summary

**FinanceAxiom** (`financeaxiom.com`) is a public dashboard of official economic statistics and SEC filing metadata. There are no accounts, ads or tracking. **Open Finance Pulse** is the monorepo that powers it, combining:

- A React/Vite frontend (`apps/web`) deployed to Cloudflare Pages
- A Cloudflare Worker backend (`apps/worker`) serving public read-only `/api/*` routes and scheduled ingestion
- Shared contract/type and policy packages (`packages/shared`, `packages/policy`)
- Supabase/Postgres data persistence via Hyperdrive
- Compliance artifacts and operational audits in `docs/`

The project emphasizes:

- Deterministic release gates (`test:release-gate`, `test:oss-notice-gate`)
- Source-license and attribution-aware data exposure
- Abuse controls for public reads (edge cache, per-IP rate limiting)

## 2. Key Capabilities

- Feed with three tabs: `latest`, `filings` (SEC EDGAR), `macro` (BLS, BEA, EIA, Federal Reserve Board, ECB)
- Key indicator cards with date-matched YoY and sparklines
- Entity, series and filing drilldown pages and APIs
- SEC filing tracking for ten large-cap issuers and macro/derived series ingestion
- Legal notice, privacy and terms surfaces backed by API + docs

Removed in December 2026 (public data dashboard scope): accounts and sign-in, alert rules and Web Push, the GDELT news index, ad slots and the consent banner, and the conditional-license sources (Eurostat, OECD, World Bank).

## 3. System Architecture

### 3.1 Runtime Topology

```mermaid
flowchart LR
  U[End User Browser] --> P[Cloudflare Pages<br/>apps/web]
  P -->|/api/*| W[Cloudflare Worker<br/>apps/worker]

  W --> KV[Cloudflare KV<br/>OFP_KV]
  W --> H[Cloudflare Hyperdrive]
  H --> DB[(Supabase Postgres)]

  W --> RLDO[RateLimiterDO]
  W --> SEC[SecLimiterDO]

  SCH[Worker Cron Scheduler] --> IQ[Queue: ofp-ingest]
  IQ --> W
```

### 3.2 Data and Control Flow

```mermaid
sequenceDiagram
  participant C as Client
  participant Pages as Pages (web)
  participant Worker as Worker API
  participant Queue as CF Queues
  participant DB as Supabase Postgres

  C->>Pages: Navigate /, /i/:series, /f/:accession, /legal...
  Pages->>Worker: GET /api/feed, /api/indicators/key, /api/legal
  Worker->>DB: Query with allow-only license filters
  DB-->>Worker: Source + license metadata
  Worker-->>Pages: Envelope JSON (data + meta)
  Pages-->>C: UI + attribution

  Note over Worker,Queue: Scheduled ingest jobs (cron)
  Worker->>Queue: INGEST_SEC (every 10 min, one per issuer) / INGEST_MACRO (every 3 h, one per source)
  Queue->>Worker: Queue consumer callback
  Worker->>DB: Upsert content, series, filings (unchanged rows are not rewritten)
```

## 4. Repository Layout

### 4.1 Structure Diagram

```mermaid
graph TD
  R[FinanceAxiom / open-finance-pulse]
  R --> A[apps/web]
  R --> B[apps/worker]
  R --> C[packages/shared]
  R --> D[packages/policy]
  R --> E[supabase]
  R --> F[config]
  R --> G[scripts]
  R --> H[docs]

  A --> A1[src]
  A --> A2[e2e]
  A --> A3[public]

  B --> B1[src]
  B --> B2[test]
  B --> B3[wrangler.toml]
```

### 4.2 Directory Responsibilities

| Path | Responsibility |
|---|---|
| `apps/web` | React app, routing, e2e tests, Pages static assets |
| `apps/worker` | API router, ingestion jobs, queue consumer, rate limiting |
| `packages/shared` | Shared payload types and envelope helpers |
| `packages/policy` | License/compliance gates (FRED block, metadata-only restrictions, etc.) |
| `supabase` | SQL migrations and seed data |
| `config` | Source, license, and indicator metadata |
| `scripts` | Release/compliance scripts and database helpers |
| `docs` | Audit logs, legal notices, privacy/terms, handoff and verification docs |

## 5. API Surface

All endpoints are public and read-only.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/feed` | Feed by `tab` (`latest`, `filings`, `macro`), `query` and `region`, with cursor pagination |
| `GET` | `/api/indicators/key` | Key indicator cards and sparkline payloads |
| `GET` | `/api/legal` | Active sources, their licenses and legal statements |
| `GET` | `/api/health` | Last success of every ingest job, the database backup and the start of the health watch; `data.status` is `stale` when one is overdue |
| `GET` | `/api/entity/:slug` | Entity-related feed items (allowed-license only); 404 if unknown |
| `GET` | `/api/series/:id` | Raw/derived series by UUID or code, e.g. `US_CPI_YOY` (allowed-license only); `from`/`to` = `YYYY-MM-DD` |
| `GET` | `/api/f/:accession` | Filing metadata with SEC attribution; 404 if unknown |

Status codes: `400` invalid input, `404` not found, `429` rate limited (`retry-after`), `503` persistent store unavailable (`x-request-id` for log correlation). `/api/feed` uses an opaque keyset `cursor` (`next_cursor`). Indicator cards expose `yoy` (date-matched year-over-year %, `null` for series already in %) and `change`/`change_unit` (`pp` for % series). The removed account, alert, push, stream and geo routes answer `404`.

## 6. Compliance and Security Controls

| Control Area | Implementation |
|---|---|
| License exposure policy | Feed/entity/series APIs enforce allow-only commercial status and serve only dashboard item types |
| Metadata-only publisher handling | Policy gates prevent publisher body/headline/image ingestion |
| Source-specific restrictions | FRED hard block; conditional-license sources are not ingested |
| Attribution visibility | UI surfaces include `license.attribution_text` where required |
| Public route abuse controls | Edge Cache API for public reads, then per-scope rate limiting via `RateLimiterDO` on cache misses |
| SEC fair-access | Declared user-agent and request rate limiting (`SecLimiterDO`) |
| Privacy | No accounts, cookies, browser storage, ads or analytics; the client IP is used only for short-lived rate-limit counters |
| Data integrity | Unique dedupe keys, items never re-dated, unchanged rows never rewritten, date-matched YoY, official ECB revisions applied with an audit trail |
| Direct DB access | RLS on every public table; the browser never talks to Supabase (all reads go through the worker) |
| OSS license readiness | Generated `THIRD_PARTY_NOTICES.txt` + license gate for every dependency |

## 7. Quality Gates and Test Strategy

| Command | Scope |
|---|---|
| `npm run typecheck` | Type integrity across all workspaces (worker tests included) |
| `npm test` | Unit + integration + real-Postgres + compliance + runtime suites |
| `npm run test:unit` | Policy + worker unit tests |
| `npm run test:integration` | Worker integration route tests |
| `npm run test:db` | API and ingestion against real PostgreSQL (PGlite) with every migration applied |
| `npm run test:compliance` | Compliance gates, incl. behavioural checks against the real schema |
| `npm run test:runtime` | The bundled worker in the Workers runtime with the real database driver |
| `npm run test:e2e` | Frontend flows via Playwright |
| `npm run test:site` | The built pages as search engines get them: titles, sitemap, 404 page (after `npm run build`) |
| `npm run test:release-gate` | Runs the compliance + real-Postgres suites and configuration checks (CSP, dead-letter queues, seed content) + OSS notice gate |
| `npm run gen:oss-notices` | Regenerate `THIRD_PARTY_NOTICES.txt` when the shipped packages change |

CI (`.github/workflows/ci.yml`) runs typecheck, lint, all test suites, build, the built-site checks, a Workers bundle dry-run, the release gate and Playwright e2e on every pull request. No prior `npm run build` is required for tests or the dev server (workspace packages resolve from source).

## 8. Local Development

### 8.1 Prerequisites

- Node.js 22+
- npm 10+
- Cloudflare Wrangler CLI (`npx wrangler ...`)
- Supabase local stack (optional for full local DB flow)

### 8.2 Bootstrap

```bash
npm install
npm run typecheck
npm run build
```

### 8.3 Run Services

```bash
# Worker (local)
npm run -w apps/worker dev

# Web (local)
npm run -w apps/web dev -- --host 127.0.0.1 --port 4173
```

### 8.4 Database Assets

- Migrations: `supabase/migrations/` (applied in order; all are idempotent)
- Reference data (licenses, sources, entities): `supabase/seed.sql` — safe for every environment
- Sample content for local development only: `supabase/sample_data.sql` (loaded by the local Supabase stack; never apply to production)
- Helper commands (require the Supabase CLI, linked to the project):
  - `npm run db:migrate` (`supabase db push`)
  - `npm run db:seed` (`supabase db push --include-seed`)

## 9. Environment Configuration

### 9.1 Web (`apps/web/.env.local.example`)

| Variable | Description |
|---|---|
| `VITE_API_BASE_URL` | API base override |

### 9.2 Worker (`apps/worker/.dev.vars.example`)

| Variable | Description |
|---|---|
| `DATABASE_URL` | Postgres connection string (local; production uses Hyperdrive) |
| `SEC_USER_AGENT` | SEC access policy user-agent |
| `BLS_API_KEY` / `BEA_API_KEY` / `EIA_API_KEY` | Upstream API keys. BLS works without a key but is limited to 25 requests/day, which retries or a backlog can exhaust; a free registration key allows 500/day. BEA ingestion is skipped without a key |
| `GITHUB_WATCH_TOKEN` | Production only: GitHub token that starts the health watch every 10 minutes (`docs/HANDOFF.md`, Alerting) |
| `ALLOWED_ORIGINS` | CORS allowlist |
| `ALLOW_MEMORY_READ_FALLBACK` | Local only: serve built-in sample data when no database is configured |

Security note: never commit real secret values. `.gitignore` blocks `.env*`, `.dev.vars*`, `.wrangler/`, and key/certificate patterns.

## 10. Deployment Playbook

Order: database migrations, then the Worker, then Pages (the web app asks for the feed tabs the current Worker serves).

### 10.1 Database

```bash
npx supabase db push --dry-run   # lists only the pending migrations
npm run db:migrate
```

### 10.2 Worker (Cloudflare Workers)

```bash
npx wrangler deploy --config apps/worker/wrangler.toml
```

`wrangler deploy` replaces dashboard variables with `[vars]` from `wrangler.toml`; secrets persist (`npx wrangler secret list --config apps/worker/wrangler.toml`). The API route on `api.financeaxiom.com` is managed in the dashboard.

### 10.3 Web (Cloudflare Pages)

```bash
npm run -w apps/web build
npx wrangler pages deploy apps/web/dist --project-name open-finance-pulse --branch main
```

### 10.4 Post-Deploy Validation

```bash
npm run test:release-gate
```

Recommended production smoke checks:

- `https://financeaxiom.com`
- `https://api.financeaxiom.com/api/feed?tab=latest`
- `https://api.financeaxiom.com/api/indicators/key`
- `https://api.financeaxiom.com/api/legal`
- `https://api.financeaxiom.com/api/health`

## 11. Operational Documentation

| Document | Purpose |
|---|---|
| `SPEC.md` | Original product and compliance specification (predates the December 2026 scope reduction) |
| `docs/HANDOFF.md` | Operational handoff and continuation guide |
| `docs/REMEDIATION_2026-11-05.md` | Full-project review findings, fixes and verification evidence |
| `docs/LEGAL_AUDIT_2026-02-20.md` | Legal/compliance audit log and remediation status |
| `docs/OSS_NOTICES_PROCESS.md` | OSS notice generation and release process |
| `docs/LEGAL_NOTICES.md` | Data-source legal references |
| `docs/PRIVACY.md`, `docs/TERMS.md` | Public policy text |

## 12. Known Constraints

- The user-data tables (`alert_rules`, `push_subscriptions`, `notification_events`) remain in the schema but are empty. Rows of retired item types (`gdelt_link`, `analysis`) were deleted in December 2026; the API never serves those types.
- `/sw.js` is a self-unregistering service worker that removes the old push worker from browsers; keep serving it for a while.
- Some docs are date-stamped snapshots; always verify the latest release state before external reporting.

## 13. License

Licensed under Apache License 2.0. See `LICENSE`.
