-- READ-ONLY preflight 1/2: which migrations are actually applied?
-- Uses only the system catalogs (no table data), so it runs even when a
-- migration's tables are missing. "expected" describes the state before 0005.
-- One statement; safe in the Supabase SQL
-- Editor (shows the result of the last statement) and in psql:
--   PGOPTIONS='-c default_transaction_read_only=on' psql "$DB_URL" -f supabase/preflight/01_applied_migrations.sql
with
expected_tables(name) as (
  values ('licenses'), ('sources'), ('datasets'), ('series'), ('series_observations'), ('content_items'),
         ('content_item_entities'), ('entities'), ('content_provenance'), ('filings'), ('push_subscriptions'),
         ('alert_rules'), ('notification_events'), ('policy_snapshots')
),
expected_policies(name) as (
  values ('licenses_select_allowed_public'), ('licenses_service_role_all'), ('sources_select_allowed_public'),
         ('sources_service_role_all'), ('datasets_select_allowed_public'), ('datasets_service_role_all'),
         ('series_select_allowed_public'), ('series_service_role_all'), ('series_observations_select_allowed_public'),
         ('series_observations_service_role_all'), ('content_items_select_allowed_public'), ('content_items_service_role_all'),
         ('content_item_entities_select_allowed_public'), ('content_item_entities_service_role_all'),
         ('entities_select_allowed_public'), ('entities_service_role_all'), ('filings_select_public'),
         ('filings_service_role_all'), ('push_subscriptions_select_own'), ('push_subscriptions_insert_own'),
         ('push_subscriptions_update_own'), ('push_subscriptions_delete_own'), ('push_subscriptions_service_role_all'),
         ('alert_rules_select_own'), ('alert_rules_insert_own'), ('alert_rules_update_own'), ('alert_rules_delete_own'),
         ('alert_rules_service_role_all'), ('notification_events_select_own'), ('notification_events_service_role_all'),
         ('content_provenance_service_role_all'), ('policy_snapshots_service_role_all')
),
tables as (
  select e.name, c.oid, c.relrowsecurity
  from expected_tables e
  left join pg_class c on c.relname = e.name and c.relkind = 'r'
    and c.relnamespace = 'public'::regnamespace
)
select * from (values
  (1, 'history', 'supabase_migrations.schema_migrations',
     case when to_regclass('supabase_migrations.schema_migrations') is null
          then 'table absent (CLI history never used: run `supabase migration repair` before `db push`)'
          else coalesce((
            select string_agg(v::text, ', ' order by v::text)
            from unnest(xpath('/table/row/version/text()',
                 query_to_xml('select version from supabase_migrations.schema_migrations', false, false, ''))) v
          ), '(empty)')
     end,
     'versions recorded by the Supabase CLI'),
  (2, '0001', 'public tables present',
     (select count(oid)::text from tables) || ' / 14',
     'expected 14 / 14'),
  (3, '0001', 'missing tables',
     coalesce((select string_agg(name, ', ') from tables where oid is null), '(none)'),
     'expected (none)'),
  (4, '0001', 'unique index uq_user_item_dedup',
     case when to_regclass('public.uq_user_item_dedup') is null then 'absent' else 'present' end,
     'expected present'),
  (5, '0001', 'extension pgcrypto',
     coalesce((select 'installed in ' || n.nspname from pg_extension x join pg_namespace n on n.oid = x.extnamespace where x.extname = 'pgcrypto'), 'not installed'),
     'expected installed'),
  (6, '0002', 'data migration',
     'see preflight 2 (row 1)',
     'legacy GDELT rows remaining should be 0'),
  (7, '0003', 'tables with RLS enabled',
     (select count(*) filter (where relrowsecurity)::text from tables) || ' / 14',
     'expected 14 / 14'),
  (8, '0004', 'policies present',
     (select count(*)::text from expected_policies p
        where exists (select 1 from pg_policies q where q.schemaname = 'public' and q.policyname = p.name)) || ' / 32',
     'expected 32 / 32 (26 / 32 once 0005 has dropped the six write policies)'),
  (9, '0004', 'missing policies',
     coalesce((select string_agg(p.name, ', ') from expected_policies p
        where not exists (select 1 from pg_policies q where q.schemaname = 'public' and q.policyname = p.name)), '(none)'),
     'expected (none)'),
  (10, '0005', 'already applied? (content_items.dedupe_key column)',
     case when exists (select 1 from information_schema.columns
                       where table_schema = 'public' and table_name = 'content_items' and column_name = 'dedupe_key')
          then 'YES - present' else 'no' end,
     'expected no'),
  (11, '0005', 'already applied? (ofp_archive schema)',
     case when to_regnamespace('ofp_archive') is null then 'no' else 'YES - present' end,
     'expected no'),
  (12, '0005', 'extension pg_trgm',
     coalesce((select 'installed in ' || n.nspname from pg_extension x join pg_namespace n on n.oid = x.extnamespace where x.extname = 'pg_trgm'),
              case when exists (select 1 from pg_available_extensions where name = 'pg_trgm') then 'available, not installed' else 'NOT AVAILABLE' end),
     '0005 installs it into schema extensions'),
  (13, '0005', 'auth.users present (FK target)',
     case when to_regclass('auth.users') is null then 'ABSENT' else 'present' end,
     'expected present'),
  (14, '0006', 'already applied? (ofp_archive.series_0006)',
     case when to_regclass('ofp_archive.series_0006') is null then 'no' else 'YES - present' end,
     'expected no'),
  (15, '0007', 'already applied? (ofp_archive.content_items_0007)',
     case when to_regclass('ofp_archive.content_items_0007') is null then 'no' else 'YES - present' end,
     'expected no')
) as checks(ord, migration, "check", result, expected)
order by ord;
