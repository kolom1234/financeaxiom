-- READ-ONLY preflight 2/2: how many rows will 0005-0007 delete or change?
-- Run BEFORE applying 0005 (it reads the 0001-0004 schema and reproduces the
-- predicates of 0005, 0006 and 0007 in the order they run). Every count in the
-- "archived" rows equals what the migration will copy into ofp_archive.
-- One statement; safe in the Supabase SQL Editor and in psql:
--   PGOPTIONS='-c default_transaction_read_only=on' psql "$DB_URL" -f supabase/preflight/02_impact_0005_0007.sql
with
-- 0005 §1: dedupe key backfill + older duplicates lose the key
ci as (
  select
    item_id, source_id, item_type, headline_generated, meta,
    meta->>'dedupe_key' as backfill_key,
    case when meta->>'dedupe_key' is null then null
         else row_number() over (
           partition by source_id, meta->>'dedupe_key'
           order by event_time desc, created_at desc, item_id desc
         )
    end as rn
  from public.content_items
),
ci_after_0005 as (
  select ci.*, case when rn = 1 then backfill_key end as dedupe_key_after
  from ci
),
-- 0005 §3: endpoint_hash backfill + duplicate subscriptions removed
ps as (
  select
    subscription_id, user_id,
    filters->>'endpoint_hash' as endpoint_hash,
    case when filters->>'endpoint_hash' is null then null
         else row_number() over (
           partition by user_id, filters->>'endpoint_hash'
           order by coalesce(last_seen_at, created_at) desc, created_at desc, subscription_id desc
         )
    end as rn
  from public.push_subscriptions
),
-- 0006
gdp_series as (
  select series_id from public.series where series_code = 'US_GDP_QOQ' and is_derived = true
),
cpi_obs_0006 as (
  select so.series_id, so.obs_date
  from public.series_observations so
  join public.series s on s.series_id = so.series_id
  where s.series_code = 'US_CPI_YOY' and s.is_derived = true
    and coalesce(s.derivation->>'method', '') <> 'yoy_date_matched'
),
-- 0007
sample_items as (
  select item_id from ci_after_0005
  where headline_generated in (
      'NVIDIA index activity (6h window): 84 mentions',
      '[Filing] NVIDIA 8-K filed',
      'Euro area HICP YoY updated',
      'US CPI print aligns with BLS release window',
      'BEA GDP estimate refreshed',
      'EIA weekly crude inventory update posted',
      'Federal Reserve Board policy data snapshot updated',
      'World Bank GDP dataset queued for license review',
      'OECD labor dataset queued for policy clearance'
    )
    and not (coalesce(meta, '{}'::jsonb) ? 'run_id')
    and dedupe_key_after is null
),
sample(series_code, is_derived, obs_date, value_raw) as (
  values
  ('EU_HICP_RAW', false, date '2025-11-01', '121.1'),
  ('EU_HICP_RAW', false, '2025-12-01', '121.4'),
  ('EU_HICP_RAW', false, '2026-01-01', '121.8'),
  ('EU_HICP_YOY', true, '2025-11-01', '2.8'),
  ('EU_HICP_YOY', true, '2025-12-01', '2.5'),
  ('EU_HICP_YOY', true, '2026-01-01', '2.3'),
  ('US_CPI_YOY', true, '2025-08-01', '3.1'),
  ('US_CPI_YOY', true, '2025-09-01', '3.0'),
  ('US_CPI_YOY', true, '2025-10-01', '2.9'),
  ('US_CPI_YOY', true, '2025-11-01', '2.8'),
  ('US_CPI_YOY', true, '2025-12-01', '2.7'),
  ('US_CPI_YOY', true, '2026-01-01', '2.6'),
  ('US_UNEMPLOYMENT_RATE', false, '2025-08-01', '4.2'),
  ('US_UNEMPLOYMENT_RATE', false, '2025-09-01', '4.1'),
  ('US_UNEMPLOYMENT_RATE', false, '2025-10-01', '4.0'),
  ('US_UNEMPLOYMENT_RATE', false, '2025-11-01', '3.9'),
  ('US_UNEMPLOYMENT_RATE', false, '2025-12-01', '3.8'),
  ('US_UNEMPLOYMENT_RATE', false, '2026-01-01', '3.8'),
  ('US_EIA_CRUDE_STOCKS', false, '2025-12-20', '432.8'),
  ('US_EIA_CRUDE_STOCKS', false, '2025-12-27', '431.7'),
  ('US_EIA_CRUDE_STOCKS', false, '2026-01-03', '431.0'),
  ('US_EIA_CRUDE_STOCKS', false, '2026-01-10', '430.8'),
  ('US_EIA_CRUDE_STOCKS', false, '2026-01-17', '430.4'),
  ('US_EIA_CRUDE_STOCKS', false, '2026-01-24', '429.9'),
  ('US_FEDFUNDS', false, '2025-08-01', '5.40'),
  ('US_FEDFUNDS', false, '2025-09-01', '5.35'),
  ('US_FEDFUNDS', false, '2025-10-01', '5.30'),
  ('US_FEDFUNDS', false, '2025-11-01', '5.25'),
  ('US_FEDFUNDS', false, '2025-12-01', '5.25'),
  ('US_FEDFUNDS', false, '2026-01-01', '5.20')
),
sample_obs as (
  select so.series_id, so.obs_date, (so.value_raw = x.value_raw) as matches
  from public.series_observations so
  join public.series s on s.series_id = so.series_id
  join sample x on x.series_code = s.series_code and x.is_derived = s.is_derived and x.obs_date = so.obs_date
  where not exists (select 1 from cpi_obs_0006 c where c.series_id = so.series_id and c.obs_date = so.obs_date)
)
select * from (values
  (1, '0002', 'legacy GDELT rows still to migrate (expect 0 if 0002 ran)',
     (select count(*) from public.content_items ci join public.sources s on s.source_id = ci.source_id
       where ci.item_type = 'gdelt_link' and s.name = 'GDELT'
         and (ci.headline_generated like '%mentions spike%'
              or ci.summary_generated like '%full content%'
              or ci.external_url like 'https://www.gdeltproject.org/%')),
     'read only'),
  (10, '0005', 'content_items: dedupe_key filled from meta (changed)',
     (select count(*) from ci where backfill_key is not null), 'rows kept'),
  (11, '0005', 'content_items: older duplicates whose dedupe_key is cleared (changed)',
     (select count(*) from ci where rn > 1), 'rows kept'),
  (12, '0005', 'push_subscriptions: endpoint_hash filled from filters (changed)',
     (select count(*) from ps where endpoint_hash is not null), 'rows kept'),
  (13, '0005', 'push_subscriptions: duplicate rows DELETED (archived)',
     (select count(*) from ps where rn > 1), 'ofp_archive.push_subscriptions_0005'),
  (14, '0005', 'push_subscriptions: orphans (account gone) DELETED (archived)',
     (select count(*) from ps where coalesce(rn, 1) = 1
        and not exists (select 1 from auth.users u where u.id = ps.user_id)), 'ofp_archive.orphan_push_subscriptions_0005'),
  (15, '0005', 'alert_rules: orphans DELETED (archived)',
     (select count(*) from public.alert_rules r where not exists (select 1 from auth.users u where u.id = r.user_id)),
     'ofp_archive.orphan_alert_rules_0005'),
  (16, '0005', 'notification_events: orphans DELETED (archived)',
     (select count(*) from public.notification_events e where not exists (select 1 from auth.users u where u.id = e.user_id)),
     'ofp_archive.orphan_notification_events_0005'),
  (17, '0005', 'push_subscriptions remaining without per-field IVs (skipped until re-subscribe)',
     (select count(*) from ps where coalesce(rn, 1) = 1 and exists (select 1 from auth.users u where u.id = ps.user_id)),
     'rows kept'),
  (18, '0005', 'RLS write policies dropped (of 6)',
     (select count(*) from pg_policies where schemaname = 'public' and policyname in (
        'push_subscriptions_insert_own', 'push_subscriptions_update_own', 'push_subscriptions_delete_own',
        'alert_rules_insert_own', 'alert_rules_update_own', 'alert_rules_delete_own')), 'policies'),
  (19, '0005', 'content_provenance rows (primary key replaced)',
     (select count(*) from public.content_provenance), 'rows kept'),
  (20, '0006', 'series US_GDP_QOQ (derived) DELETED (archived)',
     (select count(*) from gdp_series), 'ofp_archive.series_0006'),
  (21, '0006', 'observations of US_GDP_QOQ DELETED (archived)',
     (select count(*) from public.series_observations so join gdp_series g using (series_id)), 'ofp_archive.series_observations_0006'),
  (22, '0006', 'content_provenance rows referencing US_GDP_QOQ (must be 0, else 0006 fails)',
     (select count(*) from public.content_provenance p join gdp_series g using (series_id)), 'blocker if > 0'),
  (23, '0006', 'observations of US_CPI_YOY DELETED (archived; recomputed by next BLS run)',
     (select count(*) from cpi_obs_0006), 'ofp_archive.series_observations_0006'),
  (24, '0006', 'SEC items whose event_time is restored to acceptance time (changed)',
     (select count(*) from public.content_items ci join public.filings f on f.accession = ci.meta->>'accession'
       where ci.item_type = 'sec_filing' and f.accepted_at is not null and ci.event_time is distinct from f.accepted_at),
     'ofp_archive.content_item_event_time_0006'),
  (25, '0006', 'entity nvidia: cik set (changed)',
     (select count(*) from public.entities where slug = 'nvidia' and cik is null), 'rows kept'),
  (30, '0007', 'sample content items DELETED (archived)',
     (select count(*) from sample_items), 'ofp_archive.content_items_0007'),
  (31, '0007', 'notification_events of those items deleted by cascade (not archived)',
     (select count(*) from public.notification_events e join sample_items s using (item_id)
       where exists (select 1 from auth.users u where u.id = e.user_id)), 'cascade'),
  (32, '0007', 'sample filing DELETED (archived)',
     (select count(*) from public.filings f where f.accession = '0001045810-26-000010'
        and f.meta->>'primary_document' = 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000010/nvda-20260216x8k.htm'
        and not (f.meta ? 'run_id')), 'ofp_archive.filings_0007'),
  (33, '0007', 'sample observations DELETED (archived)',
     (select count(*) from sample_obs where matches), 'ofp_archive.series_observations_0007'),
  (34, '0007', 'observations on sample dates with real (different) values, KEPT',
     (select count(*) from sample_obs where not matches), 'rows kept')
) as impact(ord, migration, action, row_count, note)
order by ord;
