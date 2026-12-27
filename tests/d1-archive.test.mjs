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
  pruneD1Archive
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
    TELEMETRY_HASH_SALT: "test-salt-value-123456",
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "anon-key",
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

    // 5. Hybrid summary merges Supabase historical totals + D1 archive totals cleanly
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
    assert.equal(hybridJson.backend, "hybrid");
    assert.equal(hybridJson.totals.pageViews, 10);
    assert.equal(hybridJson.totals.pricingViews, 4);
    assert.equal(hybridJson.totals.uniqueDailySessions, 3);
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

    await worker.scheduled({}, env);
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
