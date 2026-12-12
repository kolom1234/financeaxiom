-- READ-ONLY: run right after 0005-0007 are applied. Each archived_rows value
-- must equal row_count of the same ord in the output of
-- supabase/preflight/02_impact_0005_0007.sql saved BEFORE the migration
-- ("21+23" = the sum of ord 21 and ord 23). The checks below must all be true.
--   PGOPTIONS='-c default_transaction_read_only=on' psql "$DB_URL" -X -f supabase/ops/verify_after_0007.sql
select * from (values
  ('13', 'push_subscriptions duplicates', (select count(*) from ofp_archive.push_subscriptions_0005)),
  ('14', 'push_subscriptions orphans', (select count(*) from ofp_archive.orphan_push_subscriptions_0005)),
  ('15', 'alert_rules orphans', (select count(*) from ofp_archive.orphan_alert_rules_0005)),
  ('16', 'notification_events orphans', (select count(*) from ofp_archive.orphan_notification_events_0005)),
  ('20', 'series US_GDP_QOQ', (select count(*) from ofp_archive.series_0006)),
  ('21+23', 'observations US_GDP_QOQ + US_CPI_YOY', (select count(*) from ofp_archive.series_observations_0006)),
  ('24', 'SEC event_time restored', (select count(*) from ofp_archive.content_item_event_time_0006)),
  ('30', 'sample content items', (select count(*) from ofp_archive.content_items_0007)),
  ('32', 'sample filing', (select count(*) from ofp_archive.filings_0007)),
  ('33', 'sample observations', (select count(*) from ofp_archive.series_observations_0007)),
  ('check', 'no US_GDP_QOQ series left (expect 0)',
     (select count(*) from public.series where series_code = 'US_GDP_QOQ' and is_derived)),
  ('check', 'SEC items not at acceptance time (expect 0)',
     (select count(*) from public.content_items ci join public.filings f on f.accession = ci.meta->>'accession'
       where ci.item_type = 'sec_filing' and f.accepted_at is not null and ci.event_time is distinct from f.accepted_at)),
  ('check', 'orphan user rows left (expect 0)',
     (select (select count(*) from public.push_subscriptions s where not exists (select 1 from auth.users u where u.id = s.user_id))
           + (select count(*) from public.alert_rules r where not exists (select 1 from auth.users u where u.id = r.user_id))
           + (select count(*) from public.notification_events e where not exists (select 1 from auth.users u where u.id = e.user_id)))),
  ('check', 'RLS write policies left (expect 0)',
     (select count(*) from pg_policies where schemaname = 'public' and policyname in (
        'push_subscriptions_insert_own', 'push_subscriptions_update_own', 'push_subscriptions_delete_own',
        'alert_rules_insert_own', 'alert_rules_update_own', 'alert_rules_delete_own')))
) as v(preflight_ord, what, archived_rows);
