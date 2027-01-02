import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";
import {
  D1_BATCH_SIZE,
  D1_MAX_BUFFER_SIZE,
  resetD1ArchiveStateForTests,
  getD1ArchiveBufferStats,
  buildActivityRow,
  buildTelemetryRow,
  logActivityToD1,
  logTelemetryToD1,
  flushArchiveQueues,
  writeTelemetryBatch,
  pruneD1Archive,
  refreshTelemetryDailySummary,
  queryD1TelemetrySummary
} from "../d1-archive.mjs";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function createMockD1({ failWith = null } = {}) {
  const activityRows = [];
  const telemetryRows = [];
  const batchCalls = [];
  const deleteCalls = [];

  const makeStatement = (sql) => {
    const bound = {
      sql,
      args: [],
      bind(...args) {
        return { sql, args, all: bound.all };
      },
      async all() {
        if (failWith) throw failWith;
        if (sql.includes("FROM telemetry_archive") && sql.includes("raw_events")) {
          const rawEvents = telemetryRows.length;
          const weightedEvents = telemetryRows.reduce((s, r) => s + (Number(r.weight) || 1), 0);
          const unique = new Set(telemetryRows.filter(r => r.session_hash).map(r => `${r.day_utc}:${r.session_hash}`)).size;
          return { results: [{ raw_events: rawEvents, weighted_events: weightedEvents, unique_daily_sessions: unique }] };
        }
        if (sql.includes("COUNT(DISTINCT session_hash) AS uniq")) {
          const byDay = new Map();
          for (const r of telemetryRows) {
            if (!r.session_hash) continue;
            if (!byDay.has(r.day_utc)) byDay.set(r.day_utc, new Set());
            byDay.get(r.day_utc).add(r.session_hash);
          }
          return { results: [...byDay.entries()].map(([day_utc, set]) => ({ day_utc, uniq: set.size })) };
        }
        if (sql.includes("GROUP BY event_type")) {
          const map = new Map();
          for (const r of telemetryRows) {
            const prev = map.get(r.event_type) || { event_type: r.event_type, raw_count: 0, weighted_count: 0 };
            prev.raw_count++;
            prev.weighted_count += Number(r.weight) || 1;
            map.set(r.event_type, prev);
          }
          return { results: [...map.values()] };
        }
        if (sql.includes("FROM activity_logs")) {
          return { results: [...activityRows].reverse() };
        }
        return { results: [] };
      }
    };
    return bound;
  };

  return {
    activityRows,
    telemetryRows,
    batchCalls,
    deleteCalls,
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(stmts) {
      batchCalls.push(stmts.length);
      if (failWith) throw failWith;
      for (const s of stmts) {
        if (s.sql.includes("INSERT OR IGNORE INTO activity_logs")) {
          const [id, user_id, event_type, source, path, status, metadata_json, day_utc, created_at] = s.args;
          activityRows.push({ id, user_id, event_type, source, path, status, metadata_json, day_utc, created_at });
        } else if (s.sql.includes("INSERT OR IGNORE INTO telemetry_archive")) {
          const [id, day_utc, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class, session_hash, sample_rate, weight, created_at] = s.args;
          telemetryRows.push({ id, day_utc, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class, session_hash, sample_rate, weight, created_at });
        } else if (s.sql.includes("DELETE FROM activity_logs")) {
          deleteCalls.push({ table: "activity_logs", cutoff: s.args[0] });
          for (let i = activityRows.length - 1; i >= 0; i--) {
            if (activityRows[i].day_utc < s.args[0]) activityRows.splice(i, 1);
          }
        } else if (s.sql.includes("DELETE FROM telemetry_archive")) {
          deleteCalls.push({ table: "telemetry_archive", cutoff: s.args[0] });
          for (let i = telemetryRows.length - 1; i >= 0; i--) {
            if (telemetryRows[i].day_utc < s.args[0]) telemetryRows.splice(i, 1);
          }
        }
      }
      return stmts.map(() => ({ success: true }));
    }
  };
}

function createBaseEnv(db) {
  return {
    JEVEXA_ENVIRONMENT: "production",
    JEVEXA_TELEMETRY_ENABLED: "true",
    JEVEXA_ADMIN_EMAIL: "maazofficial107@gmail.com",
  JEVEXA_ADMIN_REQUIRE_AAL2: "log", // explicit: r176 prod-unset enforces
    TELEMETRY_HASH_SALT: "test-salt-value-123456",
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    DB: db
  };
}

