import type { R2Bucket } from "@cloudflare/workers-types";
import type { Env } from "../types";
import { inTransaction, withDb, type PgClient } from "./db";

/**
 * Daily backup of every table to R2 (docs/BACKUP_RESTORE.md).
 *
 * File: gzipped lines. Line 1 is the header (JSON); then one line per table in
 * header order, a JSON array of its rows exactly as Postgres wrote them. The
 * schema is not in the file: it is supabase/migrations, and the header names
 * the migrations the data belongs to. scripts/db/restore-backup.mjs reads it.
 */
export const BACKUP_FORMAT = "ofp-backup/1";

/** A backup without rows in these is a backup of a broken database: fail instead of storing it. */
const MUST_HAVE_ROWS = ["public.content_items", "public.series_observations"];

export interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  taken_at: string;
  migrations: string[] | null;
  tables: Array<{ name: string; rows: number }>;
}

export interface BackupResult {
  key: string;
  monthly_key: string | null;
  tables: number;
  rows: number;
  bytes: number;
}

/** All tables at one point in time (one read-only snapshot). */
export async function takeSnapshot(client: PgClient): Promise<{ header: BackupHeader; lines: string[] }> {
  return inTransaction(client, async () => {
    await client.query("set transaction isolation level repeatable read, read only");
    // Timestamps in the file do not depend on the server's setting.
    await client.query("set local timezone to 'UTC'");
    // now() in each query keeps Hyperdrive from answering it from its cache.
    const meta = await client.query(
      `select now()::text as taken_at, to_regclass('supabase_migrations.schema_migrations') is not null as has_history`
    );
    const { taken_at, has_history } = meta.rows[0] as { taken_at: string; has_history: boolean };
    const migrations = has_history
      ? (await client.query("select version, now() as read_at from supabase_migrations.schema_migrations order by version")).rows.map(
          (row) => String((row as { version: unknown }).version)
        )
      : null;
    const tables = await client.query(
      `select format('%I.%I', n.nspname, c.relname) as name, now() as read_at
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p') and not c.relispartition and n.nspname in ('public', 'ofp_archive')
       order by 1`
    );

    const header: BackupHeader = { format: BACKUP_FORMAT, taken_at: new Date(taken_at).toISOString(), migrations, tables: [] };
    const lines: string[] = [];
    for (const { name } of tables.rows as Array<{ name: string }>) {
      // json_agg puts line breaks between rows; inside JSON strings they are escaped, so replacing them is safe.
      const result = await client.query(
        `select count(*)::int as rows, now() as read_at,
                replace(coalesce(json_agg(row_to_json(backup_row)), '[]')::text, chr(10), ' ') as data
         from ${name} backup_row`
      );
      const { rows, data } = result.rows[0] as { rows: number; data: string };
      header.tables.push({ name, rows });
      lines.push(data);
    }
    return { header, lines };
  });
}

async function pipe(body: ArrayBuffer | string, transform: CompressionStream | DecompressionStream): Promise<ArrayBuffer> {
  return new Response(new Response(body).body!.pipeThrough(transform)).arrayBuffer();
}

/** Reads the stored object back and checks that it holds every row the header promises. */
async function verifyStored(bucket: R2Bucket, key: string, header: BackupHeader): Promise<void> {
  const object = await bucket.get(key);
  if (!object) {
    throw new Error(`Backup ${key} is missing after the upload.`);
  }
  const text = new TextDecoder().decode(await pipe(await object.arrayBuffer(), new DecompressionStream("gzip")));
  const [first, ...lines] = text.split("\n");
  if (first !== JSON.stringify(header) || lines.length !== header.tables.length) {
    throw new Error(`Backup ${key} is incomplete.`);
  }
  header.tables.forEach(({ name, rows }, index) => {
    const stored = (JSON.parse(lines[index]!) as unknown[]).length;
    if (stored !== rows) {
      throw new Error(`Backup ${key}: ${name} has ${stored} rows instead of ${rows}.`);
    }
  });
}

/**
 * Stores a verified backup. Objects are locked for 30 days, so every run writes
 * a new daily key. The first good backup of a month is kept as the monthly one
 * (daily ones expire after 90 days; both rules are set on the bucket).
 */
export async function runBackup(env: Env, now = new Date()): Promise<BackupResult> {
  const bucket = env.BACKUPS;
  if (!bucket) {
    throw new Error("The BACKUPS bucket is not bound.");
  }
  const { header, lines } = await withDb(env, takeSnapshot);
  const empty = MUST_HAVE_ROWS.filter((name) => !header.tables.some((table) => table.name === name && table.rows > 0));
  if (empty.length > 0) {
    throw new Error(`Backup refused: no rows in ${empty.join(", ")}.`);
  }

  const body = await pipe([JSON.stringify(header), ...lines].join("\n"), new CompressionStream("gzip"));
  const stamp = now.toISOString();
  const key = `daily/${stamp.slice(0, 19).replaceAll(":", "-")}Z.jsonl.gz`;
  await bucket.put(key, body);
  await verifyStored(bucket, key, header);

  const monthlyKey = `monthly/${stamp.slice(0, 7)}.jsonl.gz`;
  const isFirstOfMonth = (await bucket.head(monthlyKey)) === null;
  if (isFirstOfMonth) {
    await bucket.put(monthlyKey, body);
    await verifyStored(bucket, monthlyKey, header);
  }
  return {
    key,
    monthly_key: isFirstOfMonth ? monthlyKey : null,
    tables: header.tables.length,
    rows: header.tables.reduce((sum, table) => sum + table.rows, 0),
    bytes: body.byteLength
  };
}
