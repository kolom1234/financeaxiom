# Open Finance Pulse Handoff

Last updated: 2026-11-05 — full review and remediation, see `docs/REMEDIATION_2026-11-05.md`
(sections below dated 2026-02-17 are kept for history; file/line references in them predate the
2026-11-05 refactor, e.g. `ingest/live.ts` was split into `ingest/sources/*`).

## 0) 2026-11-05 deployment checklist

1. Run the read-only checks in `supabase/preflight/` (applied migrations, CLI history, rows `0005`–`0007` will delete/change), then apply `0005`–`0007` (`npm run db:migrate`) before deploying the worker. Removed/changed rows (including orphaned user rows removed by `0005`) are archived in the `ofp_archive` schema.
2. Set worker secrets: `PUSH_DATA_ENC_KEY` (only if absent; never overwrite it), `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` (`npm run gen:vapid-keys`; all as secrets, because `wrangler deploy` replaces dashboard variables with `wrangler.toml [vars]`) + optional `SUPABASE_SERVICE_ROLE_KEY`, `BLS_API_KEY`, `BEA_API_KEY`.
3. Ensure dead-letter queues `ofp-ingest-dlq` and `ofp-push-dlq` exist.
4. Review Auth rate limits in Supabase. Do not enable CAPTCHA until the web app renders a CAPTCHA widget (the gateway already forwards `captcha_token`).
5. Deploy Pages first, then the worker (the new web bundle normalizes the previous API's payloads — e2e "new web works against the previous API's payloads"; the old bundle crashes on the new `yoy: null` indicator field). The previous worker keeps working on the migrated database in between (`dedupe_key` trigger; SEC items it re-dates are corrected by the new worker's next SEC run; derived values it recomputes with its old method are replaced on the new worker's first run). Then run `npm run test:release-gate` and the smoke checks in README §10.3.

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