test("wrangler.jsonc configures DB D1 binding and preserves FILES_BUCKET, ASSETS, and build.command", async () => {
  const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  assert.equal(config.name, "jevexa-website");
  assert.equal(config.build?.command, "npm run build:assets");
  assert.equal(config.assets?.binding, "ASSETS");
  assert.ok(config.r2_buckets?.some(b => b.binding === "FILES_BUCKET" && b.bucket_name === "jevexa-files"));
  assert.ok(Array.isArray(config.d1_databases), "d1_databases must be configured");
  const db = config.d1_databases.find(d => d.binding === "DB");
  assert.ok(db, "DB binding must exist");
  assert.equal(db.database_name, "jevexa-archive-db");
  assert.equal(db.database_id, "0119b04e-97f1-45a8-8362-a5ecb9f32fb7");
});

test("schema_d1.sql defines idempotent activity_logs and telemetry_archive tables and indexes without PII", async () => {
  const sql = await readFile(new URL("../schema_d1.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS activity_logs/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS telemetry_archive/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_activity_logs_day_event/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_activity_logs_user_created/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_telemetry_archive_day_event/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_telemetry_archive_path_day/i);
  // r162 D1 quota fix: partial index so the hash purge only touches rows
  // that still carry a session hash.
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_telemetry_archive_hash_purge\s+ON telemetry_archive \(day_utc\)\s+WHERE session_hash IS NOT NULL/i);
  const tableBlocks = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS[\s\S]*?\);/gi)].map(m => m[0]).join("\n");
  assert.doesNotMatch(tableBlocks, /\b(email|password|raw_ip|api_key|file_bytes|age|gender|ethnicity)\b/i);
});

test("D1 archive sanitizes sensitive metadata, samples accurately, batches writes, and bounds buffer", async () => {
  resetD1ArchiveStateForTests();
  const db = createMockD1();
  const env = { DB: db, D1_IMPRESSION_SAMPLE_RATE: "0.25" };

  // 1. Sensitive metadata stripped
  const act = buildActivityRow({
    userId: USER_ID,
    eventType: "ocr_extract",
    source: "document_ocr",
    metadata: {
      documentType: "invoice",
      email: "secret@example.com",
      token: "Bearer xyz",
      prompt: "secret prompt",
      raw_ip: "203.0.113.9",
      fileData: "data:image/png;base64,AAA"
    }
  });
  const parsedMeta = JSON.parse(act.metadata_json);
  assert.equal(parsedMeta.documentType, "invoice");
  assert.equal(parsedMeta.email, undefined);
  assert.equal(parsedMeta.token, undefined);
  assert.equal(parsedMeta.prompt, undefined);
  assert.equal(parsedMeta.raw_ip, undefined);
  assert.equal(parsedMeta.fileData, undefined);

  // 2. Sampling computes weight = round(1 / sampleRate)
  const dropped = await logTelemetryToD1(env, { event: "route_impression", path: "/pricing" }, { rng: () => 0.9 });
  assert.equal(dropped.ok, true);
  assert.equal(dropped.sampled, false);
  assert.equal(db.batchCalls.length, 0);

  const kept = await logTelemetryToD1(env, { event: "route_impression", path: "/pricing" }, { rng: () => 0.1 });
  assert.equal(kept.ok, true);
  assert.equal(kept.sampled, true);
  assert.equal(kept.buffered, true);

  const telRow = buildTelemetryRow({ event: "route_impression", path: "/pricing", sampleRate: 0.25 });
  assert.equal(telRow.weight, 4);

  // 3. Batching auto-flushes at D1_BATCH_SIZE
  for (let i = 0; i < D1_BATCH_SIZE - 1; i++) {
    await logTelemetryToD1(env, { event: "route_impression", path: "/" }, { rng: () => 0.01 });
  }
  // Exactly 1 telemetry batch. r162 removed the per-batch r143
  // daily-summary refresh (it rescanned archive days on every write and
  // drained D1 read quota); the summary now refreshes hourly in cron.
  assert.equal(db.batchCalls.length, 1, "Queue should flush automatically at D1_BATCH_SIZE");
  assert.equal(db.telemetryRows.length, D1_BATCH_SIZE);

  // 4. Buffer stays bounded when never flushed
  for (let i = 0; i < D1_MAX_BUFFER_SIZE + 25; i++) {
    await logActivityToD1({ DB: db }, { eventType: "bulk", source: "test" }, { flushImmediately: false, sampleRate: 1 });
  }
  const stats = getD1ArchiveBufferStats();
  assert.ok(stats.activityBuffered <= D1_MAX_BUFFER_SIZE);
  await flushArchiveQueues(db, { force: true });
  resetD1ArchiveStateForTests();
});

