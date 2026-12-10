#!/usr/bin/env node
// Database steps of docs/DEPLOY_RUNBOOK_2026-12.md as single commands that work the
// same on Windows (PowerShell, Git Bash), macOS and Linux. Only Node and Docker are
// needed: every Postgres tool runs in the official postgres image, so no local
// psql/pg_dump and no shell quoting are involved.
//
//   node scripts/db/deploy-db.mjs backup               read-only: preflight, row counts, pg_dump, restore test
//   npx supabase db push                               (applies 0005-0007; run it yourself)
//   node scripts/db/deploy-db.mjs verify   [--dir D]   read-only: archived rows vs. predictions, post-conditions
//   node scripts/db/deploy-db.mjs rollback [--dir D]   LAST RESORT: restore the pre-0005 backup of schema public
//
// Connection: the Session pooler URI from the Supabase dashboard (Connect), port 5432.
// It is read from the DB_URL environment variable or asked for (input hidden). It is
// passed to Docker by variable name only, never on a command line.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SQL_DIR = path.join(REPO, "supabase");
const BACKUP_ROOT = path.join(homedir(), "ofp-backups");
const READ_ONLY_OPTIONS = "-c default_transaction_read_only=on";
const DUMP = "pre_0005_public.dump";
// Optional, for tests: attach the tool containers to this Docker network.
const NETWORK = process.env.OFP_DOCKER_NETWORK || "";

let image = "postgres:17";
let readOnlyGuard = true;

// ---------------------------------------------------------------- utilities
function fail(message) {
  console.error(`\n[FAIL] ${message}`);
  process.exit(1);
}

function run(cmd, args, { input, env } = {}) {
  const result = spawnSync(cmd, args, {
    input,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024
  });
  if (result.error) {
    fail(`${cmd} could not be started (${result.error.message}). Is it installed and on PATH?`);
  }
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function mount(source, target, readonly) {
  return ["--mount", `type=bind,source=${source},target=${target}${readonly ? ",readonly" : ""}`];
}

/** Runs a command in a throwaway postgres container with the backup dir at /bk and supabase/ at /sql. */
function tool(dir, script, args = [], { readOnly = false } = {}) {
  const dockerArgs = ["run", "--rm", "-i"];
  if (NETWORK) dockerArgs.push("--network", NETWORK);
  // Files written to the backup folder belong to the current user (Linux/macOS).
  if (typeof process.getuid === "function") dockerArgs.push("--user", `${process.getuid()}:${process.getgid()}`);
  dockerArgs.push("-e", "DB_URL");
  if (readOnly && readOnlyGuard) dockerArgs.push("-e", `PGOPTIONS=${READ_ONLY_OPTIONS}`);
  dockerArgs.push(...mount(dir, "/bk", false), ...mount(SQL_DIR, "/sql", true), "-w", "/bk", image);
  dockerArgs.push("sh", "-c", script, "sh", ...args);
  return run("docker", dockerArgs);
}

/** psql against the production database; returns rows split on "|". */
function query(dir, sqlFile, { readOnly = true } = {}) {
  let result = tool(dir, 'exec psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -tA -F"|" -f "$1"', [sqlFile], { readOnly });
  if (result.code !== 0 && readOnly && readOnlyGuard && /options|startup|parameter/i.test(result.stderr)) {
    console.log("  note: the pooler rejected the read-only guard (PGOPTIONS); continuing without it (these queries only read).");
    readOnlyGuard = false;
    result = tool(dir, 'exec psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -tA -F"|" -f "$1"', [sqlFile], { readOnly });
  }
  if (result.code !== 0) {
    fail(`psql -f ${sqlFile} failed:\n${result.stderr.trim()}`);
  }
  return result.stdout
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => line.split("|"));
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function parseArgs() {
  const [command, ...rest] = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--dir") options.dir = path.resolve(rest[++i] ?? "");
  }
  return { command, options };
}

function latestBackupDir() {
  if (!existsSync(BACKUP_ROOT)) return null;
  const dirs = readdirSync(BACKUP_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(BACKUP_ROOT, entry.name, DUMP)))
    .map((entry) => entry.name)
    .sort();
  return dirs.length ? path.join(BACKUP_ROOT, dirs[dirs.length - 1]) : null;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function readLine(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) {
    fail("No terminal for input. Set the DB_URL environment variable instead.");
  }
  process.stdout.write(question);
  process.stdin.setEncoding("utf8");
  if (!hidden) {
    return new Promise((resolve) => {
      process.stdin.resume();
      process.stdin.once("data", (data) => {
        process.stdin.pause();
        resolve(String(data).replace(/\r?\n$/, "").trim());
      });
    });
  }
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let value = "";
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") {
          process.stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };
    process.stdin.on("data", onData);
  });
}

