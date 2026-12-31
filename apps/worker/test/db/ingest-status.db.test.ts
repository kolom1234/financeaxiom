import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { handleIngestJob } from "../../src/ingest/queue";
import { CRON } from "../../src/ingest/schedule";
import { evaluateIngestHealth } from "../../src/services/ingestStatus";
import { createMockEnv } from "../helpers/mockEnv";
import { resetTestDb, setDbConnectFailure, testDb } from "../helpers/pgDb";
import type { Env, IngestQueueMessage } from "../../src/types";

vi.mock("pg", async () => (await import("../helpers/pgDb")).pgModuleMock());

const secLimiter = {
  idFromName: (name: string) => ({ toString: () => name }),
  get: () => ({ fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }) })
} as unknown as Env["SEC_LIMITER_DO"];

const env = (): Env => createMockEnv({ DATABASE_URL: "postgres://pglite/test", SEC_LIMITER_DO: secLimiter, ALLOW_MEMORY_READ_FALLBACK: undefined });
const eia: IngestQueueMessage = { job: "INGEST_MACRO", run_id: "run-eia", params: { source: "EIA" } };
const nvidia: IngestQueueMessage = { job: "INGEST_SEC", run_id: "run-sec", params: { cik: "0001045810" } };

function upstream(respond: (url: string) => Response): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => respond(String(input)));
}

async function runQueued(body: IngestQueueMessage): Promise<string> {
  let outcome = "";
  await worker.queue(
    { queue: "ofp-ingest", messages: [{ body, attempts: 1, ack: () => (outcome = "ack"), retry: () => (outcome = "retry") }] } as any,
    env()
  );
  return outcome;
}

async function statusOf(job: string): Promise<{ succeeded: boolean } | null> {
  const result = await testDb().query<{ succeeded: boolean }>("select last_success_at is not null as succeeded from ingest_status where job = $1", [job]);
  return result.rows[0] ?? null;
}

async function health(): Promise<{ status: number; body: any }> {
  const response = await worker.fetch(new Request("http://localhost/api/health"), env());
  return { status: response.status, body: await response.json() };
}

const migration = readFileSync(new URL("../../../../supabase/migrations/0010_ingest_status.sql", import.meta.url), "utf8");
const eiaRows = (count: number) => Response.json({ response: { data: [{ period: "2026-12-11", value: "430000" }, { period: "2026-12-04", value: "431000" }].slice(0, count) } });
const submissions = {
  name: "NVIDIA CORP",
  filings: {
    recent: {
      accessionNumber: ["0001045810-26-000101"],
      form: ["8-K"],
      filingDate: ["2026-12-01"],
      acceptanceDateTime: ["2026-12-01T21:00:00.000Z"],
      primaryDocument: ["nvda-8k.htm"]
    }
  }
};

