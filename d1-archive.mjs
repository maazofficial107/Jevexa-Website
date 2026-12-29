/**
 * JEVEXA Cloudflare D1 Hybrid Archive Module (`env.DB` -> `jevexa-archive-db`)
 *
 * Architecture & Safety Guarantees:
 * - Auth, users, profiles, credits, and billing remain in Supabase.
 * - High-volume activity logs, telemetry events, edge route impressions, and
 *   service/audit history are routed to Cloudflare D1 (`env.DB`) with:
 *     1. Configurable sampling (reduces D1 write amplification on hot paths).
 *     2. Bounded isolate-local batching flushed via `env.DB.batch(...)`.
 *     3. Safe, non-blocking fallback & short cooldown circuit breaker if D1
 *        is unavailable, uninitialized, or quota-limited.
 * - Pseudonymous identifiers only: `activity_logs` may store a Supabase
 *   `user_id` UUID and stripped route `path` (query strings/fragments removed).
 *   Zero secrets, tokens, emails, names, raw IPs, prompts, or binary payloads.
 */

export const D1_BATCH_SIZE = 25;
export const D1_MAX_BUFFER_SIZE = 200;
export const D1_DEFAULT_KEEP_DAYS = 90;
export const D1_DEFAULT_TELEMETRY_SAMPLE_RATE = 1.0;
export const D1_DEFAULT_IMPRESSION_SAMPLE_RATE = 0.25;
export const D1_DEFAULT_ACTIVITY_SAMPLE_RATE = 1.0;

const D1_COOLDOWN_MS = 60_000;
const D1_TRANSIENT_COOLDOWN_MS = 15_000;
const MAX_METADATA_JSON_BYTES = 2048;

const SENSITIVE_META_KEY_PATTERN = /(?:email|pass|token|secret|auth|apikey|api_key|key$|ip$|raw_ip|cookie|session|filedata|base64|content|prompt|message|body)/i;
const QUOTA_OR_UNAVAILABLE_PATTERN = /(?:quota|limit|exceeded|too many|rate.?limit|overloaded|unavailable|busy|locked|no such table|SQLITE_FULL|SQLITE_BUSY|D1_ERROR)/i;

/** @type {Array<Record<string, any>>} */
const activityQueue = [];
/** @type {Array<Record<string, any>>} */
const telemetryQueue = [];
let cooldownUntilMs = 0;
let lastFailureReason = "";
let lastFailureDetail = "";

export function resetD1ArchiveStateForTests() {
  activityQueue.length = 0;
  telemetryQueue.length = 0;
  cooldownUntilMs = 0;
  lastFailureReason = "";
  lastFailureDetail = "";
}

export function getD1ArchiveBufferStats() {
  return {
    activityBuffered: activityQueue.length,
    telemetryBuffered: telemetryQueue.length,
    inCooldown: Date.now() < cooldownUntilMs,
    cooldownUntilMs,
    lastFailureReason,
    lastFailureDetail
  };
}

export function parseSampleRate(raw, fallback = 1.0) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(num, 0), 1);
}

export function getTelemetrySampleRate(env) {
  return parseSampleRate(env?.D1_TELEMETRY_SAMPLE_RATE, D1_DEFAULT_TELEMETRY_SAMPLE_RATE);
}

export function getImpressionSampleRate(env) {
  return parseSampleRate(env?.D1_IMPRESSION_SAMPLE_RATE, D1_DEFAULT_IMPRESSION_SAMPLE_RATE);
}

export function getActivitySampleRate(env) {
  return parseSampleRate(env?.D1_ACTIVITY_SAMPLE_RATE, D1_DEFAULT_ACTIVITY_SAMPLE_RATE);
}

export function shouldSampleEvent(sampleRate, rng = Math.random) {
  const rate = parseSampleRate(sampleRate, 1.0);
  if (rate <= 0) return false;
  if (rate >= 1) return true;
  return rng() < rate;
}

