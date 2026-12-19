-- 0008: public data dashboard scope (2026-12).
--
-- GDELT (news index) and the conditional-license sources (Eurostat, OECD,
-- World Bank) are no longer ingested. Marking them inactive removes them from
-- /api/legal; their stored rows stay (the API never serves gdelt_link or
-- conditional-license items) and are cleaned up separately.
--
-- Federal Reserve Board rate snapshots were stored as fact_flash items and
-- listed under Filings; they are macro updates.
--
-- Small, metadata-only and idempotent.

update public.sources
set active = false, updated_at = now()
where name in ('GDELT', 'Eurostat', 'OECD', 'World Bank')
  and active;

update public.content_items
set item_type = 'macro_update', is_breaking = false
where item_type = 'fact_flash';