describe("ingest status and /api/health", () => {
  beforeAll(async () => {
    await resetTestDb({ seed: true });
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    setDbConnectFailure(false);
    await testDb().exec("delete from ingest_status");
  });

  it("records a success, and keeps its time when later runs fail (EIA HTTP 403)", async () => {
    upstream(() => eiaRows(2));
    await handleIngestJob(eia, env());
    const at = async () => (await testDb().query<{ t: string }>("select last_success_at::text as t from ingest_status where job = 'MACRO:EIA'")).rows[0]!.t;
    const first = await at();
    expect(first).toBeTruthy();

    vi.restoreAllMocks();
    upstream(() => new Response("Access Denied", { status: 403 }));
    expect(await runQueued(eia)).toBe("ack");
    expect(await at()).toBe(first);
  });

  it("EIA requests say who is asking: a name with the site URL (EIA refuses anonymous clients)", async () => {
    upstream(() => eiaRows(2));
    await handleIngestJob(eia, env());
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/api\.eia\.gov\//);
    expect(new Headers(init?.headers).get("user-agent")).toMatch(/^[\w./-]+ \(\+https:\/\/financeaxiom\.com\)$/);
  });

  it("an empty answer is not a success", async () => {
    upstream(() => eiaRows(0));
    await handleIngestJob(eia, env());
    expect(await statusOf("MACRO:EIA")).toEqual({ succeeded: false });
  });

  it("SEC: a poll without new filings is a success; a failed first run registers the job", async () => {
    upstream(() => new Response("too many", { status: 429 }));
    expect(await runQueued(nvidia)).toBe("ack");
    expect(await statusOf("SEC:nvidia")).toEqual({ succeeded: false });

    vi.restoreAllMocks();
    upstream(() => Response.json(submissions));
    await handleIngestJob(nvidia, env());
    await testDb().exec("update ingest_status set last_success_at = '2026-12-01T00:00:00Z' where job = 'SEC:nvidia'");
    const [second] = await handleIngestJob(nvidia, env());
    expect(second).toMatchObject({ items: 0, filings: 1 });
    const fresh = await testDb().query<{ fresh: boolean }>("select last_success_at > '2026-12-02T00:00:00Z' as fresh from ingest_status where job = 'SEC:nvidia'");
    expect(fresh.rows[0]!.fresh).toBe(true);
  });

  it("a status write failure does not fail the ingest job", async () => {
    await testDb().exec("drop table ingest_status");
    upstream(() => eiaRows(2));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(handleIngestJob(eia, env())).resolves.toMatchObject([{ status: "ok", observations: 2 }]);
    await testDb().exec(migration);
  });

  it("evaluates limits per job type; a job that never succeeded ages from its first run", () => {
    const now = new Date("2026-12-26T12:00:00Z");
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    const result = evaluateIngestHealth(
      [
        { job: "SEC:nvidia", last_success_at: ago(119), created_at: ago(9999) },
        { job: "SEC:apple", last_success_at: ago(121), created_at: ago(9999) },
        { job: "MACRO:BLS", last_success_at: ago(719), created_at: ago(9999) },
        { job: "MACRO:EIA", last_success_at: null, created_at: ago(721) },
        { job: "MACRO:BEA", last_success_at: null, created_at: ago(5) },
        { job: "BACKUP", last_success_at: ago(36 * 60 + 1), created_at: ago(9999) },
        { job: "WATCH", last_success_at: ago(61), created_at: ago(9999) }
      ],
      now
    );
    const states = Object.fromEntries(result.jobs.map((job) => [job.job, job.state]));
    expect(states).toMatchObject({ "SEC:nvidia": "ok", "SEC:apple": "stale", "MACRO:BLS": "ok", "MACRO:EIA": "stale", "MACRO:BEA": "ok", "MACRO:FRB": "pending", BACKUP: "stale", WATCH: "stale" });
    expect(result.jobs).toHaveLength(17);
    expect(result.status).toBe("stale");
  });

  it("GET /api/health lists every job without error details, and answers 503 when the database is down", async () => {
    expect((await health()).body.data).toMatchObject({ status: "ok" });
    await testDb().exec("insert into ingest_status (job, last_success_at) values ('MACRO:EIA', now() - interval '8 days')");
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.data.status).toBe("stale");
    const job = body.data.jobs.find((entry: { job: string }) => entry.job === "MACRO:EIA");
    expect(Object.keys(job).sort()).toEqual(["job", "last_success_at", "max_age_minutes", "name", "state"]);

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    setDbConnectFailure(true);
    expect((await health()).status).toBe(503);
  });

  describe("start of the health watch", () => {
    const tick = (cron: string, overrides: Partial<Env> = {}) =>
      worker.scheduled({ cron, scheduledTime: Date.now(), noRetry: () => undefined } as any, {
        ...env(),
        INGEST_QUEUE: { sendBatch: async () => undefined } as unknown as Env["INGEST_QUEUE"],
        GITHUB_WATCH_TOKEN: "test-token",
        ...overrides
      });

    it("asks GitHub to run the workflow on the 10-minute cron only, and records it", async () => {
      upstream(() => new Response(null, { status: 204 }));
      await tick(CRON.macro);
      await tick(CRON.backup);
      expect(globalThis.fetch).not.toHaveBeenCalled();

      await tick(CRON.sec);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
      expect(String(url)).toBe("https://api.github.com/repos/kolom1234/financeaxiom/actions/workflows/health-watch.yml/dispatches");
      expect(init).toMatchObject({ method: "POST", body: '{"ref":"main"}' });
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer test-token");
      expect(headers.get("user-agent")).toBeTruthy();
      expect(await statusOf("WATCH")).toEqual({ succeeded: true });
    });

    it("an expired or missing token is logged without the token, registers the job and leaves collection running", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const sendBatch = vi.fn(async () => undefined);
      const queue = { INGEST_QUEUE: { sendBatch } as unknown as Env["INGEST_QUEUE"] };
      upstream(() => new Response("Bad credentials", { status: 401 }));
      await tick(CRON.sec, queue);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      await tick(CRON.sec, { ...queue, GITHUB_WATCH_TOKEN: undefined });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);

      expect(sendBatch).toHaveBeenCalledTimes(2);
      expect(await statusOf("WATCH")).toEqual({ succeeded: false });
      const lines = log.mock.calls.map(([line]) => String(line));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("github: HTTP 401");
      expect(lines.join()).not.toContain("test-token");
    });

    it("still starts when the queue and the database are down", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      setDbConnectFailure(true);
      let answered = false;
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        answered = true;
        return new Response(null, { status: 204 });
      });
      const broken = { sendBatch: async () => Promise.reject(new Error("queue down")) } as unknown as Env["INGEST_QUEUE"];
      await expect(tick(CRON.sec, { INGEST_QUEUE: broken })).rejects.toThrow("queue down");
      expect(answered).toBe(true);
    });
  });

  it("migration 0010 carries over the last EIA write, and is safe to run again", async () => {
    upstream(() => eiaRows(2));
    await handleIngestJob(eia, env());
    await testDb().exec("delete from ingest_status; update series set updated_at = '2026-12-18T18:03:06Z' where series_code = 'US_EIA_CRUDE_STOCKS'");
    await testDb().exec(migration);
    await testDb().exec(migration);
    const rows = await testDb().query<{ job: string; at: Date }>("select job, last_success_at as at from ingest_status");
    expect(rows.rows.map((row) => [row.job, new Date(row.at).toISOString()])).toEqual([["MACRO:EIA", "2026-12-18T18:03:06.000Z"]]);
  });
});