test("D1 telemetry routes writes to env.DB, falls back cleanly on quota/outage, and surfaces d1Archive to admin", async () => {
  resetD1ArchiveStateForTests();
  const db = createMockD1();
  const env = createBaseEnv(db);
  const originalFetch = globalThis.fetch;
  let supabaseTelemetryCalls = 0;

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith("/rpc/jevexa_telemetry_record")) {
      supabaseTelemetryCalls++;
      return Response.json({ ok: true });
    }
    if (u.endsWith("/rpc/jevexa_telemetry_summary")) {
      return Response.json({ error: "not migrated" }, { status: 404 });
    }
    if (u.endsWith("/auth/v1/user")) {
      return Response.json({
        id: USER_ID,
        email: "maazofficial107@gmail.com",
        email_confirmed_at: "2026-01-01T00:00:00Z"
      });
    }
    if (u.includes("/rest/v1/jevexa_service_pricing")) {
      return Response.json([{ service_key: "ai_chat" }]);
    }
    return Response.json({ ok: true });
  };

  try {
    // 1. /api/telemetry/event writes directly to D1 without calling Supabase RPC
    const evRes = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.40",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
      },
      body: JSON.stringify({ event: "checkout_view", path: "/checkout", plan: "pro", cycle: "monthly" })
    }), env);
    assert.equal(evRes.status, 202);
    const evJson = await evRes.json();
    assert.equal(evJson.backend, "d1");
    assert.equal(evJson.recorded, true);
    assert.equal(db.telemetryRows.length, 1);
    assert.equal(supabaseTelemetryCalls, 0, "Should not write to Supabase when D1 succeeds");

    // 2. /api/admin/telemetry returns D1 archive summary AND mapped totals even when Supabase summary is absent
    const adminRes = await worker.fetch(new Request("https://jevexaai.com/api/admin/telemetry?days=30", {
      headers: { Authorization: "Bearer admin-tok" }
    }), env);
    assert.equal(adminRes.status, 200);
    const adminJson = await adminRes.json();
    assert.equal(adminJson.available, true);
    assert.equal(adminJson.backend, "d1");
    assert.equal(adminJson.d1Archive.rawEvents, 1);
    assert.equal(adminJson.totals.checkoutViews, 1);
    assert.equal(adminJson.totals.pageViews, 0);
    assert.equal(adminJson.totals.uniqueDailySessions, 1);

    // 3. /api/health is minimal public (ok/status/time, r98j): no storage,
    // config or architecture flags, and never any binding IDs.
    const healthRes = await worker.fetch(new Request("https://jevexaai.com/api/health"), env);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.deepEqual(Object.keys(healthJson).sort(), ["ok", "status", "time"]);
    assert.ok(!JSON.stringify(healthJson).includes("0119b04e-97f1-45a8-8362-a5ecb9f32fb7"));

    // 4. Quota-limited D1 triggers cooldown and safely falls back to Supabase RPC (non-blocking)
    resetD1ArchiveStateForTests();
    const quotaDb = createMockD1({ failWith: new Error("D1_ERROR: daily write quota exceeded") });
    const fbRes = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.41",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
      },
      body: JSON.stringify({ event: "pricing_view", path: "/pricing" })
    }), { ...env, DB: quotaDb });
    assert.equal(fbRes.status, 202);
    const fbJson = await fbRes.json();
    assert.equal(fbJson.backend, "supabase_fallback");
    assert.equal(fbJson.reason, "quota_limited");
    assert.equal(supabaseTelemetryCalls, 1);
    assert.equal(getD1ArchiveBufferStats().inCooldown, true);

    // 5. r143: D1 is primary — headline totals come from D1 alone so the
    // overlapping 20 Dec Supabase fallback rows are never double-counted;
    // Supabase figures stay visible separately as supabaseTotals.
    resetD1ArchiveStateForTests();
    const hybridDb = createMockD1();
    await logTelemetryToD1({ DB: hybridDb }, { event: "pricing_view", path: "/pricing", session_hash: "a".repeat(32) }, { flushImmediately: true });
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/rpc/jevexa_telemetry_summary")) {
        return Response.json({
          windowDays: 30,
          totals: { pageViews: 10, routeImpressions: 5, pricingViews: 3, uniqueDailySessions: 2 }
        });
      }
      if (u.endsWith("/auth/v1/user")) {
        return Response.json({
          id: USER_ID,
          email: "maazofficial107@gmail.com",
          email_confirmed_at: "2026-01-01T00:00:00Z"
        });
      }
      return Response.json({ ok: true });
    };
    const hybridRes = await worker.fetch(new Request("https://jevexaai.com/api/admin/telemetry?days=30", {
      headers: { Authorization: "Bearer admin-tok" }
    }), { ...env, DB: hybridDb });
    assert.equal(hybridRes.status, 200);
    const hybridJson = await hybridRes.json();
    assert.equal(hybridJson.backend, "d1");
    assert.equal(hybridJson.totals.pageViews, 0);
    assert.equal(hybridJson.totals.pricingViews, 1);
    assert.equal(hybridJson.totals.uniqueDailySessions, 1);
    assert.equal(hybridJson.supabaseTotals.pricingViews, 3);
    assert.equal(hybridJson.d1Archive.totals.pricingViews, 1);
  } finally {
    globalThis.fetch = originalFetch;
    resetD1ArchiveStateForTests();
  }
});

