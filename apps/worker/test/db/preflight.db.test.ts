import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { resetTestDb, testDb } from "../helpers/pgDb";

const supabaseFile = (path: string): string =>
  readFileSync(new URL(`../../../../supabase/${path}`, import.meta.url), "utf8");
const migration = (name: string): string => supabaseFile(`migrations/${name}`);

const U1 = "00000000-0000-4000-8000-000000000001";
const U2 = "00000000-0000-4000-8000-000000000002";
const GONE = "00000000-0000-4000-8000-0000000000ff"; // account deleted from auth.users

async function count(sql: string): Promise<number> {
  const result = await testDb().query<{ n: number }>(`select count(*)::int as n from (${sql}) q`);
  return result.rows[0]!.n;
}

async function appliedChecks(): Promise<Map<number, string>> {
  const result = await testDb().query<{ ord: number; result: string }>(
    supabaseFile("preflight/01_applied_migrations.sql")
  );
  return new Map(result.rows.map((row) => [row.ord, row.result]));
}

async function impact(): Promise<Map<number, number>> {
  const result = await testDb().query<{ ord: number; row_count: string }>(
    supabaseFile("preflight/02_impact_0005_0007.sql")
  );
  return new Map(result.rows.map((row) => [row.ord, Number(row.row_count)]));
}

/**
 * Production state before 0005: 0001-0004 applied, then the former seed.sql
 * (reference data + sample rows, NVIDIA without CIK), real ingested data next
 * to it, and user data including duplicates and orphans. The read-only
 * preflight queries must predict exactly what 0005-0007 then delete or change.
 */
