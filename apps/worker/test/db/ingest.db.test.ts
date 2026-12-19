import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { handleIngestJob } from "../../src/ingest/queue";
import { createMockEnv } from "../helpers/mockEnv";
import { resetTestDb, testDb } from "../helpers/pgDb";
import type { Env, IngestQueueMessage } from "../../src/types";

vi.mock("pg", async () => (await import("../helpers/pgDb")).pgModuleMock());

const secLimiter = {
  idFromName: (name: string) => ({ toString: () => name }),
  get: () => ({ fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }) })
} as unknown as Env["SEC_LIMITER_DO"];

function env(overrides: Partial<Env> = {}): Env {
  return createMockEnv({ DATABASE_URL: "postgres://pglite/test", SEC_LIMITER_DO: secLimiter, ...overrides });
}

function macro(source: string): IngestQueueMessage {
  return { job: "INGEST_MACRO", run_id: `run-${source}`, params: { source } };
}

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
function mockUpstream(routes: Record<string, Route>): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!key) {
      throw new Error(`Unexpected upstream call: ${url}`);
    }
    return routes[key]!(url, init);
  });
}

async function observations(code: string): Promise<Array<{ obs_date: string; value_num: number; value_raw: string }>> {
  const result = await testDb().query<{ obs_date: string; value_num: number; value_raw: string }>(
    `select so.obs_date::text as obs_date, so.value_num, so.value_raw
     from series_observations so join series s on s.series_id = so.series_id
     where s.series_code = $1 order by so.obs_date`,
    [code]
  );
  return result.rows;
}

/** Monthly BLS rows (newest first, like the API) with October 2025 unpublished. */
function blsRows(valueFor: (year: number, month: number) => number): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let year = 2024; year <= 2026; year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      if (year === 2026 && month > 9) {
        continue;
      }
      const missing = year === 2025 && month === 10;
      rows.push({
        year: String(year),
        period: `M${String(month).padStart(2, "0")}`,
        value: missing ? "-" : valueFor(year, month).toFixed(3),
        footnotes: missing ? [{ code: "X", text: "Data unavailable due to the 2025 lapse in appropriations" }] : [{}]
      });
    }
  }
  rows.push({ year: "2025", period: "M13", value: "999.000" }); // annual average must be ignored
  return rows.reverse();
}