async function connect(dir) {
  if (!process.env.DB_URL) {
    process.env.DB_URL = await readLine("Session pooler connection string (input hidden): ", { hidden: true });
  }
  if (!/^postgres(ql)?:\/\//.test(process.env.DB_URL)) {
    fail("DB_URL must be a postgresql:// connection string (Supabase dashboard > Connect > Session pooler).");
  }
  if (/:6543\//.test(process.env.DB_URL)) {
    fail("Port 6543 is the Transaction pooler; use the Session pooler (port 5432).");
  }
  const docker = run("docker", ["version", "--format", "{{.Server.Version}}"]);
  if (docker.code !== 0) {
    fail(`Docker is not running:\n${docker.stderr.trim()}`);
  }
  const [[versionNum]] = query(dir, "/sql/ops/server_version.sql");
  const major = Math.floor(Number(versionNum) / 10000);
  if (!Number.isFinite(major) || major < 15) {
    fail(`Unexpected server version: ${versionNum}`);
  }
  image = `postgres:${Math.max(17, major)}`;
  console.log(`  server: PostgreSQL ${major}; tools: ${image}`);
}

function table(rows) {
  for (const row of rows) console.log(`  ${row.join("  ")}`);
}

// ---------------------------------------------------------------- backup
async function backup(options) {
  const dir = options.dir ?? path.join(BACKUP_ROOT, timestamp());
  mkdirSync(dir, { recursive: true });
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  console.log(`Backup folder: ${dir}`);
  await connect(dir);

  console.log("\n1) Preflight (read-only)");
  const pre1 = query(dir, "/sql/preflight/01_applied_migrations.sql");
  const pre2 = query(dir, "/sql/preflight/02_impact_0005_0007.sql");
  writeFileSync(path.join(dir, "preflight01_before.txt"), pre1.map((r) => r.join("|")).join("\n") + "\n");
  writeFileSync(path.join(dir, "preflight02_before.txt"), pre2.map((r) => r.join("|")).join("\n") + "\n");
  const p1 = new Map(pre1.map((r) => [r[0], r[3]]));
  const p2 = new Map(pre2.map((r) => [r[0], Number(r[3])]));
  const problems = [];
  const applied = ["10", "11", "14", "15"].filter((ord) => p1.get(ord) !== "no");
  if (applied.length) {
    problems.push(`0005-0007 already applied (preflight 01 rows ${applied.join(", ")} present); this backup is for the state before 0005`);
  } else if (p1.get("2") !== "14 / 14" || p1.get("8") !== "32 / 32") {
    problems.push(`0001-0004 not fully applied (preflight 01 row 2: ${p1.get("2")}, row 8: ${p1.get("8")})`);
  }
  if (p2.get("1") !== 0) problems.push(`preflight 02 ord 1 = ${p2.get("1")} (0002 not applied)`);
  if (p2.get("22") !== 0) problems.push(`preflight 02 ord 22 = ${p2.get("22")} (0006 would fail)`);
  table(pre2.map((r) => [r[0].padStart(2), r[1], String(r[3]).padStart(5), r[2]]));
  if (problems.length) fail(problems.join("\n       "));

  console.log("\n2) Row counts (read-only)");
  const counts = query(dir, "/sql/ops/row_counts.sql");
  writeFileSync(path.join(dir, "counts_before.csv"), counts.map((r) => r.join(",")).join("\n") + "\n");
  console.log(`  ${counts.length} tables, ${counts.reduce((s, r) => s + Number(r[1]), 0)} rows`);

  console.log("\n3) pg_dump --schema=public (custom format)");
  const dump = tool(dir, 'exec pg_dump "$DB_URL" --format=custom --schema=public --file "$1"', [DUMP], { readOnly: true });
  if (dump.code !== 0) fail(`pg_dump failed:\n${dump.stderr.trim()}`);
  const digest = sha256(path.join(dir, DUMP));
  writeFileSync(path.join(dir, `${DUMP}.sha256`), `${digest}  ${DUMP}\n`);
  const list = tool(dir, 'exec pg_restore --list "$1"', [DUMP]);
  if (list.code !== 0) fail(`pg_restore --list failed:\n${list.stderr.trim()}`);
  const tableData = list.stdout.split(/\r?\n/).filter((l) => / TABLE DATA public /.test(l)).length;
  // The restore must not drop or create schema public itself.
  const restoreList = list.stdout
    .split(/\r?\n/)
    .filter((l) => !/ SCHEMA - public | SCHEMA public /.test(l))
    .join("\n");
  writeFileSync(path.join(dir, "restore_public.list"), restoreList + "\n");
  console.log(`  ${DUMP}: sha256 ${digest.slice(0, 16)}…, TABLE DATA entries: ${tableData}`);
  if (tableData !== counts.length) fail(`dump has ${tableData} tables, database has ${counts.length}`);

  console.log("\n4) Restore test in a throwaway container");
  const restored = restoreTest(dir);
  writeFileSync(path.join(dir, "counts_restoretest.csv"), restored.map((r) => r.join(",")).join("\n") + "\n");
  const same = JSON.stringify(restored) === JSON.stringify(counts);
  if (!same) fail("restored row counts differ from production (compare counts_before.csv and counts_restoretest.csv)");
  console.log("  row counts identical");

  const summary = [
    `BACKUP OK  ${new Date().toISOString()}`,
    `folder: ${dir}`,
    `tables/rows: ${counts.length}/${counts.reduce((s, r) => s + Number(r[1]), 0)}, restore test: identical`,
    `sha256 ${DUMP}: ${digest}`,
    "preflight 02 (ord|migration|rows):",
    ...pre2.map((r) => `  ${r[0]}|${r[1]}|${r[3]}`)
  ].join("\n");
  writeFileSync(path.join(dir, "summary_backup.txt"), summary + "\n");
  console.log(`\n${summary}\n\nNext: npx supabase db push --dry-run, then npx supabase db push, then:\n  node scripts/db/deploy-db.mjs verify --dir "${dir}"`);
}

