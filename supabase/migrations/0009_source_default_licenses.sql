-- 0009: correct source default licenses (2026-12).
--
-- In production, BEA, BLS, EIA and Federal Reserve Board had the GDELT license
-- as their default (the rows predate their own licenses). Items and series carry
-- the right license, but /api/legal lists the default licenses of active
-- sources, so it showed GDELT Project Terms and left out the four licenses in
-- use. seed.sql already maps each source to its own license.
--
-- Small, metadata-only and idempotent; a no-op where the mapping is already right.

update public.sources s
set default_license_id = l.license_id, updated_at = now()
from (values
  ('BEA', 'BEA_PUBLIC'),
  ('BLS', 'BLS_PUBLIC'),
  ('EIA', 'EIA_PUBLIC'),
  ('Federal Reserve Board', 'FRB_PUBLIC')
) as m(source_name, license_code)
join public.licenses l on l.code = m.license_code
where s.name = m.source_name
  and s.default_license_id is distinct from l.license_id;