export function hasD1Binding(env) {
  const db = env?.DB;
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

function isQuotaOrUnavailableError(err) {
  const msg = String(err?.message || err || "");
  return QUOTA_OR_UNAVAILABLE_PATTERN.test(msg);
}

function recordFailure(err, context = "archive") {
  const rawMsg = String(err?.message || err || "d1_error")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .slice(0, 160);
  const isQuota = isQuotaOrUnavailableError(err);
  const isQuotaLimited = /quota|limit|exceeded/i.test(rawMsg);
  // A missing table means schema_d1.sql was never applied to the bound D1
  // database (audit 2026-12-28: API reported num_tables 0). Surface it as
  // its own reason so logs/admin health distinguish "apply the schema"
  // from a transient outage; cooldown/fallback behaviour is unchanged.
  const isSchemaMissing = /no such table/i.test(rawMsg);
  lastFailureReason = isSchemaMissing ? "schema_missing"
    : isQuota ? (isQuotaLimited ? "quota_limited" : "unavailable") : "write_error";
  lastFailureDetail = rawMsg;
  cooldownUntilMs = Date.now() + (isQuota ? D1_COOLDOWN_MS : D1_TRANSIENT_COOLDOWN_MS);
  try {
    console.warn(`[d1-archive] ${context} failed (${lastFailureReason}): ${rawMsg}`);
  } catch { /* ignore logging failure */ }
  return lastFailureReason;
}

function sanitizeArchiveMetadata(rawMetadata) {
  if (!rawMetadata || typeof rawMetadata !== "object" || Array.isArray(rawMetadata)) return "{}";
  const clean = {};
  for (const [rawKey, value] of Object.entries(rawMetadata)) {
    const key = String(rawKey || "").trim().slice(0, 48);
    if (!key || !/^[A-Za-z0-9_-]+$/.test(key)) continue;
    if (SENSITIVE_META_KEY_PATTERN.test(key)) continue;
    if (typeof value === "string") clean[key] = value.slice(0, 200);
    else if (typeof value === "number" && Number.isFinite(value)) clean[key] = value;
    else if (typeof value === "boolean") clean[key] = value;
    else if (value === null) clean[key] = null;
  }
  const encoded = JSON.stringify(clean);
  if (encoded.length <= MAX_METADATA_JSON_BYTES) return encoded;
  return "{}";
}

function safeId(prefix = "evt") {
  try {
    return `${prefix}_${crypto.randomUUID()}`;
  } catch {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function pushBounded(queue, item) {
  if (queue.length >= D1_MAX_BUFFER_SIZE) {
    queue.shift();
  }
  queue.push(item);
}

function sanitizeArchivePath(rawPath = "", maxLen = 160) {
  const cleaned = String(rawPath || "").trim().split(/[?#]/)[0];
  return cleaned.slice(0, maxLen);
}

export function buildActivityRow(entry = {}) {
  const nowIso = typeof entry.createdAt === "string" && entry.createdAt
    ? entry.createdAt
    : new Date().toISOString();
  const dayUtc = typeof entry.dayUtc === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.dayUtc)
    ? entry.dayUtc
    : nowIso.slice(0, 10);
  const rawUser = typeof entry.userId === "string" ? entry.userId.trim() : "";
  const userId = rawUser && /^[A-Za-z0-9_-]{1,128}$/.test(rawUser) ? rawUser : null;
  const eventType = String(entry.eventType || "activity").trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "_").slice(0, 64) || "activity";
  const source = String(entry.source || "worker").trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "_").slice(0, 64) || "worker";
  const path = sanitizeArchivePath(entry.path || "", 160);
  const status = String(entry.status || "ok").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 32) || "ok";
  return {
    id: typeof entry.id === "string" && entry.id.trim() ? entry.id.trim().slice(0, 128) : safeId("act"),
    user_id: userId,
    event_type: eventType,
    source,
    path,
    status,
    metadata_json: sanitizeArchiveMetadata(entry.metadata),
    day_utc: dayUtc,
    created_at: nowIso
  };
}

export function buildTelemetryRow(entry = {}) {
  const nowIso = typeof entry.createdAt === "string" && entry.createdAt
    ? entry.createdAt
    : new Date().toISOString();
  const dayUtc = typeof entry.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.day)
    ? entry.day
    : nowIso.slice(0, 10);
  const sampleRate = parseSampleRate(entry.sampleRate, 1.0);
  const effectiveRate = sampleRate > 0 ? sampleRate : 1.0;
  const weight = Number.isInteger(entry.weight) && entry.weight > 0
    ? entry.weight
    : Math.max(1, Math.round(1 / effectiveRate));
  const sessionHash = typeof entry.session_hash === "string" && /^[0-9a-f]{32}$/.test(entry.session_hash)
    ? entry.session_hash
    : null;
  return {
    id: typeof entry.id === "string" && entry.id.trim() ? entry.id.trim().slice(0, 128) : safeId("tel"),
    day_utc: dayUtc,
    event_type: String(entry.event || "page_view").trim().slice(0, 64),
    path: sanitizeArchivePath(entry.path || "/", 120) || "/",
    plan: String(entry.plan || "").trim().slice(0, 24),
    cycle: String(entry.cycle || "").trim().slice(0, 24),
    pack: String(entry.pack || "").trim().slice(0, 24),
    outcome: String(entry.outcome || "").trim().slice(0, 32),
    referrer_host: String(entry.referrer_host || "direct").trim().slice(0, 100),
    device_class: String(entry.device_class || "unknown").trim().slice(0, 24),
    session_hash: sessionHash,
    sample_rate: effectiveRate,
    weight,
    created_at: nowIso
  };
}

