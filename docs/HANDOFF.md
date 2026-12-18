# Open Finance Pulse Handoff

Last updated: 2026-12-19. Section 0 is the current state and how to continue work on a local
machine. Everything from section 1 on is history (2026-02 and 2026-11) and may be outdated.
Full records: `docs/REMEDIATION_2026-11-05.md` (review, fixes, 2026-12 incident) and
`docs/DEPLOY_RUNBOOK_2026-12.md` (deploy, backup, rollback).

## 0) Current state (2026-12-19)

### Production map

| Part | Where | State |
|---|---|---|
| DNS | Cloudflare zone `financeaxiom.com` | `financeaxiom.com` and `www` CNAME to `open-finance-pulse.pages.dev`; `api` CNAME to the apex; all proxied |
| Web | Cloudflare Pages `open-finance-pulse` (direct upload, no Git integration, production branch `main`) | Production deployment `47f4fa8e` = `main` `e39116a` (previous `92d5dbc7`); domains `financeaxiom.com`, `www.financeaxiom.com` |
| API | Cloudflare Worker `open-finance-pulse-worker` (`apps/worker/wrangler.toml`) | Version `64b6750e` = `main` `e39116a` (previous `d4680209`); routes `api.financeaxiom.com/*`, `financeaxiom.com/api/*` (dashboard); `workers_dev` and `preview_urls` off |
| Queues | `ofp-ingest` (batch 1, 5 retries, DLQ `ofp-ingest-dlq`), `ofp-push` (3 retries, DLQ `ofp-push-dlq`) | |
| Crons | `*/2` SEC; `*/5` GDELT + push fan-out; `0 */3` macro (BLS, ECB, EIA, FRB, BEA, Eurostat, OECD, World Bank); `17 4 * * *` retention | |
| DB + Auth | Supabase project `mxqjokqvmprlmbnlwfcb` (ap-southeast-2, Postgres 17, **Free plan, no scheduled backups**) via Hyperdrive | Migrations `0001`-`0007` applied (CLI history); removed/changed rows in schema `ofp_archive` |
| Auth settings | Supabase Auth | `disable_signup = true` (registration closed; `/api/auth/signup` answers 410), Site URL `https://financeaxiom.com`, redirect allow list empty, 3 users (none active since 2026-02) |

