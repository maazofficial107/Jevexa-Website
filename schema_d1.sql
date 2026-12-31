-- ==============================================================================
-- JEVEXA Cloudflare D1 Hybrid Archive Schema (`DB` -> `jevexa-archive-db`)
-- ==============================================================================
-- Purpose:
--   Offload high-volume activity logs, privacy-safe telemetry events, and
--   service/history audit records from Supabase Postgres into Cloudflare D1.
--   Auth, users, profiles, credits, and billing remain in Supabase.
--
-- Idempotent: Safe to run multiple times via `wrangler d1 execute --file`.
-- Pseudonymous identifiers only: activity_logs may store Supabase user_id UUID
-- and stripped route path (no query strings). Never store emails, names, raw IPs,
-- passwords, tokens, prompts, or binary payloads in D1.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  event_type TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'worker',
  path TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  day_utc TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_day_event
  ON activity_logs (day_utc, event_type);

CREATE INDEX IF NOT EXISTS idx_activity_logs_user_created
  ON activity_logs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_logs_source_created
  ON activity_logs (source, created_at DESC);

-- r163 D1 hardening: queryD1ActivityLogs orders by created_at DESC with
-- optional filters; without this index the unfiltered/event-filtered
-- query was a full SCAN + sort (EXPLAIN-verified on prod). Reversible
-- via DROP INDEX idx_activity_logs_created.
CREATE INDEX IF NOT EXISTS idx_activity_logs_created
  ON activity_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS telemetry_archive (
  id TEXT PRIMARY KEY,
  day_utc TEXT NOT NULL,
  event_type TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '/',
  plan TEXT NOT NULL DEFAULT '',
  cycle TEXT NOT NULL DEFAULT '',
  pack TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  referrer_host TEXT NOT NULL DEFAULT 'direct',
  device_class TEXT NOT NULL DEFAULT 'unknown',
  session_hash TEXT,
  sample_rate REAL NOT NULL DEFAULT 1.0,
  weight INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_telemetry_archive_day_event
  ON telemetry_archive (day_utc, event_type);

CREATE INDEX IF NOT EXISTS idx_telemetry_archive_path_day
  ON telemetry_archive (path, day_utc);

CREATE INDEX IF NOT EXISTS idx_telemetry_archive_created
  ON telemetry_archive (created_at DESC);

-- Partial index for the session-hash purge (r162 D1 quota fix): the hourly
-- prune nulls hashes with `WHERE session_hash IS NOT NULL AND day_utc < ?`.
-- Without this index that UPDATE scanned every already-nulled row on each
-- run (millions of wasted D1 rows_read/day); the partial index only holds
-- rows that still carry a hash, so the purge touches just those.
CREATE INDEX IF NOT EXISTS idx_telemetry_archive_hash_purge
  ON telemetry_archive (day_utc)
  WHERE session_hash IS NOT NULL;

-- Durable daily aggregate (r143): aggregate counts only, no hashes/IPs/PII.
-- Written idempotently in code (d1-archive.mjs) before session hashes are
-- purged; '__all__' row holds the day's total unique sessions.
-- unique_sessions is NULL when hashes were already purged (unknown).
CREATE TABLE IF NOT EXISTS telemetry_daily_summary (
  day_utc TEXT NOT NULL,
  event_type TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  hits INTEGER NOT NULL DEFAULT 0,
  weighted_hits INTEGER NOT NULL DEFAULT 0,
  unique_sessions INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day_utc, event_type, path)
);

-- No separate (day_utc) index on telemetry_daily_summary: the PRIMARY
-- KEY (day_utc, event_type, path) already leads with day_utc, and the
-- redundant index was never applied to prod (r163 audit).