export async function writeActivityBatch(db, rows) {
  if (!db || !Array.isArray(rows) || rows.length === 0) {
    return { ok: true, written: 0, skipped: true };
  }
  if (Date.now() < cooldownUntilMs) {
    return { ok: false, written: 0, reason: lastFailureReason || "cooldown" };
  }
  try {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO activity_logs (id, user_id, event_type, source, path, status, metadata_json, day_utc, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const batch = rows.map(r => stmt.bind(
      r.id,
      r.user_id,
      r.event_type,
      r.source,
      r.path,
      r.status,
      r.metadata_json,
      r.day_utc,
      r.created_at
    ));
    await db.batch(batch);
    return { ok: true, written: rows.length };
  } catch (err) {
    const reason = recordFailure(err, "writeActivityBatch");
    return { ok: false, written: 0, reason };
  }
}

export async function writeTelemetryBatch(db, rows) {
  if (!db || !Array.isArray(rows) || rows.length === 0) {
    return { ok: true, written: 0, skipped: true };
  }
  if (Date.now() < cooldownUntilMs) {
    return { ok: false, written: 0, reason: lastFailureReason || "cooldown" };
  }
  try {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO telemetry_archive (id, day_utc, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class, session_hash, sample_rate, weight, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const batch = rows.map(r => stmt.bind(
      r.id,
      r.day_utc,
      r.event_type,
      r.path,
      r.plan,
      r.cycle,
      r.pack,
      r.outcome,
      r.referrer_host,
      r.device_class,
      r.session_hash,
      r.sample_rate,
      r.weight,
      r.created_at
    ));
    await db.batch(batch);
    return { ok: true, written: rows.length };
  } catch (err) {
    const reason = recordFailure(err, "writeTelemetryBatch");
    return { ok: false, written: 0, reason };
  }
}

export async function flushArchiveQueues(db, { force = true, maxBatches = 4 } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    return { ok: false, reason: "no_binding", activityWritten: 0, telemetryWritten: 0 };
  }
  if (Date.now() < cooldownUntilMs) {
    return { ok: false, reason: lastFailureReason || "cooldown", activityWritten: 0, telemetryWritten: 0 };
  }

  let activityWritten = 0;
  let telemetryWritten = 0;
  let failedReason = "";
  const safeMaxBatches = Math.min(Math.max(Number(maxBatches) || 1, 1), 10);

  for (let i = 0; i < safeMaxBatches; i++) {
    const canFlushAct = activityQueue.length > 0 && (force || activityQueue.length >= D1_BATCH_SIZE);
    const canFlushTel = telemetryQueue.length > 0 && (force || telemetryQueue.length >= D1_BATCH_SIZE);
    if (!canFlushAct && !canFlushTel) break;

    if (canFlushAct) {
      const chunk = activityQueue.splice(0, D1_BATCH_SIZE);
      const res = await writeActivityBatch(db, chunk);
      if (res.ok) {
        activityWritten += res.written;
      } else {
        failedReason = res.reason || "write_error";
        break;
      }
    }

    if (canFlushTel) {
      const chunk = telemetryQueue.splice(0, D1_BATCH_SIZE);
      const res = await writeTelemetryBatch(db, chunk);
      if (res.ok) {
        telemetryWritten += res.written;
      } else {
        failedReason = failedReason || res.reason || "write_error";
        break;
      }
    }
  }

  return failedReason
    ? { ok: false, reason: failedReason, activityWritten, telemetryWritten }
    : { ok: true, activityWritten, telemetryWritten };
}

/**
 * Queues a high-volume activity/history event for batched D1 archival.
 * Never throws; returns status metadata for optional caller fallback.
 */
export async function logActivityToD1(env, entry, { flushImmediately = true, sampleRate = null, rng = Math.random } = {}) {
  if (!hasD1Binding(env)) {
    return { ok: false, skipped: true, reason: "no_binding" };
  }
  const effectiveRate = sampleRate === null ? getActivitySampleRate(env) : parseSampleRate(sampleRate, 1.0);
  if (!shouldSampleEvent(effectiveRate, rng)) {
    return { ok: true, sampled: false, written: 0 };
  }
  const row = buildActivityRow({
    ...entry,
    metadata: {
      ...(entry?.metadata && typeof entry.metadata === "object" ? entry.metadata : {}),
      ...(effectiveRate < 1 ? { sampleRate: effectiveRate } : {})
    }
  });
  pushBounded(activityQueue, row);
  if (!flushImmediately && activityQueue.length < D1_BATCH_SIZE) {
    return { ok: true, sampled: true, buffered: true, bufferedCount: activityQueue.length };
  }
  const flushed = await flushArchiveQueues(env.DB, { force: flushImmediately });
  return flushed.ok
    ? { ok: true, sampled: true, written: flushed.activityWritten }
    : { ok: false, sampled: true, reason: flushed.reason };
}

/**
 * Queues a privacy-safe telemetry event for batched D1 archival.
 * Never throws; respects sampling and cooldown circuit breaker.
 */
export async function logTelemetryToD1(env, entry, { flushImmediately = false, sampleRate = null, rng = Math.random } = {}) {
  if (!hasD1Binding(env)) {
    return { ok: false, skipped: true, reason: "no_binding" };
  }
  const isImpression = entry?.event === "route_impression";
  const effectiveRate = sampleRate === null
    ? (isImpression ? getImpressionSampleRate(env) : getTelemetrySampleRate(env))
    : parseSampleRate(sampleRate, 1.0);

  if (!shouldSampleEvent(effectiveRate, rng)) {
    return { ok: true, sampled: false, written: 0, sampleRate: effectiveRate };
  }
  const row = buildTelemetryRow({ ...entry, sampleRate: effectiveRate });
  pushBounded(telemetryQueue, row);
  if (!flushImmediately && telemetryQueue.length < D1_BATCH_SIZE) {
    return { ok: true, sampled: true, buffered: true, sampleRate: effectiveRate, bufferedCount: telemetryQueue.length };
  }
  const flushed = await flushArchiveQueues(env.DB, { force: flushImmediately });
  return flushed.ok
    ? { ok: true, sampled: true, written: flushed.telemetryWritten, sampleRate: effectiveRate }
    : { ok: false, sampled: true, reason: flushed.reason, sampleRate: effectiveRate };
}

/**
 * Non-blocking retention cleanup for D1 archive tables (called by scheduled cron).
 */
export async function pruneD1Archive(db, { keepDays = D1_DEFAULT_KEEP_DAYS } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    return { ok: false, reason: "no_binding" };
  }
  if (Date.now() < cooldownUntilMs) {
    return { ok: false, reason: lastFailureReason || "cooldown" };
  }
  const safeDays = Math.min(Math.max(Number.parseInt(String(keepDays), 10) || D1_DEFAULT_KEEP_DAYS, 7), 365);
  const cutoffDay = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // S-14 (r120): archive ROWS keep the 90-day retention, but the rotating
  // session hashes inside telemetry_archive follow the privacy policy's
  // 2-day purge: null every hash older than yesterday (keeps today +
  // yesterday, so a day-D hash is gone by D+2). Aggregate counts in the
  // retained rows are unaffected.
  const sessionHashCutoffDay = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  try {
    await db.batch([
      db.prepare("DELETE FROM activity_logs WHERE day_utc < ?").bind(cutoffDay),
      db.prepare("DELETE FROM telemetry_archive WHERE day_utc < ?").bind(cutoffDay),
      db.prepare("UPDATE telemetry_archive SET session_hash = NULL WHERE session_hash IS NOT NULL AND day_utc < ?").bind(sessionHashCutoffDay)
    ]);
    return { ok: true, cutoffDay, sessionHashCutoffDay };
  } catch (err) {
    const reason = recordFailure(err, "pruneD1Archive");
    return { ok: false, reason };
  }
}