test("worker.scheduled flushes buffered D1 writes and prunes expired archive rows without blocking Polar", async () => {
  resetD1ArchiveStateForTests();
  const db = createMockD1();
  const env = createBaseEnv(db);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/rpc/jevexa_polar")) return Response.json({ ok: true });
    if (u.endsWith("/rpc/jevexa_telemetry_prune")) return Response.json({ ok: true });
    return Response.json({ ok: true });
  };

  try {
    await logActivityToD1(env, {
      eventType: "old_event",
      source: "test",
      dayUtc: "2020-01-01",
      createdAt: "2020-01-01T00:00:00.000Z"
    }, { flushImmediately: false });
    await logActivityToD1(env, {
      eventType: "fresh_event",
      source: "test"
    }, { flushImmediately: false });

    // r162 hourly gate: a non-zero-minute cron tick flushes buffered
    // writes but must NOT prune (the every-minute prune drained D1
    // read quota). The minute-0 tick prunes as before.
    const offHour = new Date();
    offHour.setUTCSeconds(0, 0);
    offHour.setUTCMinutes(37);
    await worker.scheduled({ scheduledTime: offHour.getTime() }, env);
    assert.equal(db.activityRows.length, 2, "off-hour tick still flushes buffered writes");
    assert.equal(db.deleteCalls.length, 0, "off-hour tick must not prune");

    const onHour = new Date(offHour);
    onHour.setUTCMinutes(0);
    await worker.scheduled({ scheduledTime: onHour.getTime() }, env);
    assert.ok(db.deleteCalls.some(d => d.table === "activity_logs"));
    assert.ok(db.deleteCalls.some(d => d.table === "telemetry_archive"));
    assert.equal(db.activityRows.length, 1);
    assert.equal(db.activityRows[0].event_type, "fresh_event");

    const pruneRes = await pruneD1Archive(null);
    assert.equal(pruneRes.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
    resetD1ArchiveStateForTests();
  }
});

