import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { createMockEnv } from "../helpers/mockEnv";
import { resetTestDb, testDb } from "../helpers/pgDb";
import type { Env } from "../../src/types";

vi.mock("pg", async () => (await import("../helpers/pgDb")).pgModuleMock());

/*
 * Behavioural compliance gates, evaluated against the real schema, RLS
 * policies, reference seed and sample data (not by grepping source code).
 */
function env(): Env {
  return createMockEnv({ DATABASE_URL: "postgres://pglite/compliance", ALLOW_MEMORY_READ_FALLBACK: undefined });
}

async function get(path: string): Promise<any> {
  const response = await worker.fetch(new Request(`http://localhost${path}`), env());
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: any }).data;
}

describe("compliance gates against the real schema", () => {
  beforeAll(async () => {
    await resetTestDb({ sampleData: true });
    // A conditional-license item that must never be served publicly.
    await testDb().exec(`
      insert into content_items (item_type, event_time, headline_generated, source_id, license_id, is_breaking, region)
      select 'macro_update', now(), 'CONDITIONAL ITEM', s.source_id, l.license_id, true, 'GLOBAL'
      from sources s join licenses l on l.code = 'EUROSTAT_CONDITIONAL' where s.name = 'Eurostat';
    `);
  });

  it("Gate F: FRED is registered only as a disallowed license and never as a data source", async () => {
    const fred = await testDb().query<{ commercial_status: string }>("select commercial_status from licenses where code like 'FRED%'");
    expect(fred.rows.map((row) => row.commercial_status)).toEqual(["disallowed"]);
    const sources = await testDb().query("select 1 from sources where upper(name) like '%FRED%'");
    expect(sources.rows).toHaveLength(0);
  });

  it("allow-only exposure: public feed/legal never return conditional or disallowed items", async () => {
    for (const tab of ["latest", "filings", "macro"]) {
      const data = await get(`/api/feed?tab=${tab}`);
      expect(data.items.every((item: any) => item.license.commercial_status === "allowed")).toBe(true);
      expect(data.items.some((item: any) => item.headline === "CONDITIONAL ITEM")).toBe(false);
    }
    const cards = (await get("/api/indicators/key")).cards;
    expect(cards.every((card: any) => card.license.commercial_status === "allowed")).toBe(true);
  });

  it("/api/legal lists the license of each active source and no retired one (migration 0009 repairs drift)", async () => {
    const expected = ["BEA_PUBLIC", "BLS_PUBLIC", "ECB_STATS", "EIA_PUBLIC", "FRB_PUBLIC", "SEC_EDGAR"];
    const codes = async () => ((await get("/api/legal")).licenses as Array<{ code: string }>).map((license) => license.code);
    expect(await codes()).toEqual(expected);

    // Production drift: these sources pointed at the GDELT license.
    await testDb().exec(`
      update sources set default_license_id = (select license_id from licenses where code = 'GDELT')
      where name in ('BEA', 'BLS', 'EIA', 'Federal Reserve Board');
    `);
    expect(await codes()).toEqual(["ECB_STATS", "GDELT", "SEC_EDGAR"]);

    await testDb().exec(readFileSync(new URL("../../../../supabase/migrations/0009_source_default_licenses.sql", import.meta.url), "utf8"));
    expect(await codes()).toEqual(expected);
  });

  it("retired item types (GDELT news index, quarantine analysis) are never served", async () => {
    const stored = await testDb().query<{ n: number }>("select count(*)::int as n from content_items where item_type = 'gdelt_link'");
    expect(stored.rows[0]!.n).toBeGreaterThan(0);
    for (const tab of ["latest", "filings", "macro"]) {
      const data = await get(`/api/feed?tab=${tab}`);
      expect(data.items.every((item: any) => ["sec_filing", "macro_update", "fact_flash"].includes(item.item_type))).toBe(true);
    }
    const entity = await get("/api/entity/nvidia");
    expect(entity.items.every((item: any) => item.item_type !== "gdelt_link")).toBe(true);
  });

  it("Gate D: raw-locked ECB values are served exactly as stored, separate from derived values", async () => {
    const raw = await get("/api/series/EU_HICP_RAW?mode=raw");
    expect(raw.raw_locked).toBe(true);
    const stored = await testDb().query<{ obs_date: string; value_raw: string }>(
      "select so.obs_date::text as obs_date, so.value_raw from series_observations so join series s using (series_id) where s.series_code = 'EU_HICP_RAW' order by 1"
    );
    expect(raw.observations.map((obs: any) => [obs.obs_date, obs.value_raw])).toEqual(stored.rows.map((row) => [row.obs_date, row.value_raw]));
    const derived = await worker.fetch(new Request("http://localhost/api/series/EU_HICP_RAW?mode=derived"), env());
    expect(derived.status).toBe(404);
  });

  it("RLS: the anonymous API role cannot read user-owned tables", async () => {
    const db = testDb();
    await db.exec("set role anon;");
    try {
      for (const table of ["push_subscriptions", "alert_rules", "notification_events", "policy_snapshots"]) {
        const rows = await db.query(`select * from ${table}`).catch(() => ({ rows: [] }));
        expect(rows.rows).toHaveLength(0);
      }
      const conditional = await db.query("select 1 from content_items where headline_generated = 'CONDITIONAL ITEM'");
      expect(conditional.rows).toHaveLength(0);
    } finally {
      await db.exec("reset role;");
    }
  });
});
