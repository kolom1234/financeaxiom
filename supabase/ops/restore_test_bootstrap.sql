-- THROWAWAY RESTORE TEST ONLY. Never run this against a Supabase project.
-- Prepares an empty plain Postgres (e.g. the postgres:17 Docker image) with the
-- few objects a Supabase project provides that schema public refers to: the API
-- roles, auth.users, auth.uid() and the extensions schema. A backup of schema
-- public (pg_dump --schema=public) can then be restored into it and compared
-- with supabase/ops/row_counts.sql.
do $$
begin
  if exists (select 1 from pg_namespace where nspname in ('storage', 'realtime', 'supabase_migrations', 'vault')) then
    raise exception 'This looks like a Supabase database. restore_test_bootstrap.sql is for a throwaway Postgres only.';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end
$$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid() returns uuid
language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
