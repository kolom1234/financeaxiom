# Open Finance Pulse Handoff

Last updated: 2027-01-02. Section 0 is the current state and how to continue work on a local
machine. Everything from section 1 on is history (2026-02 and 2026-11) and may be outdated.
Full records: `docs/REMEDIATION_2026-11-05.md` (review, fixes, 2026-12 incident) and
`docs/DEPLOY_RUNBOOK_2026-12.md` (deploy, backup, rollback).

## 0) Current state (2027-01-02)

### Production map

| Part | Where | State |
|---|---|---|
| DNS | Cloudflare zone `financeaxiom.com` | `financeaxiom.com` and `www` CNAME to `open-finance-pulse.pages.dev`; `api` CNAME to the apex; all proxied |
| Web | Cloudflare Pages `open-finance-pulse` (direct upload, no Git integration, production branch `main`) | Production deployment `db1aed8e` = `main` `90fedee` (pages for search engines, 2026-12-31); previous `55881e43`, do not roll back past it, see Rollback below; domains `financeaxiom.com`, `www.financeaxiom.com` |
| API | Cloudflare Worker `open-finance-pulse-worker` (`apps/worker/wrangler.toml`) | Version `ae720ea2` = `main` `1c30b3a` (dependency updates, `pg` 8.23, 2026-12-31); previous version `0ecc81e5`; no rollback past `d0a62bba`, see Rollback below; routes `api.financeaxiom.com/*`, `financeaxiom.com/api/*` (dashboard); `workers_dev` and `preview_urls` off |
| Queues | `ofp-ingest` (batch 1, 5 retries, DLQ `ofp-ingest-dlq`) | The only queues of this project; `ofp-push` / `ofp-push-dlq` were deleted 2026-12-27 |
| Crons | `*/10` SEC (10 issuers, one job each) and the start of the health watch; `0 */3` macro (BLS, ECB, EIA, FRB, BEA); `30 18` daily database backup | SEC and macro deployed 2026-12-20, backup 2026-12-30 |
| Backups | R2 bucket `ofp-backups` (private) | One file a day (90 days) and one a month (kept), locked for 30 days; see `docs/BACKUP_RESTORE.md` |
| DB | Supabase project `mxqjokqvmprlmbnlwfcb` (ap-southeast-2, Postgres 17, **Free plan, no backups by Supabase**) via Hyperdrive | Migrations `0001`-`0010` applied (CLI history); removed/changed rows in schema `ofp_archive`. Size 14 MB after the 2026-12-19/20 cleanup (was 789 MB, over the 500 MB Free quota) |
| Supabase Auth | No longer used by the site | `disable_signup = true`, no users (the last 3 were deleted 2026-12-27). Legacy `anon` / `service_role` API keys disabled 2026-12-27 |

Worker secrets (names only): `BEA_API_KEY`, `BLS_API_KEY`, `EIA_API_KEY`, `GITHUB_WATCH_TOKEN`
(see Alerting below), `SEC_USER_AGENT`. The
seven left over from accounts and push (`EVENT_HUB_INTERNAL_TOKEN`, `PUSH_DATA_ENC_KEY`,
`SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_*`) were deleted 2026-12-27. Keep values
as secrets: `wrangler deploy` replaces dashboard variables with `[vars]` from `wrangler.toml` (no
`keep_vars`), but never deletes secrets.

**Rollback**: the scope reduction cannot be undone with a rollback; fix forward (revert or fix on
`main`, then deploy).

- Worker: Cloudflare refuses to roll back past a Durable Object class change or to a version bound
  to a deleted queue. `d0a62bba` deleted `EventHubDO`, so no earlier version can be restored;
  `64b6750e` is also bound to the deleted `ofp-push`. The `wrangler rollback` steps in
  `docs/DEPLOY_RUNBOOK_2026-12.md` were written for the earlier rollout.
- Pages: deployments before `55881e43` (such as `47f4fa8e`) request `tab=breaking` on the home
  page, which the current worker answers with 400.

