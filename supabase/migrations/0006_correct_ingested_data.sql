-- 0006: correct data written by earlier ingest code.
-- Every row that is deleted or changed is first copied into the ofp_archive
-- schema (created in 0005, not exposed through the API), so each step can be
-- reversed. All steps are idempotent.

-- 1) "US GDP QoQ" is wrong whichever way it was produced: either computed as the
--    percent change of BEA NIPA Table 1.1.1 values (Table 1.1.1 already contains
--    "Percent Change From Preceding Period in Real Gross Domestic Product",
--    seasonally adjusted at annual rates, so the result was a % change of growth
--    rates) or left over from local sample data. It is removed and replaced by
--    US_REAL_GDP_GROWTH_SAAR, which stores the published values unchanged.
create table if not exists ofp_archive.series_0006 (like public.series);
create table if not exists ofp_archive.series_observations_0006 (like public.series_observations);

insert into ofp_archive.series_observations_0006
select so.*
from public.series_observations so
join public.series s on s.series_id = so.series_id
where s.series_code = 'US_GDP_QOQ'
  and s.is_derived = true;

insert into ofp_archive.series_0006
select s.*
from public.series s
where s.series_code = 'US_GDP_QOQ'
  and s.is_derived = true;

delete from public.series
where series_code = 'US_GDP_QOQ'
  and is_derived = true;

-- 2) US CPI YoY was derived from the seasonally adjusted index (CUSR0000SA0) by
--    array position, which misaligns every month after a missing period (BLS
--    published no October 2025 value). Drop the derived observations; the next
--    BLS run recomputes them from the unadjusted index (CUUR0000SA0) by date.
insert into ofp_archive.series_observations_0006
select so.*
from public.series_observations so
join public.series s on s.series_id = so.series_id
where s.series_code = 'US_CPI_YOY'
  and s.is_derived = true
  and coalesce(s.derivation->>'method', '') <> 'yoy_date_matched';

delete from public.series_observations so
using public.series s
where so.series_id = s.series_id
  and s.series_code = 'US_CPI_YOY'
  and s.is_derived = true
  and coalesce(s.derivation->>'method', '') <> 'yoy_date_matched';

-- 3) SEC filing items were re-dated to the ingest time on every poll. Restore
--    the SEC acceptance time where it is known (previous value archived).
create table if not exists ofp_archive.content_item_event_time_0006 (
  item_id uuid not null,
  previous_event_time timestamptz not null,
  archived_at timestamptz not null default now()
);

insert into ofp_archive.content_item_event_time_0006 (item_id, previous_event_time)
select ci.item_id, ci.event_time
from public.content_items ci
join public.filings f on f.accession = ci.meta->>'accession'
where ci.item_type = 'sec_filing'
  and f.accepted_at is not null
  and ci.event_time is distinct from f.accepted_at;

update public.content_items ci
set event_time = f.accepted_at
from public.filings f
where ci.item_type = 'sec_filing'
  and ci.meta->>'accession' = f.accession
  and f.accepted_at is not null
  and ci.event_time is distinct from f.accepted_at;

-- 4) Register NVIDIA's SEC CIK so filings link to the issuer by CIK.
update public.entities
set cik = '0001045810', updated_at = now()
where slug = 'nvidia'
  and cik is null;
