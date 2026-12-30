import { gunzipSync, gzipSync } from "node:zlib";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { runBackup, type BackupHeader } from "../../src/services/backup";
import { createMockEnv } from "../helpers/mockEnv";
import { resetTestDb, testDb } from "../helpers/pgDb";
import type { Env, IngestQueueMessage } from "../../src/types";

vi.mock("pg", async () => (await import("../helpers/pgDb")).pgModuleMock());

interface ParsedBackup {
  header: BackupHeader;
  tables: Array<{ name: string; rows: number; data: string }>;
}
const script = new URL("../../../../scripts/db/restore-backup.mjs", import.meta.url).href;
const { parseBackup, restoreBackup } = (await import(/* @vite-ignore */ script)) as {
  parseBackup(bytes: Uint8Array): ParsedBackup;
  restoreBackup(db: PGlite, backup: ParsedBackup): Promise<void>;
};

/** R2 with the production bucket's lock rule: an existing object cannot be overwritten. */
class LockedBucket {
  readonly objects = new Map<string, Uint8Array>();
  /** Simulates an upload that stores something else than what was sent. */
  damage: ((bytes: Uint8Array) => Uint8Array) | null = null;

  async put(key: string, body: ArrayBuffer): Promise<void> {
    if (this.objects.has(key)) {
      throw new Error(`locked: ${key}`);
    }
    const bytes = new Uint8Array(body);
    this.objects.set(key, this.damage ? this.damage(bytes) : bytes);
  }
  async get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null> {
    const bytes = this.objects.get(key);
    return bytes ? { arrayBuffer: async () => new Uint8Array(bytes).buffer } : null;
  }
  async head(key: string): Promise<object | null> {
    return this.objects.has(key) ? {} : null;
  }
  keys(): string[] {
    return [...this.objects.keys()].sort();
  }
}

let bucket: LockedBucket;
const env = (): Env => createMockEnv({ DATABASE_URL: "postgres://pglite/test", BACKUPS: bucket as unknown as Env["BACKUPS"], ALLOW_MEMORY_READ_FALLBACK: undefined });
const message: IngestQueueMessage = { job: "BACKUP_DB", run_id: "run-backup", params: {} };

async function runQueued(): Promise<string> {
  let outcome = "";
  await worker.queue(
    { queue: "ofp-ingest", messages: [{ body: message, attempts: 1, ack: () => (outcome = "ack"), retry: () => (outcome = "retry") }] } as any,
    env()
  );
  return outcome;
}

async function lastSuccess(): Promise<unknown> {
  return (await testDb().query<{ at: unknown }>("select last_success_at as at from ingest_status where job = 'BACKUP'")).rows[0]?.at;
}

async function contents(): Promise<Record<string, string[]>> {
  const tables = await testDb().query<{ name: string }>(
    "select schemaname || '.' || tablename as name from pg_tables where schemaname in ('public', 'ofp_archive') order by 1"
  );
  const all: Record<string, string[]> = {};
  for (const { name } of tables.rows) {
    all[name] = (await testDb().query<{ row: string }>(`select to_jsonb(t)::text as row from ${name} t order by 1`)).rows.map(({ row }) => row);
  }
  return all;
}

const history = (...versions: string[]): string =>
  `create schema if not exists supabase_migrations;
   create table if not exists supabase_migrations.schema_migrations (version text primary key);
   insert into supabase_migrations.schema_migrations values ${versions.map((version) => `('${version}')`).join(",")};`;

/** Rows that a careless backup or restore would change. */
const AWKWARD_ROWS = `
  insert into content_items (item_type, event_time, headline_generated, summary_generated, external_url, source_id, license_id, meta)
  select 'macro_update', '2026-03-01T00:00:00Z', headline, E'line one\\nline two \\\\n "quoted" \\t 한국어 €', 'https://example.com/', source_id, default_license_id, '{"dedupe_key": "same-key"}'
  from sources, (values ('older')) as h(headline) where name = 'EIA';
  update content_items set dedupe_key = null where headline_generated = 'older';
  insert into content_items (item_type, event_time, headline_generated, external_url, source_id, license_id, meta)
  select 'macro_update', '2026-03-02T00:00:00Z', 'newer', 'https://example.com/', source_id, default_license_id, '{"dedupe_key": "same-key", "n": 12345678901234567890.123}'
  from sources where name = 'EIA';
  insert into ofp_archive.content_items_0007 select * from content_items where headline_generated = 'older';`;