Scope (since 2026-12-19): a public data dashboard. Accounts, alert rules, Web Push, the event
stream, the GDELT news index, ads and the consent banner, and the conditional-license sources
(Eurostat, OECD, World Bank) were removed.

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
npm run build && npm run test:site   # the built pages, as search engines get them
```

Deploy from an up-to-date `main` only (deploys are manual):

```bash
# Worker
npx wrangler deploy --config apps/worker/wrangler.toml
# Web: apps/web/.env.production.local (or .env.local) needs only VITE_API_BASE_URL=https://api.financeaxiom.com
npm run -w apps/web build
npx wrangler pages deploy apps/web/dist --project-name open-finance-pulse --branch main --commit-hash "$(git rev-parse HEAD)"
# Database migrations: back up first (docs/DEPLOY_RUNBOOK_2026-12.md)
node scripts/db/deploy-db.mjs backup
npx supabase db push
node scripts/db/deploy-db.mjs verify
```

Order: migrations first; then deploy first whichever of worker and Pages stays compatible with the
other. For the scope reduction that is the worker (the new web asks for `tab=latest`, which the
old worker rejects). Logs:
`npx wrangler tail open-finance-pulse-worker` or the dashboard (Workers Logs are enabled; events
such as `ingest_completed`, `queue_job_failed`, `db_unavailable`).

### Ongoing and open items

- **2026-12-19 DB cleanup (done)**: backup first (`supabase db dump --linked`: roles, schema,
  data; restore-tested in a local container; kept on the operator's PC under
  `~/ofp-backups/20261219-210626-pre-cleanup`, not in the repo), then the 244,222 GDELT items
  older than 90 days were deleted in 10k batches and `content_items` / `content_item_entities`
  rebuilt with `VACUUM FULL`: database 789 MB to 80 MB.
- **Scope reduction rollout (2026-12-20)**: done: `0008` applied; worker `d0a62bba`, then Pages
  `55881e43`; the remaining 57,063 `gdelt_link` items deleted and `content_items` /
  `content_item_entities` rebuilt with `VACUUM FULL` (database 80 MB to 14 MB). The production
  smoke check found BEA, BLS, EIA and FRB with the GDELT license as their source default, so
  `/api/legal` listed GDELT Project Terms instead of their licenses; `0009` corrected the mapping.
- **Leftovers of the removed features (done 2026-12-27)**: deleted the seven unused worker secrets,
  the push queues, the 40 `analysis` items (license-review placeholders for OECD, Eurostat and World
  Bank), the empty R2 bucket `ofp-audit` and the 3 Auth users; disabled the legacy Supabase API
  keys (nothing used them; they can be re-enabled under Settings > API Keys). Two things to know:
  - disabled legacy keys are rejected as `apikey` but stay valid as JWTs; only rotating the JWT
    signing key revokes them. Do that if one ever leaks;
  - the 2026-12-19 backup still holds the deleted accounts' data. Delete the backup once it is no
    longer needed, and cover it when answering a deletion request.
- **Backups**: the worker stores every table in R2 once a day; how to restore is in
  `docs/BACKUP_RESTORE.md`. Up to a day of data can be lost; most of it is collected again.
  The first run (2026-12-30 18:30 UTC) took 10 seconds: 2,634 rows, 107 KB; the downloaded file was
  complete. Not tried yet: a restore into a new Supabase project.
- **Supabase Free plan**: no backups by Supabase; a heavy migration saturated it on 2026-12-11.
  Take a manual backup before risky changes (`supabase db dump --linked`, Docker running).
- **Alerting**: `.github/workflows/health-watch.yml` checks the site and `/api/health` from
  outside Cloudflare and keeps one GitHub issue per outage, assigned to the repository owner
  (e-mail on opening and on closing). An SEC issuer is overdue after 2 hours without a success, a
  macro source after 12, the daily backup after 36, the start of the watch after 1 (`MAX_AGE_MINUTES` in
  `apps/worker/src/services/ingestStatus.ts`). The worker keeps the last success per job in
  `ingest_status` (migration `0010`).
  - The issues are public, like the repository. Error details are only in the Workers Logs
    (`queue_job_failed`).
  - A queue message that is acknowledged is not proof of success: failed SEC jobs and permanent
    upstream errors are acknowledged too.
  - **Who starts it**: the worker, every 10 minutes (`services/healthWatch.ts`), since GitHub skips
    most scheduled runs: the slots, hourly and later three an hour, gave a run every 5 to 13 hours
    (2026-12-28 to 12-31), while the worker's 10-minute cron ran 432 of 432 times. GitHub's own
    schedule stays for the case that the worker cannot start the watch; alerts are then hours late.
    First hour after the deploy (2026-12-31 13:11 to 14:11 UTC): 7 runs, exactly 10 minutes apart.
  - **Token**: `GITHUB_WATCH_TOKEN` is a fine-grained GitHub token for this repository only, with
    "Actions: read and write" and a lifetime of one year. When it expires, the watch reports
    "장애 점검이 제때 시작되지 않고 있습니다". Create a new one (GitHub > Settings > Developer settings)
    and store it with `npx wrangler secret put GITHUB_WATCH_TOKEN --config apps/worker/wrangler.toml`.
  - Not covered: a source that answers normally but stops publishing new periods.
- **Dependencies**: Dependabot (`.github/dependabot.yml`) opens pull requests once a month, for
  releases at least 7 days old: one for all minor and patch updates, one per major update, one for
  the CI actions. Security updates come at once; they are switched on in the repository settings
  (Settings > Advanced Security; on since 2026-12-31). Nothing is merged or deployed by itself.
  - `npm run test:runtime` (part of `npm test`) runs the bundled worker in the Workers runtime with
    the real `pg`; the other suites replace `pg`, so they do not notice a broken driver.
  - The license gate fails when a shipped package is added, removed or changes its license, or when
    any package has a license that nobody has accepted yet (`docs/OSS_NOTICES_PROCESS.md`).
  - Held back, with reasons in the file: `supabase` 3, TypeScript 6.1 and later, `pg-types` 3 and
    later, `@types/node` beyond the Node version of the workflows.
  - `overrides` in `package.json` raises `ws` for `miniflare`, which pins a version with known
    vulnerabilities (local tools only). Remove it once `miniflare` asks for 8.23.4 or later.
  - Major updates done 2027-01-02: React 19, Vite 8, Vitest 5, TypeScript 6,
    `@cloudflare/workers-types` 5. Node 22, used by the workflows, gets no fixes after April 2027.
  - If the release gate says that `react`, `react-dom` or `vite` is not installed once, take `main`'s
    `package-lock.json` into the pull request and run `npx npm@11.21.3 install --package-lock-only`
    and then the same with `dedupe`. Use this npm or a later one for any change of the lockfile:
    11.7 ignores `overrides` in workspaces and brings the vulnerable `ws` back.
- **Search engines**: `npm run build` writes one HTML file per page with its own title, description
  and canonical address, plus `sitemap.xml` and `404.html` (`apps/web/scripts/prerender.mjs`). The
  pages are listed in `apps/web/src/lib/siteCatalog.ts`; a new series or company needs an entry
  there, and a worker unit test fails without it.
  - Any other address answers 404, but still starts the app, so old links keep working. Filing pages
    (`/f/...`) answer 200 and ask not to be listed.
  - Not done: `www.financeaxiom.com` and `open-finance-pulse.pages.dev` serve the same pages and
    only name the main address as canonical; a redirect for `www` is a Cloudflare zone rule. The
    site is not registered in Google Search Console (needs the owner's Google account).
- **EIA needs a declared client name**: since 2026-12-18 `api.eia.gov` answers HTTP 403 "Access
  Denied" to clients that do not say who they are. The last success of the worker, which sent no
  `User-Agent`, was 2026-12-18 18:03 UTC. EIA published no notice; other projects report that a name
  with a contact URL is accepted (koala73/worldmonitor#12706, Cujuju/electricity-map#50), so
  `sources/eia.ts` sends `FinanceAxiom/1.0 (+https://financeaxiom.com)`. The first run with it
  (2026-12-27 00:00 UTC) succeeded and filled the missed week.
  - Testing by hand: the key and quota check comes before this block. A 429 or `API_KEY_MISSING`
    says nothing about the client name, and `DEMO_KEY` runs out after a few requests.
- **Cloudflare-only option** (D1 instead of Supabase) was analysed but not started: the data
  layer (`services/postgres.ts`, `services/ingestDb.ts`, migrations, PGlite tests) would have to
  be rewritten. Without accounts there is no auth or email part left.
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
