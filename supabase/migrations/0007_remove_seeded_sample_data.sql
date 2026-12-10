-- 0007: remove local-development sample data that was loaded into a shared
-- database (it used to live in seed.sql, now supabase/sample_data.sql).
--
-- Only rows that still match the sample exactly are removed:
--   * content items: sample headline AND no run_id in meta (every ingested
--     item carries a run_id; sample rows never do);
--   * the sample filing: sample accession AND its sample primary_document,
--     without ingest metadata;
--   * observations: same series code, date AND raw value as the sample row
--     (a value since overwritten by real ingestion no longer matches).
-- Everything removed is first copied into ofp_archive. Idempotent.

create table if not exists ofp_archive.content_items_0007 (like public.content_items);
create table if not exists ofp_archive.filings_0007 (like public.filings);
create table if not exists ofp_archive.series_observations_0007 (like public.series_observations);

-- 1) Sample content items (content_item_entities and notification_events cascade).
insert into ofp_archive.content_items_0007
select ci.*
from public.content_items ci
where ci.headline_generated in (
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
  and not (coalesce(ci.meta, '{}'::jsonb) ? 'run_id')
  and ci.dedupe_key is null;

delete from public.content_items ci
where ci.headline_generated in (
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
  and not (coalesce(ci.meta, '{}'::jsonb) ? 'run_id')
  and ci.dedupe_key is null;

-- 2) Sample filing (fabricated primary document name).
insert into ofp_archive.filings_0007
select f.*
from public.filings f
where f.accession = '0001045810-26-000010'
  and f.meta->>'primary_document' = 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000010/nvda-20260216x8k.htm'
  and not (f.meta ? 'run_id');

delete from public.filings f
where f.accession = '0001045810-26-000010'
  and f.meta->>'primary_document' = 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000010/nvda-20260216x8k.htm'
  and not (f.meta ? 'run_id');

-- 3) Sample observations, matched on (series code, derived flag, date, raw value).
with sample(series_code, is_derived, obs_date, value_raw) as (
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
)
insert into ofp_archive.series_observations_0007
select so.*
from public.series_observations so
join public.series s on s.series_id = so.series_id
join sample x
  on x.series_code = s.series_code
 and x.is_derived = s.is_derived
 and x.obs_date = so.obs_date
 and x.value_raw = so.value_raw;

with sample(series_code, is_derived, obs_date, value_raw) as (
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
)
delete from public.series_observations so
using public.series s, sample x
where so.series_id = s.series_id
  and x.series_code = s.series_code
  and x.is_derived = s.is_derived
  and x.obs_date = so.obs_date
  and x.value_raw = so.value_raw;
