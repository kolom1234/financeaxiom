-- 0010: last successful run per ingest job (2026-12).
--
-- Ingest writes only changed rows, so the data tables no longer show whether a
-- job is still running: a source can fail for days while its last values stay
-- on the site. /api/health reads this table and .github/workflows/health-watch.yml
-- raises an alert when a job has not succeeded for too long.
--
-- One row per job ("SEC:nvidia", "MACRO:EIA"), written by the worker. created_at
-- is the reference for a job that has never succeeded.

create table if not exists public.ingest_status (
  job text primary key,
  last_success_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.ingest_status enable row level security;

-- EIA has answered every request with HTTP 403 since 2026-12-18. Carry over its
-- last known success (the last time its series was written) so that the running
-- outage is reported at once instead of 12 hours after the deploy.
insert into public.ingest_status (job, last_success_at)
select 'MACRO:EIA', max(updated_at)
from public.series
where series_code = 'US_EIA_CRUDE_STOCKS'
having max(updated_at) is not null
on conflict (job) do nothing;
