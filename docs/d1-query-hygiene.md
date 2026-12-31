# D1 Query Hygiene — jevexa-archive-db

Rules for every query against the only D1 database (`jevexa-archive-db`,
binding `DB` on worker `jevexa-website`). Written after the r162 quota
incident (2026-12-31: 4.59M of the 5M free daily rows_read burned by an
every-minute prune rescan) and the r163 hardening audit. Guardrail tests:
`tests/d1-query-hygiene.test.mjs` — if you break a rule below, they fail.

## Tables and growth

| Table | Rows | Retention | Notes |
|---|---|---|---|
| `telemetry_archive` | grows with traffic | 90 days, hourly prune | `session_hash` nulled after ~2 days (day D gone by D+2) |
| `activity_logs` | grows with traffic + actions | 90 days, hourly prune | one row per telemetry event plus per action |
| `telemetry_daily_summary` | days × events × paths | 90 days | aggregate only, MAX-guarded upsert, PK `(day_utc, event_type, path)` |

## Budget math (free tier)

- Free limits: **5M rows_read/day, 100k rows_written/day**.
- A query touching N rows every minute costs **1440 × N rows/day**.
  N = 2,300 already-nulled rows was the r162 incident (3.3M/day).
- Hourly costs 24 × N/day; daily costs N/day. Frequency is the
  multiplier that kills quota, not table size alone.
- Every index on a table adds write cost to every INSERT/DELETE on it.
  An index must pay for itself with a real query; check
  `EXPLAIN QUERY PLAN` shows `SEARCH ... USING INDEX`, not `SCAN`.
- `rows_read` counts index entries scanned too — a covering index
  saves latency, not necessarily quota. Reducing rows touched or
  frequency is the real fix.

## Rules

1. **Index-backed bound on growing tables.** Every SELECT/UPDATE/DELETE
   on `telemetry_archive`/`activity_logs` carries a `day_utc` range,
   an `id = ?`, or a `LIMIT` backed by an index whose leading column
   matches the `ORDER BY`. No bare `COUNT(*)` on a growing table —
   bound it by the retention window.
2. **Aggregations only in cron.** `GROUP BY` over archive days runs in
   the hourly maintenance (`pruneD1Archive`), never on a write or
   request path. The daily-summary refresh is called from prune only,
   before hashes are nulled, over a narrow (~4-day) window. Today's
   summary may lag up to an hour; admin totals read the archive, so
   nothing user-visible is stale.
3. **Partial indexes for purge predicates.** A purge that targets a
   shrinking subset (`session_hash IS NOT NULL AND day_utc < ?`) gets a
   partial index on exactly that predicate, so already-processed rows
   are never rescanned.
4. **Cap admin windows server-side.** `days` ≤ 90, activity `limit`
   ≤ 200, filter strings length-capped — enforced in `d1-archive.mjs`,
   not trusted from the client. Admin auth runs before any D1 work,
   and `HEAD` returns before any scan.
5. **No DDL on read paths.** `CREATE TABLE IF NOT EXISTS` belongs in
   `schema_d1.sql` and the cron refresh, never in a GET handler.
6. **One scan per question.** If totals and a breakdown come from the
   same window, derive both from one `GROUP BY` in JS instead of
   scanning the window once per aggregate (r163 admin summary).
7. **Writes are batched and bounded.** Buffer ≤ 200, batch ≤ 25,
   flush ≤ 10 batches. Do not add per-row `prepare`/`batch` loops.
8. **Check before shipping a query.** Run `EXPLAIN QUERY PLAN` against
   prod (rows_read ≈ 0, safe near quota) and check D1 insights for the
   top queries by rows_read. Never load-test or `COUNT(*)` prod to
   "see how big it is".

## 10x / 100x growth checklist

Before traffic grows into a query, estimate rows touched at 10x and
100x current daily volume and multiply by its frequency:

- Per-request insert: writes scale linearly; watch the 100k/day write
  cap first (each telemetry event = 1 telemetry row + 1 activity row,
  plus one index entry per index on each table). Sampling rates
  (`D1_*_SAMPLE_RATE`) are the lever, not code.
- Hourly prune/refresh: touches ~1 day of rows (deletes) and ~4 days
  (refresh). At 100x that is the first place to chunk deletes or
  narrow the refresh window further.
- Admin summary: one window scan (≤ 90 days) per view, auth-gated.
  At 100x a single 90-day view can cost ~1M+ rows_read — switch
  historical days to `telemetry_daily_summary` reads before then,
  keeping the archive scan for today only.
- If a query's daily cost would exceed ~5% of either quota at 10x,
  redesign it before shipping, not after the quota alert.

## Deliberately left as-is (r163 audit)

- Prune `DELETE ... WHERE day_utc < ?` is unbounded but index-backed;
  normally it deletes one day of rows once, then matches nothing.
  Chunking would not reduce total rows touched, only spread them.
- `idx_telemetry_archive_created` / `idx_telemetry_archive_path_day`
  have no in-repo query today but may serve ad-hoc analytics; dropping
  them saves a little write quota and is reversible, but was not done
  without confirming no external reader uses them.
- Single-row flushes on request paths (`flushImmediately`) trade write
  efficiency for durability across isolate eviction. Kept.