describe("ingestion against real Postgres", () => {
  beforeAll(async () => {
    await resetTestDb({ seed: true });
  });
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("BLS: one POST for all series, NSA CPI, YoY matched by date across the missing October 2025", async () => {
    const cpi = (year: number, month: number) => 300 + (year - 2024) * 12 + month;
    const spy = mockUpstream({
      "https://api.bls.gov/": () =>
        Response.json({
          status: "REQUEST_SUCCEEDED",
          Results: {
            series: [
              { seriesID: "CUUR0000SA0", data: blsRows(cpi) },
              { seriesID: "LNS14000000", data: blsRows(() => 4.1) },
              { seriesID: "CES0000000001", data: blsRows((y, m) => 158000 + m) },
              { seriesID: "CES0500000003", data: blsRows(() => 35.5) }
            ]
          }
        })
    });

    await handleIngestJob(macro("BLS"), env({ BLS_API_KEY: "test-key" }));

    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0]!;
    expect(String(url)).toBe("https://api.bls.gov/publicAPI/v2/timeseries/data/");
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.seriesid).toEqual(["CUUR0000SA0", "LNS14000000", "CES0000000001", "CES0500000003"]);
    expect(body.registrationkey).toBe("test-key");

    const yoy = await observations("US_CPI_YOY");
    const byDate = new Map(yoy.map((row) => [row.obs_date, row.value_num]));
    // Sep 2026 vs Sep 2025 (an index-based shift would compare against Aug 2025).
    expect(byDate.get("2026-09-01")).toBe(Number((((cpi(2026, 9) - cpi(2025, 9)) / cpi(2025, 9)) * 100).toFixed(1)));
    // No base value for Oct 2025, so neither Oct 2025 itself nor (later) Oct 2026 can be computed.
    expect(byDate.has("2025-10-01")).toBe(false);
    expect(byDate.get("2025-11-01")).toBe(Number((((cpi(2025, 11) - cpi(2024, 11)) / cpi(2024, 11)) * 100).toFixed(1)));
    expect((await observations("US_UNEMPLOYMENT_RATE")).every((row) => row.value_raw === "4.100")).toBe(true);
  });

  it("BLS: replaces CPI YoY values the previous worker computed with another method, and prunes nothing in steady state", async () => {
    const cpi = (year: number, month: number) => 300 + (year - 2024) * 12 + month;
    const bls = () =>
      mockUpstream({
        "https://api.bls.gov/": () =>
          Response.json({
            status: "REQUEST_SUCCEEDED",
            Results: {
              series: [
                { seriesID: "CUUR0000SA0", data: blsRows(cpi) },
                { seriesID: "LNS14000000", data: blsRows(() => 4.1) },
                { seriesID: "CES0000000001", data: blsRows((y, m) => 158000 + m) },
                { seriesID: "CES0500000003", data: blsRows(() => 35.5) }
              ]
            }
          })
      });
    const setObservation = (date: string, value: string) =>
      testDb().query(
        `insert into series_observations (series_id, obs_date, value_raw, value_num)
         select series_id, $1::date, $2::text, $2::text::numeric from series where series_code = 'US_CPI_YOY' and is_derived
         on conflict (series_id, obs_date) do update set value_raw = excluded.value_raw, value_num = excluded.value_num`,
        [date, value]
      );
    const expectedSep2026 = Number((((cpi(2026, 9) - cpi(2025, 9)) / cpi(2025, 9)) * 100).toFixed(1));

    bls();
    await handleIngestJob(macro("BLS"), env());
    vi.restoreAllMocks();

    // The previous worker's BLS run (between 0006 and the deploy): its own method, position-based values.
    await testDb().query(
      `update series set derivation = '{"method":"yoy_from_bls_cpi_raw"}' where series_code = 'US_CPI_YOY' and is_derived`
    );
    await setObservation("2026-09-01", "9.9");
    await setObservation("2025-10-01", "7.7"); // a date the date-matched YoY cannot compute
    bls();
    await handleIngestJob(macro("BLS"), env());
    vi.restoreAllMocks();

    let byDate = new Map((await observations("US_CPI_YOY")).map((row) => [row.obs_date, row.value_num]));
    expect(byDate.get("2026-09-01")).toBe(expectedSep2026);
    expect(byDate.has("2025-10-01")).toBe(false);
    const method = await testDb().query<{ method: string }>(
      `select derivation->>'method' as method from series where series_code = 'US_CPI_YOY' and is_derived`
    );
    expect(method.rows[0]!.method).toBe("yoy_date_matched");

    // Same method: older history outside this run's window is kept.
    await setObservation("2023-06-01", "3.0");
    bls();
    await handleIngestJob(macro("BLS"), env());
    byDate = new Map((await observations("US_CPI_YOY")).map((row) => [row.obs_date, row.value_num]));
    expect(byDate.get("2023-06-01")).toBe(3);
    expect(byDate.get("2026-09-01")).toBe(expectedSep2026);
  });

  it("BLS: a non-success status fails the job instead of reporting success", async () => {
    mockUpstream({ "https://api.bls.gov/": () => Response.json({ status: "REQUEST_NOT_PROCESSED", message: ["daily threshold reached"] }) });
    await expect(handleIngestJob(macro("BLS"), env())).rejects.toThrow(/REQUEST_NOT_PROCESSED/);
  });

  it("queue: a failing job is retried with backoff (not acked), an unsupported message is dropped", async () => {
    mockUpstream({ "https://api.bls.gov/": () => new Response("upstream down", { status: 503 }) });
    const outcomes: string[] = [];
    const delays: number[] = [];
    await worker.queue(
      {
        queue: "ofp-ingest",
        messages: [
          { body: macro("BLS"), attempts: 2, ack: () => outcomes.push("ack"), retry: (opts: { delaySeconds: number }) => (outcomes.push("retry"), delays.push(opts.delaySeconds)) },
          { body: { job: "NOPE" }, attempts: 1, ack: () => outcomes.push("ack"), retry: () => outcomes.push("retry") }
        ]
      } as any,
      env()
    );
    expect(outcomes).toEqual(["retry", "ack"]);
    expect(delays).toEqual([60]);
  });

  it("queue: stale SEC messages and messages of removed jobs (GDELT) are acknowledged without running; macro jobs still run", async () => {
    mockUpstream({ "https://api.bls.gov/": () => new Response("upstream down", { status: 503 }) });
    const outcomes: string[] = [];
    const stale = new Date(Date.now() - 20 * 60_000);
    const message = (body: unknown, timestamp: Date) => ({
      body,
      timestamp,
      attempts: 1,
      ack: () => outcomes.push(`ack:${(body as { job: string }).job}`),
      retry: () => outcomes.push(`retry:${(body as { job: string }).job}`)
    });
    await worker.queue(
      {
        queue: "ofp-ingest",
        messages: [
          message({ job: "INGEST_SEC", run_id: "old-sec", params: { cik: "0001045810" } }, stale),
          message({ job: "INGEST_GDELT", run_id: "old-gdelt", params: {} }, stale),
          message(macro("BLS"), stale)
        ]
      } as any,
      env()
    );
    // No SEC or GDELT upstream call was made (mockUpstream throws on unexpected hosts, which would be a retry).
    expect(outcomes).toEqual(["ack:INGEST_SEC", "ack:INGEST_GDELT", "retry:INGEST_MACRO"]);
  });

  it("queue: failures the next run covers (SEC) or that are not transient (BLS quota) are acknowledged, not retried", async () => {
    mockUpstream({
      "https://data.sec.gov/submissions/": () => new Response("unavailable", { status: 500 }),
      "https://api.bls.gov/": () => Response.json({ status: "REQUEST_NOT_PROCESSED", message: ["daily threshold reached"] })
    });
    const outcomes: string[] = [];
    const message = (body: { job: string }) => ({
      body,
      attempts: 1,
      ack: () => outcomes.push(`ack:${body.job}`),
      retry: () => outcomes.push(`retry:${body.job}`)
    });
    await worker.queue(
      {
        queue: "ofp-ingest",
        messages: [message({ job: "INGEST_SEC", run_id: "sec-down", params: { cik: "0001045810" } } as never), message(macro("BLS"))]
      } as any,
      env()
    );
    expect(outcomes).toEqual(["ack:INGEST_SEC", "ack:INGEST_MACRO"]);
  });

  it("BEA: stores Table 1.1.1 growth rates as published, and skips explicitly without a key", async () => {
    await expect(handleIngestJob(macro("BEA"), env())).resolves.toEqual([expect.objectContaining({ status: "skipped" })]);

    const spy = mockUpstream({
      "https://apps.bea.gov/": () =>
        Response.json({
          BEAAPI: {
            Results: {
              Data: [
                { LineNumber: "1", TimePeriod: "2026Q1", DataValue: "1.4" },
                { LineNumber: "1", TimePeriod: "2026Q2", DataValue: "3.0" },
                { LineNumber: "2", TimePeriod: "2026Q2", DataValue: "2.5" }
              ]
            }
          }
        })
    });
    await handleIngestJob(macro("BEA"), env({ BEA_API_KEY: "bea-key" }));
    expect(String(spy.mock.calls[0]![0])).toContain("method=GetData");
    expect(String(spy.mock.calls[0]![0])).toContain("TableName=T10101");
    expect(await observations("US_REAL_GDP_GROWTH_SAAR")).toEqual([
      { obs_date: "2026-01-01", value_num: 1.4, value_raw: "1.4" },
      { obs_date: "2026-04-01", value_num: 3, value_raw: "3.0" }
    ]);
  });

  it("FRB: stores the H.15 rates and one macro_update item per period (no longer a fact_flash), without rewriting it", async () => {
    const html = `<table>
      <tr><th id="col1" class="colhead">2026<br>Dec<br>16</th><th id="col2" class="colhead">2026<br>Dec<br>17</th></tr>
      <tr><th id="r1">Federal funds (effective)</th><td headers="r1 col1">&nbsp;4.14&nbsp;</td><td headers="r1 col2">&nbsp;4.13&nbsp;</td></tr>
      <tr><th id="r2"> 10-year </th><td headers="r2 col1">&nbsp;4.98&nbsp;</td><td headers="r2 col2">&nbsp;4.99&nbsp;</td></tr>
    </table>`;
    mockUpstream({ "https://www.federalreserve.gov/": () => new Response(html) });
    await handleIngestJob(macro("FRB"), env());
    const item = async () =>
      (
        await testDb().query<{ item_type: string; is_breaking: boolean; summary: string; v: string; n: number }>(
          `select item_type, is_breaking, summary_generated as summary, xmin::text as v, count(*) over ()::int as n
           from content_items where dedupe_key = 'macro:frb:2026-12-17'`
        )
      ).rows;
    const [first] = await item();
    expect(first).toMatchObject({ item_type: "macro_update", is_breaking: false, n: 1 });
    expect(first!.summary).toContain("Fed funds 4.13%");
    expect((await observations("US_TREASURY_10Y")).map((row) => row.value_raw)).toEqual(["4.98", "4.99"]);

    await handleIngestJob({ ...macro("FRB"), run_id: "run-FRB-2" }, env());
    const [second] = await item();
    expect(second!.v).toBe(first!.v);
  });

  it("ECB: applies official revisions, keeps the previous value in the revision log, and recomputes derived YoY", async () => {
    const csv = (overrides: Record<string, string> = {}) => {
      const lines = ["KEY,FREQ,REF_AREA,ADJUSTMENT,ICP_ITEM,DATA_PROVIDER,ICP_SUFFIX,TIME_PERIOD,OBS_VALUE"];
      for (let month = 1; month <= 12; month += 1) {
        for (const year of [2025, 2026]) {
          const period = `${year}-${String(month).padStart(2, "0")}`;
          if (year === 2026 && month > 9) {
            continue;
          }
          lines.push(`HICP.M.U2.N.000000.4D0.INX,M,U2,N,000000,4D0,INX,${period},${overrides[period] ?? (year === 2025 ? "120.00" : "123.00")}`);
        }
      }
      return lines.join("\n");
    };

    const ecbSpy = mockUpstream({ "https://data-api.ecb.europa.eu/": () => new Response(csv()) });
    await handleIngestJob(macro("ECB"), env());
    // The ICP dataflow series (2015 = 100) ends in 2025-12; 2026 data is in the HICP dataflow (2025 = 100).
    expect(String(ecbSpy.mock.calls[0]![0])).toContain("/service/data/HICP/M.U2.N.000000.4D0.INX?");
    expect((await observations("EU_HICP_RAW")).find((row) => row.obs_date === "2026-09-01")?.value_raw).toBe("123.00");
    expect((await observations("EU_HICP_YOY")).find((row) => row.obs_date === "2026-09-01")?.value_num).toBe(2.5);

    vi.restoreAllMocks();
    mockUpstream({ "https://data-api.ecb.europa.eu/": () => new Response(csv({ "2026-09": "123.60" })) });
    const [result] = await handleIngestJob(macro("ECB"), env());
    expect(result?.revisions).toBe(1);
    expect((await observations("EU_HICP_RAW")).find((row) => row.obs_date === "2026-09-01")?.value_raw).toBe("123.60");
    expect((await observations("EU_HICP_YOY")).find((row) => row.obs_date === "2026-09-01")?.value_num).toBe(3);
    const revisions = await testDb().query<{ previous_value_raw: string; new_value_raw: string }>(
      "select previous_value_raw, new_value_raw from series_observation_revisions"
    );
    expect(revisions.rows).toEqual([{ previous_value_raw: "123.00", new_value_raw: "123.60" }]);
  });

  it("SEC: reconciles recent filings with their acceptance time, links the issuer, and leaves unchanged rows untouched", async () => {
    const now = Date.now();
    const iso = (offsetHours: number) => new Date(now - offsetHours * 3_600_000).toISOString();
    const submissions = {
      name: "NVIDIA CORP",
      filings: {
        recent: {
          accessionNumber: ["0001045810-26-000101", "0001045810-26-000100", "0001045810-26-000099"],
          form: ["4", "8-K", "10-Q"],
          filingDate: [iso(1).slice(0, 10), iso(5).slice(0, 10), iso(24 * 10).slice(0, 10)],
          acceptanceDateTime: [iso(1), iso(5), iso(24 * 10)],
          primaryDocument: ["xslF345X05/form4.xml", "nvda-8k.htm", "nvda-10q.htm"]
        }
      }
    };
    const spy = mockUpstream({ "https://data.sec.gov/submissions/": () => Response.json(submissions) });
    const job: IngestQueueMessage = { job: "INGEST_SEC", run_id: "run-sec", params: { cik: "0001045810" } };
    await handleIngestJob(job, env());
    const versions = async () =>
      (
        await testDb().query<{ v: string }>(
          `select string_agg(x, ',' order by x) as v from (
             select 'c:' || (meta->>'accession') || ':' || xmin::text as x from content_items where item_type = 'sec_filing'
             union all select 'f:' || accession || ':' || xmin::text from filings
             union all select 'e:' || slug || ':' || xmin::text from entities where slug = 'nvidia') t`
        )
      ).rows[0]!.v;
    const afterFirstPoll = await versions();
    await handleIngestJob({ ...job, run_id: "run-sec-2" }, env()); // second poll must not re-date, duplicate or rewrite
    expect(await versions()).toBe(afterFirstPoll);

    expect((spy.mock.calls[0]![1] as RequestInit & { headers: Record<string, string> }).headers["user-agent"]).toMatch(/@/);
    const items = await testDb().query<{ accession: string; event_time: Date; is_breaking: boolean; linked: string[] }>(
      `select ci.meta->>'accession' as accession, ci.event_time, ci.is_breaking,
              array(select e.slug from content_item_entities cie join entities e on e.entity_id = cie.entity_id where cie.item_id = ci.item_id order by e.slug) as linked
       from content_items ci where ci.item_type = 'sec_filing' order by ci.event_time desc`
    );
    expect(items.rows.map((row) => [row.accession, row.event_time.toISOString(), row.is_breaking, row.linked])).toEqual([
      ["0001045810-26-000101", iso(1), false, ["nvidia", "sec"]],
      ["0001045810-26-000100", iso(5), false, ["nvidia", "sec"]],
      ["0001045810-26-000099", iso(240), false, ["nvidia", "sec"]]
    ]);
  });

  it("SEC: repairs items the previous worker re-dated or inserted between migration 0005 and the deploy", async () => {
    const now = Date.now();
    const iso = (offsetHours: number) => new Date(now - offsetHours * 3_600_000).toISOString();
    const submissions = (accessions: string[]) => ({
      name: "NVIDIA CORP",
      filings: {
        recent: {
          accessionNumber: accessions,
          form: accessions.map(() => "8-K"),
          filingDate: accessions.map((_, i) => iso(2 + i * 3).slice(0, 10)),
          acceptanceDateTime: accessions.map((_, i) => iso(2 + i * 3)),
          primaryDocument: accessions.map((_, i) => `nvda-8k-${i}.htm`)
        }
      }
    });
    const job: IngestQueueMessage = { job: "INGEST_SEC", run_id: "run-sec-heal", params: { cik: "0001045810" } };
    mockUpstream({ "https://data.sec.gov/submissions/": () => Response.json(submissions(["0001045810-26-000110"])) });
    await handleIngestJob(job, env());
    vi.restoreAllMocks();

    // The previous worker re-dated the known filing to its poll time ...
    await testDb().query(`update content_items set event_time = now() where meta->>'accession' = '0001045810-26-000110'`);
    // ... and inserted a newer one with its own SQL (dedupe key only in meta; the 0005 trigger fills the column).
    await testDb().query(
      `insert into content_items (item_type, event_time, headline_generated, source_id, license_id, is_breaking, region, meta)
       select 'sec_filing', now(), '[Filing] NVIDIA 8-K filed', s.source_id, s.default_license_id, true, 'US',
              '{"accession":"0001045810-26-000111","run_id":"old-worker","dedupe_key":"sec:0001045810-26-000111"}'::jsonb
       from sources s where s.name = 'SEC EDGAR'`
    );

    mockUpstream({
      "https://data.sec.gov/submissions/": () =>
        Response.json(submissions(["0001045810-26-000111", "0001045810-26-000110"]))
    });
    await handleIngestJob(job, env());

    const items = await testDb().query<{ accession: string; event_time: Date; n: number }>(
      `select meta->>'accession' as accession, max(event_time) as event_time, count(*)::int as n
       from content_items where meta->>'accession' in ('0001045810-26-000110', '0001045810-26-000111')
       group by 1 order by 1`
    );
    expect(items.rows.map((row) => [row.accession, row.event_time.toISOString(), row.n])).toEqual([
      ["0001045810-26-000110", iso(5), 1],
      ["0001045810-26-000111", iso(2), 1]
    ]);
  });
});
