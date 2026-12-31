import assert from "node:assert/strict";
import { test } from "node:test";
import { keyOf, marker, planAlerts } from "./plan.mjs";

const job = (id, state = "ok") => ({ job: id, name: id.split(":")[1], state, last_success_at: "2026-12-18T18:03:06.000Z", max_age_minutes: id.startsWith("SEC") ? 120 : 720 });
const up = { ok: true };
const down = { ok: false, detail: "- down" };
const api = (...jobs) => ({ ok: true, jobs });
const issue = (number, key) => ({ number, body: `text\n${marker(key)}` });
const keys = (list) => list.map((entry) => entry.key);

test("healthy and nothing open: no change", () => {
  assert.deepEqual(planAlerts({ site: up, api: api(job("SEC:nvidia"), job("MACRO:EIA")) }, []), { open: [], close: [] });
});

test("a stale source opens one issue, and none while that issue is open", () => {
  const checks = { site: up, api: api(job("MACRO:EIA", "stale"), job("MACRO:BLS")) };
  const first = planAlerts(checks, []);
  assert.deepEqual(keys(first.open), ["MACRO:EIA"]);
  assert.match(first.open[0].title, /EIA 수집이 12시간/);
  assert.match(first.open[0].detail, /2026-12-19 03:03 \(한국 시간\)/);
  assert.deepEqual(planAlerts(checks, [issue(7, "MACRO:EIA")]), { open: [], close: [] });
});

test("recovery closes only the recovered issue; a new outage is reported next to an old one", () => {
  const checks = { site: up, api: api(job("MACRO:EIA", "stale"), job("MACRO:BLS"), job("MACRO:BEA", "stale")) };
  const plan = planAlerts(checks, [issue(7, "MACRO:EIA"), issue(8, "MACRO:BLS")]);
  assert.deepEqual(keys(plan.open), ["MACRO:BEA"]);
  assert.deepEqual(plan.close, [{ number: 8, key: "MACRO:BLS" }]);
});

test("an overdue backup opens its own issue", () => {
  const backup = { job: "BACKUP", name: "Database backup", state: "stale", last_success_at: "2026-12-30T18:30:20.000Z", max_age_minutes: 2160 };
  const [problem] = planAlerts({ site: up, api: api(backup) }, []).open;
  assert.equal(problem.key, "BACKUP");
  assert.equal(problem.title, "[장애] DB 백업이 36시간 넘게 성공하지 못했습니다");
  assert.match(problem.detail, /^- DB 백업: 마지막 성공 2026-12-31 03:30/);
});

test("a watch that the Worker no longer starts opens an issue that names the token", () => {
  const watch = { job: "WATCH", name: "Start of the health watch", state: "stale", last_success_at: "2026-12-31T11:01:00.000Z", max_age_minutes: 60 };
  const [problem] = planAlerts({ site: up, api: api(watch) }, []).open;
  assert.equal(problem.key, "WATCH");
  assert.equal(problem.title, "[장애] 장애 점검이 제때 시작되지 않고 있습니다");
  assert.match(problem.detail, /2026-12-31 20:01 \(한국 시간\)[\s\S]*GITHUB_WATCH_TOKEN/);
});

test("a job that has not run yet is not an outage", () => {
  assert.deepEqual(planAlerts({ site: up, api: api(job("SEC:nvidia", "pending")) }, []).open, []);
});

test("many stale issuers are one issue; an issuer's own issue stays open until it recovers", () => {
  const names = ["a", "b", "c", "d"];
  const all = { site: up, api: api(...names.map((name) => job(`SEC:${name}`, "stale"))) };
  const plan = planAlerts(all, [issue(3, "SEC:a")]);
  assert.deepEqual(keys(plan.open), ["SEC"]);
  assert.deepEqual(plan.close, []);
  const three = { site: up, api: api(...names.map((name) => job(`SEC:${name}`, name === "d" ? "ok" : "stale"))) };
  assert.deepEqual(keys(planAlerts(three, []).open), ["SEC:a", "SEC:b", "SEC:c"]);
  const recovered = { site: up, api: api(...names.map((name) => job(`SEC:${name}`))) };
  assert.deepEqual(planAlerts(recovered, [issue(3, "SEC:a"), issue(4, "SEC")]).close.map((entry) => entry.number), [3, 4]);
});

test("with the API down, ingest issues are left alone because their state is unknown", () => {
  const plan = planAlerts({ site: up, api: down }, [issue(7, "MACRO:EIA"), issue(9, "SITE")]);
  assert.deepEqual(keys(plan.open), ["API"]);
  assert.deepEqual(plan.close, [{ number: 9, key: "SITE" }]);
});

test("issues without a marker are ignored", () => {
  assert.equal(keyOf({ body: null }), null);
  assert.deepEqual(planAlerts({ site: up, api: api(job("SEC:nvidia")) }, [{ number: 1, body: "hello" }]).close, []);
});
