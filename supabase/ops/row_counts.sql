-- READ-ONLY: exact row count of every table in schema public (one statement).
-- Save the output next to a backup. A restore is complete when the restored
-- database returns the same counts (see docs/DEPLOY_RUNBOOK_2026-12.md).
--   PGOPTIONS='-c default_transaction_read_only=on' psql "$DB_URL" -X -tA -F, -f supabase/ops/row_counts.sql > counts.csv
select
  c.relname as table_name,
  (xpath('/row/n/text()',
         query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text::bigint as row_count
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('r', 'p')
order by 1;