function restoreTest(dir) {
  const name = `ofp-restore-test-${Date.now()}`;
  const start = run("docker", [
    "run", "-d", "--name", name, "-e", "POSTGRES_PASSWORD=restore-test",
    ...mount(dir, "/bk", true), ...mount(SQL_DIR, "/sql", true), image
  ]);
  if (start.code !== 0) fail(`could not start the restore-test container:\n${start.stderr.trim()}`);
  try {
    // TCP check: during initialisation the image runs a temporary socket-only server.
    let ready = false;
    for (let i = 0; i < 120 && !ready; i += 1) {
      ready = run("docker", ["exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]).code === 0;
      if (!ready) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 1000)"]);
    }
    if (!ready) fail("restore-test container did not become ready");
    const steps = [
      ["psql", "-U", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "/sql/ops/restore_test_bootstrap.sql"],
      ["pg_restore", "-U", "postgres", "-d", "postgres", "--single-transaction", "--exit-on-error", "--use-list", "/bk/restore_public.list", `/bk/${DUMP}`]
    ];
    for (const step of steps) {
      const result = run("docker", ["exec", name, ...step]);
      if (result.code !== 0) fail(`${step[0]} in the restore-test container failed:\n${result.stderr.trim()}`);
    }
    const counts = run("docker", ["exec", name, "psql", "-U", "postgres", "-X", "-q", "-tA", "-F|", "-f", "/sql/ops/row_counts.sql"]);
    if (counts.code !== 0) fail(`row counts in the restore-test container failed:\n${counts.stderr.trim()}`);
    return counts.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.split("|"));
  } finally {
    run("docker", ["rm", "-f", name]);
  }
}