/**
 * Verifies D1 schema availability and optionally performs an isolated synthetic
 * write/read/delete probe to confirm end-to-end persistence health.
 */
export async function verifyD1Persistence(db, { probeWrite = false } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    return { ok: false, reason: "no_binding", activityCount: null, telemetryCount: null };
  }
  try {
    let probeOk = null;
    if (probeWrite) {
      const probeId = safeId("probe");
      const nowIso = new Date().toISOString();
      const dayUtc = nowIso.slice(0, 10);
      await db.batch([
        db.prepare(
          `INSERT OR IGNORE INTO activity_logs (id, user_id, event_type, source, path, status, metadata_json, day_utc, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(probeId, null, "d1_probe", "healthcheck", "/internal/d1-probe", "ok", "{}", dayUtc, nowIso),
        db.prepare(
          `INSERT OR IGNORE INTO telemetry_archive (id, day_utc, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class, session_hash, sample_rate, weight, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(probeId, dayUtc, "d1_probe", "/internal/d1-probe", "", "", "", "success", "internal", "unknown", null, 1.0, 1, nowIso)
      ]);
      const readBack = await db.prepare("SELECT id FROM activity_logs WHERE id = ? LIMIT 1").bind(probeId).all();
      probeOk = Array.isArray(readBack?.results) && readBack.results.length === 1;
      await db.batch([
        db.prepare("DELETE FROM activity_logs WHERE id = ?").bind(probeId),
        db.prepare("DELETE FROM telemetry_archive WHERE id = ?").bind(probeId)
      ]);
    }
    const [actCountRes, telCountRes] = await Promise.all([
      db.prepare("SELECT COUNT(*) AS cnt FROM activity_logs").all(),
      db.prepare("SELECT COUNT(*) AS cnt FROM telemetry_archive").all()
    ]);
    return {
      ok: probeWrite ? Boolean(probeOk) : true,
      probeOk,
      activityCount: Number(actCountRes?.results?.[0]?.cnt) || 0,
      telemetryCount: Number(telCountRes?.results?.[0]?.cnt) || 0
    };
  } catch (err) {
    const reason = recordFailure(err, "verifyD1Persistence");
    return { ok: false, reason, detail: lastFailureDetail, activityCount: null, telemetryCount: null };
  }
}

/**
 * Reads an aggregate, zero-PII telemetry archive summary from D1.
 */
export async function queryD1TelemetrySummary(db, days = 30) {
  if (!db || typeof db.prepare !== "function") {
    return { available: false, backend: "d1", reason: "no_binding" };
  }
  const safeDays = Math.min(Math.max(Number.parseInt(String(days), 10) || 30, 1), 90);
  const sinceDay = new Date(Date.now() - (safeDays - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  try {
    const totalsRes = await db
      .prepare(
        `SELECT COUNT(*) AS raw_events,
                COALESCE(SUM(weight), 0) AS weighted_events,
                COUNT(DISTINCT CASE WHEN session_hash IS NOT NULL THEN day_utc || ':' || session_hash END) AS unique_daily_sessions
         FROM telemetry_archive
         WHERE day_utc >= ?`
      )
      .bind(sinceDay)
      .all();
    const byEventRes = await db
      .prepare(
        `SELECT event_type, COUNT(*) AS raw_count, COALESCE(SUM(weight), 0) AS weighted_count
         FROM telemetry_archive
         WHERE day_utc >= ?
         GROUP BY event_type
         ORDER BY weighted_count DESC
         LIMIT 20`
      )
      .bind(sinceDay)
      .all();
    const row = totalsRes?.results?.[0] || {};
    const byEvent = Array.isArray(byEventRes?.results)
      ? byEventRes.results.map(r => ({
          event: r.event_type,
          rawCount: Number(r.raw_count) || 0,
          weightedCount: Number(r.weighted_count) || 0
        }))
      : [];
    const counts = Object.create(null);
    for (const item of byEvent) {
      counts[item.event] = (counts[item.event] || 0) + item.weightedCount;
    }
    const uniqueDailySessions = Number(row.unique_daily_sessions) || 0;
    return {
      available: true,
      backend: "d1",
      windowDays: safeDays,
      sinceDay,
      rawEvents: Number(row.raw_events) || 0,
      weightedEvents: Number(row.weighted_events) || 0,
      uniqueDailySessions,
      byEvent,
      totals: {
        pageViews: counts.page_view || 0,
        routeImpressions: counts.route_impression || 0,
        pricingViews: counts.pricing_view || 0,
        checkoutViews: counts.checkout_view || 0,
        checkoutPlanSelections: counts.checkout_plan_selected || 0,
        checkoutPackSelections: counts.checkout_pack_selected || 0,
        checkoutPackRemovals: counts.checkout_pack_removed || 0,
        checkoutSubmits: counts.checkout_submit || 0,
        checkoutRedirects: counts.checkout_redirect || 0,
        checkoutReturned: counts.checkout_returned || 0,
        signupsCompleted: counts.signup_completed || 0,
        upgradesCompleted: counts.upgrade_completed || 0,
        purchasesCompleted: counts.purchase_completed || 0,
        uniqueDailySessions
      }
    };
  } catch (err) {
    return { available: false, backend: "d1", reason: recordFailure(err) };
  }
}

export async function queryD1ActivityLogs(db, { userId = null, eventType = "", source = "", limit = 50 } = {}) {
  if (!db || typeof db.prepare !== "function") {
    return { available: false, backend: "d1", logs: [] };
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const clauses = [];
  const params = [];
  if (userId) {
    clauses.push("user_id = ?");
    params.push(String(userId));
  }
  if (eventType) {
    clauses.push("event_type = ?");
    params.push(String(eventType));
  }
  if (source) {
    clauses.push("source = ?");
    params.push(String(source));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(safeLimit);
  try {
    const res = await db
      .prepare(
        `SELECT id, user_id, event_type, source, path, status, metadata_json, day_utc, created_at
         FROM activity_logs
         ${where}
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(...params)
      .all();
    return {
      available: true,
      backend: "d1",
      logs: Array.isArray(res?.results) ? res.results : []
    };
  } catch (err) {
    return { available: false, backend: "d1", reason: recordFailure(err), logs: [] };
  }
}