test("r143 daily summary: unique humans survive session-hash purge (real SQLite)", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE activity_logs (id TEXT PRIMARY KEY, user_id TEXT, event_type TEXT, source TEXT, path TEXT, status TEXT, metadata_json TEXT, day_utc TEXT, created_at TEXT);
    CREATE TABLE telemetry_archive (id TEXT PRIMARY KEY, day_utc TEXT, event_type TEXT, path TEXT, plan TEXT, cycle TEXT, pack TEXT, outcome TEXT, referrer_host TEXT, device_class TEXT, session_hash TEXT, sample_rate REAL, weight INTEGER, created_at TEXT);`);
  const run = (sql, args) => {
    const stmt = sqlite.prepare(sql);
    if (/^\s*SELECT/i.test(sql)) return { results: stmt.all(...args) };
    stmt.run(...args);
    return { results: [] };
  };
  const db = {
    prepare(sql) {
      return {
        sql, args: [],
        bind(...args) { return { sql, args, all: async () => run(sql, args) }; },
        all: async () => run(sql, [])
      };
    },
    async batch(stmts) {
      for (const s of stmts) run(s.sql, s.args || []);
      return stmts.map(() => ({ success: true }));
    }
  };
  const day = ms => new Date(Date.now() - ms).toISOString().slice(0, 10);
  const oldDay = day(3 * 86400000);
  const insert = sqlite.prepare(
    `INSERT INTO telemetry_archive (id, day_utc, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class, session_hash, sample_rate, weight, created_at)
     VALUES (?, ?, 'page_view', '/', '', '', '', '', 'direct', 'desktop', ?, 1.0, 1, ?)`
  );
  // Old day: 3 page views from 2 unique sessions; hashes will be purged.
  insert.run("old1", oldDay, "a".repeat(32), `${oldDay}T10:00:00.000Z`);
  insert.run("old2", oldDay, "a".repeat(32), `${oldDay}T10:05:00.000Z`);
  insert.run("old3", oldDay, "b".repeat(32), `${oldDay}T11:00:00.000Z`);

  resetD1ArchiveStateForTests();
  const refresh = await refreshTelemetryDailySummary(db, { sinceDay: oldDay });
  assert.equal(refresh.ok, true);
  // Idempotent: second refresh does not double-count and does not
  // rewrite unchanged summary rows (D1 write-quota guard).
  const updatedBefore = sqlite.prepare(
    "SELECT updated_at FROM telemetry_daily_summary WHERE day_utc = ? AND event_type = '__all__'"
  ).get(oldDay).updated_at;
  await new Promise(r => setTimeout(r, 5));
  await refreshTelemetryDailySummary(db, { sinceDay: oldDay });
  const updatedAfter = sqlite.prepare(
    "SELECT updated_at FROM telemetry_daily_summary WHERE day_utc = ? AND event_type = '__all__'"
  ).get(oldDay).updated_at;
  assert.equal(updatedAfter, updatedBefore);
  let all = sqlite.prepare(
    "SELECT hits, unique_sessions FROM telemetry_daily_summary WHERE day_utc = ? AND event_type = '__all__'"
  ).get(oldDay);
  assert.equal(all.hits, 3);
  assert.equal(all.unique_sessions, 2);

  // Prune nulls the old hashes; the summary unique count must survive,
  // and a post-purge refresh must not overwrite it with 0/NULL.
  const prune = await pruneD1Archive(db, { keepDays: 90 });
  assert.equal(prune.ok, true);
  const remaining = sqlite.prepare(
    "SELECT COUNT(session_hash) AS hashed FROM telemetry_archive WHERE day_utc = ?"
  ).get(oldDay);
  assert.equal(remaining.hashed, 0);
  await refreshTelemetryDailySummary(db, { sinceDay: oldDay });
  all = sqlite.prepare(
    "SELECT hits, unique_sessions FROM telemetry_daily_summary WHERE day_utc = ? AND event_type = '__all__'"
  ).get(oldDay);
  assert.equal(all.hits, 3);
  assert.equal(all.unique_sessions, 2);

  // Admin/weekly summary reads the durable unique count for the purged day.
  const summary = await queryD1TelemetrySummary(db, 30);
  assert.equal(summary.available, true);
  assert.equal(summary.uniqueDailySessions, 2);
  const oldSummary = summary.dailySummary.find(s => s.day === oldDay && s.event === "__all__");
  assert.ok(oldSummary, "dailySummary carries the purged day");
  assert.equal(oldSummary.uniqueSessions, 2);

  // Live writes land in the archive immediately; today's summary row is
  // refreshed by the hourly cron maintenance (r162 removed the per-batch
  // refresh that drained D1 read quota), same session dedupes.
  resetD1ArchiveStateForTests();
  const today = day(0);
  await logTelemetryToD1({ DB: db }, { event: "page_view", path: "/", session_hash: "c".repeat(32) }, { flushImmediately: true });
  await logTelemetryToD1({ DB: db }, { event: "page_view", path: "/pricing", session_hash: "c".repeat(32) }, { flushImmediately: true });
  const beforeMaintenance = sqlite.prepare(
    "SELECT hits FROM telemetry_daily_summary WHERE day_utc = ? AND event_type = '__all__'"
  ).get(today);
  assert.equal(beforeMaintenance, undefined, "write path must not refresh the daily summary (r162)");
  const maintenance = await pruneD1Archive(db, { keepDays: 90 });
  assert.equal(maintenance.ok, true);
  const todayAll = sqlite.prepare(
    "SELECT hits, unique_sessions FROM telemetry_daily_summary WHERE day_utc = ? AND event_type = '__all__'"
  ).get(today);
  assert.equal(todayAll.hits, 2);
  assert.equal(todayAll.unique_sessions, 1);
  resetD1ArchiveStateForTests();
});

test("r162 D1 quota: write batch issues no summary statements; prune refresh window is narrow and precedes hash nulling", async () => {
  resetD1ArchiveStateForTests();
  const statements = [];
  const db = {
    prepare: sql => ({ bind: (...args) => ({ sql, args }) }),
    batch: async stmts => { statements.push(...stmts); return stmts.map(() => ({ success: true })); }
  };

  // 1. writeTelemetryBatch: archive INSERTs only, zero summary SQL.
  const write = await writeTelemetryBatch(db, [
    buildTelemetryRow({ event: "page_view", path: "/", session_hash: "d".repeat(32) })
  ]);
  assert.equal(write.ok, true);
  assert.equal(write.written, 1);
  assert.equal(write.summaryRefreshed, false, "summary refresh moved to hourly cron (r162)");
  assert.ok(statements.length > 0);
  assert.ok(
    statements.every(s => !s.sql.includes("telemetry_daily_summary")),
    "write batch must not touch telemetry_daily_summary"
  );

  // 2. pruneD1Archive: one narrow refresh (hash-cutoff-2d .. tomorrow,
  // exclusive) issued BEFORE the hash-nulling UPDATE.
  statements.length = 0;
  const res = await pruneD1Archive(db, { keepDays: 90 });
  assert.equal(res.ok, true);
  const cutoffMs = Date.parse(`${res.sessionHashCutoffDay}T00:00:00Z`);
  const expectedSince = new Date(cutoffMs - 2 * 86400000).toISOString().slice(0, 10);
  const expectedUntil = new Date(cutoffMs + 2 * 86400000).toISOString().slice(0, 10);
  const summaryInserts = statements.filter(s => s.sql.includes("INSERT INTO telemetry_daily_summary"));
  assert.equal(summaryInserts.length, 2, "detail + '__all__' summary refresh statements");
  for (const s of summaryInserts) {
    assert.equal(s.args[1], expectedSince, "refresh sinceDay = hash cutoff minus 2 days");
    assert.equal(s.args[2], expectedUntil, "refresh untilDay = tomorrow (exclusive)");
  }
  const lastSummaryIdx = statements.map(s => s.sql).lastIndexOf(summaryInserts[1].sql);
  const nullIdx = statements.findIndex(s => s.sql.includes("UPDATE telemetry_archive SET session_hash = NULL"));
  assert.ok(nullIdx > lastSummaryIdx, "summary refresh must run before hashes are nulled");

  // 3. Worker cron source: prune gated to UTC minute 0, flush ungated.
  const workerSrc = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  const maintenance = workerSrc.slice(workerSrc.indexOf('"d1_archive_maintenance"'));
  const flushIdx = maintenance.indexOf("flushArchiveQueues(env.DB");
  const gateIdx = maintenance.indexOf("getUTCMinutes() === 0");
  const pruneIdx = maintenance.indexOf("pruneD1Archive(env.DB");
  assert.ok(flushIdx >= 0 && gateIdx > flushIdx && pruneIdx > gateIdx,
    "flush every minute, prune only behind the hourly gate");
  assert.match(maintenance.slice(0, pruneIdx), /reason: "hourly_gate"/,
    "gated-out prune is logged honestly as skipped, never as ok");
  resetD1ArchiveStateForTests();
});