Worker secrets (names only): `BEA_API_KEY`, `BLS_API_KEY`, `EIA_API_KEY`, `EVENT_HUB_INTERNAL_TOKEN`,
`PUSH_DATA_ENC_KEY` (never overwrite: stored push subscriptions are encrypted with it),
`SEC_USER_AGENT`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`,
`VAPID_PUBLIC_KEY`, `VAPID_SUBJECT`. Keep them as secrets: `wrangler deploy` replaces dashboard
variables with `[vars]` from `wrangler.toml` (no `keep_vars`), but never deletes secrets.

### Working locally

Prerequisites: Node 22, `npm ci` at the repo root, Docker Desktop running (Supabase CLI dumps and
`scripts/db/deploy-db.mjs`; it is not needed for tests), and logins:

```bash
npx wrangler login
npx supabase login
npx supabase link --project-ref mxqjokqvmprlmbnlwfcb
```

- **Supabase CLI is pinned** to 2.122.1 in the root `devDependencies` (the version the 2026-12
  deploy was verified with), so `npx supabase` and `npm run db:migrate` use it. Do not run
  `npx supabase@latest`: CLI 3.x refuses `supabase/config.toml` (`inbucket ... is no longer
  supported`).
- **Cloudflare account**: production is account `46ad446fad0047cd4a3b04de2834cad1`. If your
  credentials reach more than one account, wrangler stops with "Please set the appropriate
  `account_id`"; set it once (PowerShell, then reopen the terminal):
  `[Environment]::SetEnvironmentVariable('CLOUDFLARE_ACCOUNT_ID','46ad446fad0047cd4a3b04de2834cad1','User')`.
- A `CLOUDFLARE_API_TOKEN` environment variable takes precedence over `wrangler login`; check
  with `npx wrangler whoami`.

Checks (the same as CI):

```bash
npm test
npm run typecheck
npm run lint
npm run test:release-gate
npm run -w apps/web test:e2e
```

Deploy from an up-to-date `main` only (deploys are manual):

```bash
# Worker
npx wrangler deploy --config apps/worker/wrangler.toml
# Web: apps/web/.env.production.local (or .env.local) needs VITE_SUPABASE_URL=https://mxqjokqvmprlmbnlwfcb.supabase.co,
# VITE_SUPABASE_ANON_KEY=<publishable key: Supabase > Project Settings > API Keys>,
# VITE_API_BASE_URL=https://api.financeaxiom.com, VITE_AUTH_DIRECT_FALLBACK=0, VITE_TOKEN_DEBUG_TOOLS=0
npm run -w apps/web build
npx wrangler pages deploy apps/web/dist --project-name open-finance-pulse --branch main --commit-hash "$(git rev-parse HEAD)"
# Database migrations: back up first (docs/DEPLOY_RUNBOOK_2026-12.md)
node scripts/db/deploy-db.mjs backup
npx supabase db push
node scripts/db/deploy-db.mjs verify
```

Order when the API payload changes: migrations, then Pages, then the worker. Logs:
`npx wrangler tail open-finance-pulse-worker` or the dashboard (Workers Logs are enabled; events
such as `ingest_completed`, `queue_job_failed`, `db_unavailable`).

### Ongoing and open items

- **Retention** runs daily at 04:17 UTC: at most 20,000 expired GDELT items per run, oldest
  first; the backlog (about 280k items older than 90 days on 2026-12-17) is cleared around
  2026-12-31. To pause it, set the secret `GDELT_RETENTION_DAYS` to a large value (e.g. `36500`).
- **GDELT is not ingesting** since 2026-12-11: the DOC API times out (or answers 429) for shared
  cloud egress IPs, so runs record nothing (no fabricated items). Decide whether to drop the
  News Index or rebuild it on GDELT's raw files.
- **Supabase Free plan**: no automatic backups; a heavy migration saturated it on 2026-12-11.
  Take a manual backup before risky changes.
- **No alerting**: nothing notifies on failures; check the dashboard or logs.
- **Unverified account** created 2026-12-10 (never confirmed or used): delete it in Supabase >
  Authentication > Users if it is not yours.
- **Cloudflare-only option** (D1 + own auth instead of Supabase) was analysed but not started:
  the data layer (`services/postgres.ts`, `services/ingestDb.ts`, migrations, PGlite tests) and
  the auth gateway would have to be rewritten; email delivery needs a provider.
- **Cloud session credentials**: the cloud environment "financeaxiom" stores a Cloudflare API
  token and a Supabase personal access token as network secrets. Remove them from that
  environment and revoke them (Cloudflare > My Profile > API Tokens; Supabase > Account >
  Access Tokens) when cloud sessions no longer need them. Before revoking the Cloudflare token,
  make sure it is not also the local `CLOUDFLARE_API_TOKEN`; the local Supabase CLI uses its own
  token from `supabase login`.

## 1) Purpose

This file is a compact single-source handoff to continue work even when chat context resets.
Use together with `SPEC.md`, `docs/SPEC_PROGRESS.md`, and `docs/VERIFICATION_2026-02-17.md`.

## 2) Current Architecture Snapshot

- Frontend: React/Vite (`apps/web`) deployed to Cloudflare Pages.
- API/ingest: Cloudflare Worker (`apps/worker`) routed for `/api/*`.
- DB: Supabase Postgres via Hyperdrive binding.
- Storage/infra: KV (`OFP_KV`), R2 (`ofp-audit`), Queues (`ofp-ingest`, `ofp-push`), DO (`SEC_LIMITER_DO`, `EVENT_HUB_DO`).

Key config references:
- `apps/worker/wrangler.toml:1`
- `apps/web/src/lib/apiBase.ts:6`
- `apps/worker/src/index.ts:25`

## 3) Completed in This Session

- Scheduler/cron split added and wired:
  - `apps/worker/wrangler.toml:6`
  - `apps/worker/src/index.ts:111`
- Push queue fanout implemented with dedupe/rate limiting path:
  - `apps/worker/src/push/queue.ts:113`
  - `apps/worker/src/services/store.ts:529`
- Queue consumer now handles both ingest and push messages:
  - `apps/worker/src/index.ts:98`
- Push/alerts endpoints are DB-first with memory fallback:
  - `apps/worker/src/routes/push.ts:21`
  - `apps/worker/src/routes/alerts.ts:8`
  - `apps/worker/src/services/postgres.ts:426`
- Legal route now uses KV TTL cache:
  - `apps/worker/src/routes/legal.ts:1`

## 4) Verification State

- Local implementation status: complete against checklist (`docs/SPEC_PROGRESS.md` = 100%).
- Reproducible command evidence: `docs/VERIFICATION_2026-02-17.md`.

## 5) If Continuing in Production

Run these operational steps with valid Cloudflare/Supabase credentials:

1. Deploy Worker and Pages.
2. Confirm Wrangler cron triggers are active in Cloudflare dashboard.
3. Run smoke checks for:
   - `/api/feed`, `/api/indicators/key`, `/api/legal`
   - push subscribe/rules/fanout flow
4. Archive remote outputs in a new dated `docs/VERIFICATION_*.md`.

## 6) Re-Entry Command Pack (New Session)

Run from repo root:

```powershell
npm install
npm run typecheck
npm run lint
npm run build
npm run test:unit
npm run test:integration
npm run test:compliance
npm run test:e2e
npm run test:release-gate
```

## 7) Next-Session Prompt Template

Use this exact prompt in a fresh chat:

```text
Continue this repository from handoff.
Single source of truth is /SPEC.md.
Read docs/HANDOFF.md, docs/SPEC_PROGRESS.md, and docs/VERIFICATION_2026-02-17.md first.
If any item is not actually complete, fix code and tests before deployment.
For each step, report changed files, why, and command+result.
If SPEC conflict/ambiguity appears, quote it, provide options, and stop for decision.
```