// Whole databases are built and compared here; the default 5 s is too short on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

describe("database backup", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    bucket = new LockedBucket();
    await resetTestDb({ sampleData: true });
  });

  it("restores every table exactly into a new database", async () => {
    await testDb().exec(AWKWARD_ROWS + history("0001", "0010"));
    const before = await contents();
    const result = await runBackup(env(), new Date("2026-12-30T18:30:05Z"));
    expect(result).toMatchObject({ key: "daily/2026-12-30T18-30-05Z.jsonl.gz", tables: Object.keys(before).length });
    expect(result.rows).toBe(Object.values(before).flat().length);

    const backup = parseBackup(bucket.objects.get(result.key)!);
    expect(backup.header.migrations).toEqual(["0001", "0010"]);
    await resetTestDb({ seed: true });
    await testDb().exec(history("0001", "0010"));
    await restoreBackup(testDb(), backup);
    expect(await contents()).toEqual(before);

    // Triggers work again after the restore.
    await testDb().exec(`insert into content_items (item_type, event_time, headline_generated, external_url, source_id, license_id, meta)
      select 'macro_update', now(), 'after', 'https://example.com/', source_id, default_license_id, '{"dedupe_key": "after-key"}' from sources where name = 'EIA'`);
    expect((await testDb().query("select dedupe_key from content_items where headline_generated = 'after'")).rows).toEqual([{ dedupe_key: "after-key" }]);
  });

  it("the queue job stores a daily file every time and one monthly file a month", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T18:30:00Z") });
    try {
      expect(await runQueued()).toBe("ack");
      vi.setSystemTime(new Date("2026-12-31T18:30:00Z"));
      expect(await runQueued()).toBe("ack");
      vi.setSystemTime(new Date("2027-01-01T18:30:00Z"));
      expect(await runQueued()).toBe("ack");
    } finally {
      vi.useRealTimers();
    }
    expect(bucket.keys()).toEqual([
      "daily/2026-12-30T18-30-00Z.jsonl.gz",
      "daily/2026-12-31T18-30-00Z.jsonl.gz",
      "daily/2027-01-01T18-30-00Z.jsonl.gz",
      "monthly/2026-12.jsonl.gz",
      "monthly/2027-01.jsonl.gz"
    ]);
    expect(await lastSuccess()).toBeTruthy();
  });

  it("a stored file that lost rows is no success: the job is retried and stays overdue", async () => {
    bucket.damage = (bytes) => {
      const lines = gunzipSync(bytes).toString("utf8").split("\n");
      const index = lines.findIndex((line, i) => i > 0 && JSON.parse(line).length > 1);
      lines[index] = JSON.stringify(JSON.parse(lines[index]!).slice(1));
      return gzipSync(lines.join("\n"));
    };
    expect(await runQueued()).toBe("retry");
    expect(await lastSuccess()).toBeNull();
    expect(() => parseBackup(bucket.objects.get(bucket.keys()[0]!)!)).toThrow(/incomplete/);

    bucket.damage = (bytes) => gzipSync(gunzipSync(bytes).toString("utf8").split("\n").slice(0, -1).join("\n"));
    await expect(runBackup(env(), new Date("2026-12-31T00:00:00Z"))).rejects.toThrow(/incomplete/);
    expect(bucket.keys().filter((key) => key.startsWith("monthly/"))).toEqual([]);
  });

  it("refuses to back up a database that lost its data", async () => {
    await testDb().exec("truncate content_items cascade");
    await expect(runBackup(env())).rejects.toThrow(/no rows in public\.content_items/);
    expect(bucket.keys()).toEqual([]);
  });

  it("restores only into an empty database with the same migrations, and leaves others unchanged", async () => {
    const { key } = await runBackup(env());
    const backup = parseBackup(bucket.objects.get(key)!);
    const before = await contents();
    await expect(restoreBackup(testDb(), backup)).rejects.toThrow(/not empty/);
    expect(await contents()).toEqual(before);

    await testDb().exec(history("0001"));
    await expect(restoreBackup(testDb(), backup)).rejects.toThrow(/migrations/);
    expect(await contents()).toEqual(before);
  });
});