// ---------------------------------------------------------------- verify
async function verify(options) {
  const dir = options.dir ?? latestBackupDir();
  if (!dir || !existsSync(path.join(dir, "preflight02_before.txt"))) fail("backup folder not found; pass --dir <folder of the backup step>");
  console.log(`Backup folder: ${dir}`);
  await connect(dir);
  const predicted = new Map(
    readFileSync(path.join(dir, "preflight02_before.txt"), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => l.split("|"))
      .map((r) => [r[0], Number(r[3])])
  );
  const rows = query(dir, "/sql/ops/verify_after_0007.sql");
  const pre1 = query(dir, "/sql/preflight/01_applied_migrations.sql");
  writeFileSync(path.join(dir, "verify_after.txt"), rows.map((r) => r.join("|")).join("\n") + "\n");
  writeFileSync(path.join(dir, "preflight01_after.txt"), pre1.map((r) => r.join("|")).join("\n") + "\n");
  const counts = query(dir, "/sql/ops/row_counts.sql");
  writeFileSync(path.join(dir, "counts_after.csv"), counts.map((r) => r.join(",")).join("\n") + "\n");

  let ok = true;
  const lines = [];
  for (const [ord, what, got] of rows) {
    const expected = ord === "check" ? 0 : ord === "21+23" ? predicted.get("21") + predicted.get("23") : predicted.get(ord);
    const pass = Number(got) === expected;
    ok &&= pass;
    lines.push(`${pass ? "OK      " : "MISMATCH"} ${ord.padEnd(6)} ${what.padEnd(46)} got=${got} expected=${expected}`);
  }
  const p1 = new Map(pre1.map((r) => [r[0], r[3]]));
  const history = p1.get("1") ?? "";
  const checks = [
    ["history has 0005, 0006, 0007", ["0005", "0006", "0007"].every((v) => history.includes(v))],
    ["policies 26 / 32 (six write policies dropped)", p1.get("8") === "26 / 32"],
    ["0005-0007 markers present", ["10", "11", "14", "15"].every((o) => String(p1.get(o)).startsWith("YES"))]
  ];
  for (const [what, pass] of checks) {
    ok &&= pass;
    lines.push(`${pass ? "OK      " : "MISMATCH"} ${"state".padEnd(6)} ${what}`);
  }
  const summary = [`VERIFY ${ok ? "OK" : "FAILED"}  ${new Date().toISOString()}`, ...lines].join("\n");
  writeFileSync(path.join(dir, "summary_verify.txt"), summary + "\n");
  console.log(`\n${summary}`);
  if (!ok) process.exit(1);
}

// ---------------------------------------------------------------- rollback
async function rollback(options) {
  const dir = options.dir ?? latestBackupDir();
  if (!dir || !existsSync(path.join(dir, DUMP))) fail("backup folder not found; pass --dir <folder of the backup step>");
  const recorded = readFileSync(path.join(dir, `${DUMP}.sha256`), "utf8").split(/\s+/)[0];
  if (sha256(path.join(dir, DUMP)) !== recorded) fail(`${DUMP} does not match its recorded sha256`);
  console.log(`Backup folder: ${dir}`);
  console.log(
    "\nLAST RESORT: restores schema public to the state of this backup. Rows written since the backup are lost.\n" +
      "Roll the worker back to its previous version FIRST (npx wrangler rollback ...)."
  );
  const answer = await readLine('Type ROLLBACK to continue: ');
  if (answer !== "ROLLBACK") fail("cancelled");
  await connect(dir);
  const script = tool(dir, 'exec pg_restore --clean --if-exists --use-list restore_public.list -f restore_public.sql "$1"', [DUMP]);
  if (script.code !== 0) fail(`pg_restore -f failed:\n${script.stderr.trim()}`);
  const restore = tool(
    dir,
    'exec psql "$DB_URL" -X -q --single-transaction -v ON_ERROR_STOP=1 -f /sql/ops/rollback_predrop_0005.sql -f restore_public.sql',
    []
  );
  if (restore.code !== 0) fail(`restore failed and was rolled back (nothing changed):\n${restore.stderr.trim()}`);
  const counts = query(dir, "/sql/ops/row_counts.sql");
  const before = readFileSync(path.join(dir, "counts_before.csv"), "utf8").trim();
  const now = counts.map((r) => r.join(",")).join("\n");
  console.log(`\nRestore committed. Row counts ${now === before ? "identical to the backup" : "DIFFER from the backup (check counts_before.csv)"}.`);
  console.log("Now record the rollback in the migration history:\n  npx supabase migration repair --status reverted 0005 0006 0007");
}

// ---------------------------------------------------------------- main
const { command, options } = parseArgs();
const commands = { backup, verify, rollback };
if (!commands[command]) {
  console.log("usage: node scripts/db/deploy-db.mjs <backup|verify|rollback> [--dir <backup folder>]");
  process.exit(command ? 1 : 0);
}
await commands[command](options);
