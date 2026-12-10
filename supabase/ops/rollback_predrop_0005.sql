-- FULL ROLLBACK ONLY: restoring the pre-0005 backup of schema public over a
-- database where 0005-0007 were applied. Objects that 0005 added and that the
-- backup does not contain would block the restore (series_observation_revisions
-- references public.series). Run it in the SAME transaction as the restore
-- script, as described in docs/DEPLOY_RUNBOOK_2026-12.md:
--   psql "$DB_URL" -X --single-transaction -v ON_ERROR_STOP=1 \
--     -f supabase/ops/rollback_predrop_0005.sql -f restore_public.sql
-- series_observation_revisions only holds revisions recorded after 0005; dump
-- it first if it must be kept.
drop table if exists public.series_observation_revisions;
drop function if exists public.content_items_fill_dedupe_key() cascade;
