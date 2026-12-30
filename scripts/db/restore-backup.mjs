#!/usr/bin/env node
/**
 * Reads a database backup written by the worker (apps/worker/src/services/backup.ts)
 * and restores it into an empty database. Steps: docs/BACKUP_RESTORE.md.
 *
 *   node scripts/db/restore-backup.mjs <file>             show what the file holds
 *   node scripts/db/restore-backup.mjs <file> --restore   write it to RESTORE_DATABASE_URL
 *
 * The target needs the same migrations as the backup and no collected data.
 * Everything happens in one transaction: after an error the target is unchanged.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const FORMAT = "ofp-backup/1";

/** Reference data that migrations and seed.sql write to a new database. The backup replaces it. */
const FILLED_BY_SETUP = new Set(["public.licenses", "public.sources", "public.entities"]);

/** @returns {{ header: object, tables: Array<{ name: string, rows: number, data: string }> }} */
export function parseBackup(bytes) {
  const [first, ...lines] = gunzipSync(bytes).toString("utf8").split("\n");
  const header = JSON.parse(first);
  if (header.format !== FORMAT) {
    throw new Error(`Unknown backup format: ${header.format}`);
  }
  if (lines.length !== header.tables.length) {
    throw new Error(`The file is incomplete: ${lines.length} of ${header.tables.length} tables.`);
  }
  const tables = header.tables.map(({ name, rows }, index) => {
    if (!/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(name)) {
      throw new Error(`Unexpected table name: ${name}`);
    }
    const found = JSON.parse(lines[index]).length;
    if (found !== rows) {
      throw new Error(`The file is incomplete: ${name} has ${found} of ${rows} rows.`);
    }
    // The text goes to Postgres as it is: parsing it here could change large numbers.
    return { name, rows, data: lines[index] };
  });
  return { header, tables };
}

async function appliedMigrations(db) {
  const { rows } = await db.query("select to_regclass('supabase_migrations.schema_migrations') is not null as found");
  if (!rows[0].found) {
    return null;
  }
  const history = await db.query("select version from supabase_migrations.schema_migrations order by version");
  return history.rows.map((row) => row.version);
}

/** Tables ordered so that every table comes after the ones its foreign keys point to. */
async function insertOrder(db, tables) {
  const { rows } = await db.query(
    `select format('%I.%I', n.nspname, c.relname) as child, format('%I.%I', pn.nspname, p.relname) as parent
     from pg_constraint k
     join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
     join pg_class p on p.oid = k.confrelid join pg_namespace pn on pn.oid = p.relnamespace
     where k.contype = 'f' and k.conrelid <> k.confrelid`
  );
  const byName = new Map(tables.map((table) => [table.name, table]));
  const ordered = new Set();
  const visit = (table) => {
    if (table && !ordered.has(table)) {
      rows.filter((row) => row.child === table.name).forEach((row) => visit(byName.get(row.parent)));
      ordered.add(table);
    }
  };
  tables.forEach(visit);
  return [...ordered];
}

/** @param db anything with query(sql, params) → { rows }: a connected pg Client, or PGlite in the tests. */
export async function restoreBackup(db, { header, tables }) {
  const target = await appliedMigrations(db);
  if (JSON.stringify(target) !== JSON.stringify(header.migrations)) {
    throw new Error(`The target has migrations ${target?.join(", ") ?? "(none)"}; the backup needs ${header.migrations?.join(", ") ?? "(none)"}.`);
  }

  await db.query("begin");
  try {
    await db.query("set local timezone to 'UTC'");
    for (const { name } of tables) {
      const { rows } = await db.query(`select exists (select 1 from ${name}) as filled`);
      if (rows[0].filled && !FILLED_BY_SETUP.has(name)) {
        throw new Error(`The target is not empty: ${name} has rows. Restore only into a new database.`);
      }
    }
    // Without cascade: a table that the backup does not know stops the restore instead of being emptied.
    await db.query(`truncate ${tables.map((table) => table.name).join(", ")}`);

    for (const { name, rows: expected, data } of await insertOrder(db, tables)) {
      // Triggers would change old rows: one fills an empty dedupe_key, which then collides with a newer row.
      await db.query(`alter table ${name} disable trigger user`);
      await db.query(`insert into ${name} select * from json_populate_recordset(null::${name}, $1::json)`, [data]);
      await db.query(`alter table ${name} enable trigger user`);

      const { rows } = await db.query(
        `select (select count(*)::int from ${name}) as stored,
                (select count(*)::int from (
                   select to_jsonb(stored_row) from ${name} stored_row
                   except all
                   select value from jsonb_array_elements($1::jsonb)
                 ) difference) as different`,
        [data]
      );
      if (rows[0].stored !== expected || rows[0].different !== 0) {
        throw new Error(`${name}: ${rows[0].stored} of ${expected} rows stored, ${rows[0].different} differ from the backup.`);
      }
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  }
}

async function main([file, mode]) {
  if (!file || (mode !== undefined && mode !== "--restore")) {
    throw new Error("Usage: node scripts/db/restore-backup.mjs <file> [--restore]");
  }
  const backup = parseBackup(readFileSync(file));
  const total = backup.tables.reduce((sum, table) => sum + table.rows, 0);
  console.log(`Backup of ${backup.header.taken_at}, migrations up to ${backup.header.migrations?.at(-1) ?? "(none)"}: ${total} rows in ${backup.tables.length} tables`);
  backup.tables.filter((table) => table.rows > 0).forEach((table) => console.log(`  ${String(table.rows).padStart(6)}  ${table.name}`));
  if (mode !== "--restore") {
    console.log("The file is complete. Nothing was written; add --restore to write it to RESTORE_DATABASE_URL.");
    return;
  }

  const connectionString = process.env.RESTORE_DATABASE_URL;
  if (!connectionString) {
    throw new Error("Set RESTORE_DATABASE_URL to the empty target database.");
  }
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    console.log(`Restoring into ${client.host}/${client.database} ...`);
    await restoreBackup(client, backup);
  } finally {
    await client.end();
  }
  console.log("Restored. Every row matches the backup.");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Failed: ${error.message}`);
    process.exitCode = 1;
  });
}