describe("preflight SQL predicts the effect of 0005-0007 on a production-like database", () => {
  let before: Map<number, string>;
  let predicted: Map<number, number>;
  let notificationsBefore0007: number;
  let after: Map<number, string>;

  beforeAll(async () => {
    await resetTestDb({ sampleData: true, migrationsUpTo: "0004" });
    const db = testDb();
    await db.exec(`
      update entities set cik = null where slug = 'nvidia';
      insert into auth.users (id) values ('${U1}'), ('${U2}');

      -- Real ingested items (old worker kept the dedupe key only in meta).
      insert into content_items (item_type, event_time, created_at, headline_generated, source_id, license_id, meta)
      select 'gdelt_link', now() - (n || ' hours')::interval, now() - (n || ' hours')::interval,
             'NVIDIA index activity (6h window): 12 mentions', s.source_id, s.default_license_id,
             jsonb_build_object('run_id', 'run-' || n, 'dedupe_key', 'gdelt:nvidia:2026-12-10T00')
      from sources s, generate_series(1, 2) n where s.name = 'GDELT';
      insert into content_items (item_type, event_time, headline_generated, source_id, license_id, meta)
      select 'macro_update', now(), 'Euro area HICP YoY updated', s.source_id, s.default_license_id,
             '{"run_id":"real","dedupe_key":"macro:ecb:2026-10-01"}'::jsonb
      from sources s where s.name = 'ECB';
      -- A real filing whose item the old worker re-dated to the poll time.
      insert into filings (accession, cik, company_name, form_type, filed_at, accepted_at, meta)
      values ('0001045810-26-000123', '0001045810', 'NVIDIA CORP', '8-K', '2026-12-01', '2026-12-01T21:05:00Z', '{"run_id":"real"}');
      insert into content_items (item_type, event_time, headline_generated, source_id, license_id, meta)
      select 'sec_filing', now(), '[Filing] NVIDIA 8-K', s.source_id, s.default_license_id,
             '{"run_id":"real","accession":"0001045810-26-000123","dedupe_key":"sec:0001045810-26-000123"}'::jsonb
      from sources s where s.name = 'SEC EDGAR';

      -- A sample observation real ingestion has since overwritten.
      update series_observations so set value_raw = '4.3', value_num = 4.3
      from series s where s.series_id = so.series_id and s.series_code = 'US_UNEMPLOYMENT_RATE' and so.obs_date = '2025-08-01';

      -- Push subscriptions: one duplicate pair, an orphan with its own duplicate, a pre-hash row.
      insert into push_subscriptions (user_id, endpoint_enc, p256dh_enc, auth_enc, enc_iv, filters, created_at) values
        ('${U1}', 'e', 'p', 'a', 'iv', '{"endpoint_hash":"h1"}', now() - interval '2 days'),
        ('${U1}', 'e', 'p', 'a', 'iv', '{"endpoint_hash":"h1"}', now() - interval '1 day'),
        ('${U2}', 'e', 'p', 'a', 'iv', '{"endpoint_hash":"h2"}', now()),
        ('${U2}', 'e', 'p', 'a', 'iv', null, now() - interval '90 days'),
        ('${GONE}', 'e', 'p', 'a', 'iv', '{"endpoint_hash":"h3"}', now() - interval '3 days'),
        ('${GONE}', 'e', 'p', 'a', 'iv', '{"endpoint_hash":"h3"}', now() - interval '2 days');
      insert into alert_rules (user_id, rule_type, rule) values
        ('${U1}', 'breaking', '{}'), ('${GONE}', 'entity', '{"slug":"nvidia"}');
      insert into notification_events (user_id, item_id, payload, status)
      select '${U1}', item_id, '{}', 'sent' from content_items
      where headline_generated = 'Euro area HICP YoY updated' and not (coalesce(meta, '{}'::jsonb) ? 'run_id');
      insert into notification_events (user_id, item_id, payload, status)
      select u, item_id, '{}', 'sent' from content_items, unnest(array['${U2}', '${GONE}']::uuid[]) u
      where meta->>'accession' = '0001045810-26-000123';
    `);

    before = await appliedChecks();
    predicted = await impact();

    await db.exec(migration("0005_integrity_indexes_and_push_keys.sql"));
    await db.exec(migration("0006_correct_ingested_data.sql"));
    notificationsBefore0007 = await count("select 1 from notification_events");
    await db.exec(migration("0007_remove_seeded_sample_data.sql"));
    after = await appliedChecks();
  }, 60_000);

  it("preflight 1 reports 0001-0004 applied and 0005-0007 pending", () => {
    expect(before.get(1)).toMatch(/^table absent/);
    expect(before.get(2)).toBe("14 / 14");
    expect(before.get(3)).toBe("(none)");
    expect(before.get(4)).toBe("present");
    expect(before.get(5)).toMatch(/^installed in /);
    expect(before.get(7)).toBe("14 / 14");
    expect(before.get(8)).toBe("32 / 32");
    expect(before.get(9)).toBe("(none)");
    expect(before.get(10)).toBe("no");
    expect(before.get(11)).toBe("no");
    expect(before.get(12)).not.toBe("NOT AVAILABLE");
    expect(before.get(13)).toBe("present");
    expect(before.get(14)).toBe("no");
    expect(before.get(15)).toBe("no");
  });

  it("preflight 1 reports 0005-0007 once they are applied", () => {
    expect(after.get(8)).toBe("26 / 32");
    expect(after.get(10)).toBe("YES - present");
    expect(after.get(11)).toBe("YES - present");
    expect(after.get(14)).toBe("YES - present");
    expect(after.get(15)).toBe("YES - present");
  });

  it("preflight 1 lists the versions in the CLI migration history when it exists", async () => {
    await testDb().exec(`
      create schema if not exists supabase_migrations;
      create table if not exists supabase_migrations.schema_migrations (version text primary key);
      insert into supabase_migrations.schema_migrations values ('0001'), ('0002'), ('0003'), ('0004') on conflict do nothing;
    `);
    expect((await appliedChecks()).get(1)).toBe("0001, 0002, 0003, 0004");
  });

  it("0005: predicted dedupe-key and push-subscription changes match", async () => {
    expect(predicted.get(1)).toBe(0); // 0002 already applied
    expect(predicted.get(10)).toBe(4);
    expect(await count("select 1 from content_items where dedupe_key is not null")).toBe(
      predicted.get(10)! - predicted.get(11)!
    );
    expect(predicted.get(11)).toBe(1);
    expect(await count("select 1 from content_items where meta ? 'dedupe_key' and dedupe_key is null")).toBe(
      predicted.get(11)
    );
    expect(predicted.get(12)).toBe(5);
    expect(predicted.get(13)).toBe(2);
    expect(await count("select 1 from ofp_archive.push_subscriptions_0005")).toBe(predicted.get(13));
    expect(predicted.get(14)).toBe(1);
    expect(await count("select 1 from ofp_archive.orphan_push_subscriptions_0005")).toBe(predicted.get(14));
    expect(predicted.get(17)).toBe(3);
    expect(await count("select 1 from push_subscriptions where p256dh_iv is null")).toBe(predicted.get(17));
  });

  it("0005: predicted orphan removals, policy drops and provenance rows match", async () => {
    expect(predicted.get(15)).toBe(1);
    expect(await count("select 1 from ofp_archive.orphan_alert_rules_0005")).toBe(predicted.get(15));
    expect(predicted.get(16)).toBe(1);
    expect(await count("select 1 from ofp_archive.orphan_notification_events_0005")).toBe(predicted.get(16));
    expect(predicted.get(18)).toBe(6);
    expect(await count("select 1 from pg_policies where schemaname = 'public' and policyname like '%\\_own' and cmd <> 'SELECT'")).toBe(0);
    expect(await count("select 1 from content_provenance")).toBe(predicted.get(19));
  });

  it("0006: predicted archives and corrections match", async () => {
    expect(predicted.get(20)).toBe(1);
    expect(await count("select 1 from ofp_archive.series_0006")).toBe(predicted.get(20));
    expect(predicted.get(21)).toBeGreaterThan(0);
    expect(predicted.get(22)).toBe(0);
    expect(await count("select 1 from ofp_archive.series_observations_0006")).toBe(
      predicted.get(21)! + predicted.get(23)!
    );
    expect(predicted.get(24)).toBe(2); // the sample filing item and the re-dated real one
    expect(await count("select 1 from ofp_archive.content_item_event_time_0006")).toBe(predicted.get(24));
    expect(
      await count(
        "select 1 from content_items where meta->>'accession' = '0001045810-26-000123' and event_time = '2026-12-01T21:05:00Z'"
      )
    ).toBe(1);
    expect(predicted.get(25)).toBe(1);
    expect(await count("select 1 from entities where slug = 'nvidia' and cik = '0001045810'")).toBe(1);
  });

  it("0007: predicted sample removals match, and real rows are kept", async () => {
    expect(predicted.get(30)).toBe(9);
    expect(await count("select 1 from ofp_archive.content_items_0007")).toBe(predicted.get(30));
    expect(predicted.get(31)).toBe(1);
    expect(notificationsBefore0007 - (await count("select 1 from notification_events"))).toBe(predicted.get(31));
    expect(predicted.get(32)).toBe(1);
    expect(await count("select 1 from ofp_archive.filings_0007")).toBe(predicted.get(32));
    expect(predicted.get(33)).toBeGreaterThan(20);
    expect(await count("select 1 from ofp_archive.series_observations_0007")).toBe(predicted.get(33));
    expect(predicted.get(34)).toBe(1);
    expect(await count("select 1 from series_observations")).toBe(predicted.get(34));
    expect(await count("select 1 from content_items where meta ? 'run_id'")).toBe(4);
    expect(await count("select 1 from notification_events where user_id = '" + U2 + "'")).toBe(1);
  });
});

describe("preflight 2 detects GDELT rows 0002 has not migrated", () => {
  beforeAll(async () => {
    await resetTestDb({ seed: true, migrationsUpTo: "0004" });
  });

  it("counts a legacy row until 0002 runs", async () => {
    await testDb().exec(`
      insert into content_items (item_type, event_time, headline_generated, external_url, source_id, license_id)
      select 'gdelt_link', now(), 'NVIDIA mentions spike (6h window): 84 mentions', 'https://www.gdeltproject.org/',
             s.source_id, s.default_license_id
      from sources s where s.name = 'GDELT';
    `);
    expect((await impact()).get(1)).toBe(1);
    await testDb().exec(migration("0002_migrate_gdelt_feed_items.sql"));
    expect((await impact()).get(1)).toBe(0);
  });
});
