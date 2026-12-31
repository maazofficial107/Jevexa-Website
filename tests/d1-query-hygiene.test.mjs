import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// r163 D1 query-hygiene guardrails (see docs/d1-query-hygiene.md).
// Static scans over the D1-touching modules so a future edit cannot
// silently reintroduce the quota drains fixed in r162/r163:
// per-write summary refresh, every-minute prune, unbounded scans or
// deletes on growing tables, DDL on read paths, HEAD running scans.

const read = name => readFile(new URL(`../${name}`, import.meta.url), "utf8");

// Extract SQL-ish string literals (template or quoted) mentioning a
// D1 table. Deliberately coarse: it only needs to catch statements,
// not parse SQL.
function sqlStatements(src) {
  const literals = [...src.matchAll(/`([^`]*)`|"([^"\n]*)"|'([^'\n]*)'/g)]
    .map(m => m[1] ?? m[2] ?? m[3] ?? "");
  return literals.filter(t =>
    /\b(FROM|INTO|UPDATE|DELETE)\b/i.test(t) &&
    /\b(telemetry_archive|activity_logs|telemetry_daily_summary)\b/.test(t));
}

function functionBody(src, name) {
  const start = src.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} exists`);
  const rest = src.slice(start);
  const next = rest.indexOf("\nexport ", 1);
  return next > 0 ? rest.slice(0, next) : rest;
}

test("D1 hygiene: every DELETE/UPDATE on growing tables is day_utc- or id-bound", async () => {
  const src = await read("d1-archive.mjs");
  const writes = sqlStatements(src).filter(t => /^\s*(DELETE|UPDATE)\b/i.test(t));
  assert.ok(writes.length >= 5, "prune + hash purge + probe deletes present");
  for (const sql of writes) {
    assert.match(sql, /(day_utc\s*[<>=]|WHERE id = \?)/,
      `unbounded write on growing table: ${sql.slice(0, 120)}`);
  }
});

test("D1 hygiene: every SELECT from telemetry_archive/activity_logs is window-, id- or LIMIT-bound", async () => {
  const src = await read("d1-archive.mjs");
  const selects = sqlStatements(src).filter(t => /^\s*SELECT\b/i.test(t));
  assert.ok(selects.length >= 5, "summary/activity/verify selects present");
  for (const sql of selects) {
    assert.match(sql, /(day_utc\s*[<>=]|WHERE id = \?|LIMIT)/,
      `unbounded SELECT on growing table: ${sql.slice(0, 120)}`);
  }
  // No bare full-table COUNT(*) (r163: verify counts are day-windowed).
  assert.doesNotMatch(src, /COUNT\(\*\) AS cnt FROM (activity_logs|telemetry_archive)"\s*\)/,
    "COUNT(*) must carry a day_utc bound");
});

test("D1 hygiene: summary refresh never runs on the write path, only from prune", async () => {
  const src = await read("d1-archive.mjs");
  for (const fn of ["writeTelemetryBatch", "writeActivityBatch", "logTelemetryToD1", "logActivityToD1"]) {
    const body = functionBody(src, fn);
    assert.doesNotMatch(body, /telemetry_daily_summary|refreshTelemetryDailySummary/,
      `${fn} must not touch the daily summary (r162 quota drain)`);
  }
  // Exactly one caller of the refresh: pruneD1Archive (hourly cron).
  const calls = [...src.matchAll(/refreshTelemetryDailySummary\(/g)].length;
  assert.equal(calls, 2, "definition + prune caller only");
  assert.match(functionBody(src, "pruneD1Archive"), /refreshTelemetryDailySummary\(/);
});

test("D1 hygiene: prune stays behind the hourly cron gate in worker.js", async () => {
  const worker = await read("worker.js");
  const maintenance = worker.slice(worker.indexOf('"d1_archive_maintenance"'));
  const gateIdx = maintenance.indexOf("getUTCMinutes() === 0");
  const pruneIdx = maintenance.indexOf("pruneD1Archive(env.DB");
  assert.ok(gateIdx >= 0 && pruneIdx > gateIdx,
    "pruneD1Archive must stay behind the minute-0 hourly gate");
  assert.equal([...worker.matchAll(/pruneD1Archive\(/g)].length, 1,
    "single prune call site");
});

test("D1 hygiene: admin summary read path has no DDL, one archive scan, capped window", async () => {
  const src = await read("d1-archive.mjs");
  const body = functionBody(src, "queryD1TelemetrySummary");
  assert.doesNotMatch(body, /CREATE TABLE IF NOT EXISTS/, "no DDL on a read path");
  assert.match(body, /Math\.min\(Math\.max\(Number\.parseInt\(String\(days\), 10\) \|\| 30, 1\), 90\)/,
    "days capped server-side at 90");
  const archiveScans = [...body.matchAll(/FROM telemetry_archive/g)].length;
  assert.equal(archiveScans, 2,
    "one GROUP BY event_type scan + one partial-index daily-unique scan");
  const activity = functionBody(src, "queryD1ActivityLogs");
  assert.match(activity, /Math\.min\(Math\.max\(Number\(limit\) \|\| 50, 1\), 200\)/,
    "activity limit capped server-side at 200");
  assert.match(activity, /ORDER BY created_at DESC\s*\n\s*LIMIT \?/);
});

test("D1 hygiene: admin telemetry HEAD returns before any D1/RPC work", async () => {
  const telemetry = await read("telemetry.mjs");
  const handler = telemetry.slice(telemetry.indexOf("handleAdminTelemetrySummary"));
  const headIdx = handler.indexOf('request.method === "HEAD"');
  const queryIdx = handler.indexOf("queryD1TelemetrySummary(env.DB");
  assert.ok(headIdx >= 0 && queryIdx > headIdx,
    "HEAD early-return must precede the D1 summary query");
});

test("D1 hygiene: schema keeps purge/activity indexes, no redundant summary index", async () => {
  const schema = await read("schema_d1.sql");
  assert.match(schema, /idx_telemetry_archive_hash_purge\s+ON telemetry_archive \(day_utc\)\s+WHERE session_hash IS NOT NULL/i,
    "partial hash-purge index");
  assert.match(schema, /idx_activity_logs_created\s+ON activity_logs \(created_at DESC\)/i,
    "activity ORDER BY index (r163)");
  assert.doesNotMatch(schema, /CREATE INDEX IF NOT EXISTS idx_telemetry_daily_summary_day/i,
    "summary PK already leads with day_utc");
});
