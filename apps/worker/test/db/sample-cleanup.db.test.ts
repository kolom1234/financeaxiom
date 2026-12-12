import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { createMockEnv } from "../helpers/mockEnv";
import { resetTestDb, testDb } from "../helpers/pgDb";

vi.mock("pg", async () => (await import("../helpers/pgDb")).pgModuleMock());

const migration = (name: string): string =>
  readFileSync(new URL(`../../../../supabase/migrations/${name}`, import.meta.url), "utf8");

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const result = await testDb().query<{ n: number }>(`select count(*)::int as n from (${sql}) q`, params);
  return result.rows[0]!.n;
}

/**
 * Production was seeded with the former sample rows (now supabase/sample_data.sql)
 * and real ingestion has since added data next to them. 0006/0007 must remove
 * exactly the sample rows, archive them, and keep everything real.
 */
describe("removal of seeded sample data (0006 + 0007) against a production-like database", () => {
  beforeAll(async () => {
    // Migrations are applied first, then seed + sample data, like the shared DB.
    await resetTestDb({ sampleData: true });
    const db = testDb();
    // A real ingested item that shares a sample headline (carries a run_id).
    await db.exec(`
      insert into content_items (item_type, event_time, headline_generated, source_id, license_id, is_breaking, region, meta, dedupe_key)
      select 'macro_update', now(), 'Euro area HICP YoY updated', s.source_id, s.default_license_id, false, 'EU',
             '{"series":"EU_HICP_YOY","run_id":"real-run"}'::jsonb, 'macro:ecb:2026-10-01'
      from sources s where s.name = 'ECB';
    `);
    // A sample observation already overwritten by real ingestion.
    await db.exec(`
      update series_observations so set value_raw = '4.3', value_num = 4.3
      from series s where s.series_id = so.series_id and s.series_code = 'US_UNEMPLOYMENT_RATE' and so.obs_date = '2025-08-01';
    `);

    await db.exec(migration("0006_correct_ingested_data.sql"));
    await db.exec(migration("0007_remove_seeded_sample_data.sql"));
  });

  it("removes sample content items and the fabricated filing, keeping real items", async () => {
    expect(await count("select 1 from content_items where not (coalesce(meta, '{}'::jsonb) ? 'run_id')")).toBe(0);
    expect(await count("select 1 from content_items where headline_generated = 'Euro area HICP YoY updated'")).toBe(1);
    expect(await count("select 1 from filings where accession = '0001045810-26-000010'")).toBe(0);
    expect(await count("select 1 from ofp_archive.content_items_0007")).toBe(9);
    expect(await count("select 1 from ofp_archive.filings_0007")).toBe(1);
  });

  it("removes sample observations but keeps values real ingestion overwrote", async () => {
    const remaining = await testDb().query<{ code: string; obs_date: string; value_raw: string }>(
      `select s.series_code as code, so.obs_date::text as obs_date, so.value_raw
       from series_observations so join series s using (series_id) order by 1, 2`
    );
    expect(remaining.rows).toEqual([{ code: "US_UNEMPLOYMENT_RATE", obs_date: "2025-08-01", value_raw: "4.3" }]);
    expect(await count("select 1 from ofp_archive.series_observations_0007")).toBeGreaterThan(20);
  });

  it("removes the US_GDP_QOQ derived series whatever its origin (archived first)", async () => {
    expect(await count("select 1 from series where series_code = 'US_GDP_QOQ'")).toBe(0);
    expect(await count("select 1 from ofp_archive.series_0006 where series_code = 'US_GDP_QOQ'")).toBe(1);
    expect(await count("select 1 from ofp_archive.series_observations_0006")).toBeGreaterThan(0);
  });

  it("no longer serves sample figures as indicators", async () => {
    const env = createMockEnv({ DATABASE_URL: "postgres://pglite/cleanup", ALLOW_MEMORY_READ_FALLBACK: undefined });
    const response = await worker.fetch(new Request("http://localhost/api/indicators/key"), env);
    const cards = ((await response.json()) as { data: { cards: Array<{ series_code: string; period: string }> } }).data.cards;
    expect(cards.map((card) => card.series_code)).toEqual(["US_UNEMPLOYMENT_RATE"]);
  });

  it("is idempotent: re-running archives nothing twice", async () => {
    const before = await count("select 1 from ofp_archive.series_observations_0007");
    await testDb().exec(migration("0006_correct_ingested_data.sql"));
    await testDb().exec(migration("0007_remove_seeded_sample_data.sql"));
    expect(await count("select 1 from ofp_archive.series_observations_0007")).toBe(before);
    expect(await count("select 1 from ofp_archive.content_items_0007")).toBe(9);
  });

  it("keeps the archive unreachable for the API roles", async () => {
    const db = testDb();
    await db.exec("set role anon;");
    try {
      await expect(db.query("select * from ofp_archive.content_items_0007")).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec("reset role;");
    }
  });
});
