import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  WELCOME_CREDITS,
  WELCOME_DAILY_CAP,
  WELCOME_NOTIFICATION_TITLE,
  clampWelcomeCap,
  formatWelcomeCountdown,
  localResetLabel,
  nextUtcMidnight,
  planWelcomeAllocations,
  utcDayKey,
  welcomeClaimDecision,
  welcomeCountdown,
  welcomeLedgerReference,
  welcomeNotificationDedupeKey,
  welcomePendingResponse,
  welcomeResetAtIso,
} from "../welcome-queue.mjs";

// Batch 4 (r179): welcome-credit queue DB + logic. Static SQL assertions
// over migration #51 + pure-logic simulation of welcome-queue.mjs.
// NOTE: no local Postgres in this environment, so the SQL itself is
// NOT executed here; coordinator rehearses it rolled-back on a
// disposable DB after a verified backup before applying #51.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sql = fs.readFileSync(path.join(
  repoRoot, "supabase/migrations/20270102000400_welcome_credit_queue.sql"), "utf8");
const readme = fs.readFileSync(
  path.join(repoRoot, "supabase/migrations/README.md"), "utf8");

const NOW = new Date("2027-01-02T17:54:07.000Z"); // 22:54 PKT
const queued = (n, extra = {}) => ({
  user_id: `user-${String(n).padStart(4, "0")}`,
  queued_at: new Date(Date.UTC(2027, 0, 2, 0, 0, n)).toISOString(),
  eligible_after: "2027-01-02T00:00:00.000Z",
  ...extra,
});

// ---------- pure logic: constants + cap clamp ----------

test("owner truth constants: 100 credits, 500/day ceiling, exact title", () => {
  assert.equal(WELCOME_CREDITS, 100);
  assert.equal(WELCOME_DAILY_CAP, 500);
  assert.equal(WELCOME_NOTIFICATION_TITLE,
    "Your 100 Welcome Credits Have Been Added!");
  assert.equal(welcomeLedgerReference("u1"), "signup:u1");
  assert.equal(welcomeNotificationDedupeKey("u1"), "welcome_allocated:u1");
});

test("cap clamp: never above 500, never below 0, junk falls back to 500", () => {
  assert.equal(clampWelcomeCap(500), 500);
  assert.equal(clampWelcomeCap(501), 500);
  assert.equal(clampWelcomeCap(100000), 500);
  assert.equal(clampWelcomeCap(2), 2);
  assert.equal(clampWelcomeCap(0), 0);
  assert.equal(clampWelcomeCap(-5), 0);
  assert.equal(clampWelcomeCap(undefined), 500);
  assert.equal(clampWelcomeCap("nope"), 500);
});

// ---------- pure logic: UTC reset / countdown / timezone ----------

test("nextUtcMidnight + utcDayKey are pure UTC", () => {
  assert.equal(utcDayKey(NOW), "2027-01-02");
  assert.equal(welcomeResetAtIso(NOW), "2027-01-03T00:00:00.000Z");
  assert.equal(nextUtcMidnight(new Date("2027-01-03T00:00:00.000Z")).toISOString(),
    "2027-01-04T00:00:00.000Z");
  assert.equal(welcomeResetAtIso(new Date("2027-12-31T23:59:59.000Z")),
    "2028-01-01T00:00:00.000Z");
});

test("countdown to reset, expired at/after reset", () => {
  const c = welcomeCountdown(NOW);
  assert.equal(c.hours, 6);
  assert.equal(c.minutes, 5);
  assert.equal(c.seconds, 53);
  assert.equal(c.expired, false);
  assert.equal(formatWelcomeCountdown(c), "06:05:53");
  const done = welcomeCountdown(
    new Date("2027-01-03T00:00:01.000Z"), "2027-01-03T00:00:00.000Z");
  assert.equal(done.expired, true);
  assert.equal(formatWelcomeCountdown(done), "00:00:00");
});

test("fake timezone changes the label, never the allocation day", () => {
  const reset = welcomeResetAtIso(NOW);
  const karachi = localResetLabel(reset, "en-GB", "Asia/Karachi");
  const newYork = localResetLabel(reset, "en-GB", "America/New_York");
  const kiritimati = localResetLabel(reset, "en-GB", "Pacific/Kiritimati");
  assert.notEqual(karachi, newYork);
  assert.notEqual(karachi, kiritimati);
  // Same instant, same UTC day/reset/plan regardless of viewer zone.
  for (const tz of ["Asia/Karachi", "America/New_York", "Pacific/Kiritimati"]) {
    void localResetLabel(reset, "en-GB", tz);
    assert.equal(utcDayKey(NOW), "2027-01-02");
    assert.equal(welcomeResetAtIso(NOW), "2027-01-03T00:00:00.000Z");
    const plan = planWelcomeAllocations({
      queue: [queued(1), queued(2)], grantedToday: 499, now: NOW,
    });
    assert.deepEqual(plan.allocate, ["user-0001"]);
    assert.deepEqual(plan.carryOver, ["user-0002"]);
    assert.equal(plan.grant_day, "2027-01-02");
  }
});

// ---------- pure logic: pending shape + claim decision ----------

test("pendingResponse shape matches the RPC/bootstrap contract", () => {
  const r = welcomePendingResponse({ now: NOW, position: 3, grantedToday: 500 });
  assert.deepEqual(Object.keys(r).sort(), [
    "balance", "cap", "credits", "eligible_after", "granted_today",
    "message_key", "monthly_allowance", "ok", "plan", "position",
    "provisioned", "queued_at", "reason", "reset_at", "status",
  ]);
  assert.equal(r.status, "pending");
  assert.equal(r.provisioned, false);
  assert.equal(r.balance, 0);
  assert.equal(r.credits, 100);
  assert.equal(r.reset_at, "2027-01-03T00:00:00.000Z");
  assert.equal(r.eligible_after, r.reset_at);
  assert.equal(r.cap, 500);
});

test("cap=2 analogue of 500/501: first two grant, third queues pending", () => {
  let grantedToday = 0;
  const decisions = [];
  for (let i = 0; i < 3; i += 1) {
    const d = welcomeClaimDecision({
      eligibility: "eligible", pendingQueue: [], grantedToday, cap: 2, now: NOW,
    });
    decisions.push(d.status);
    if (d.status === "granted") grantedToday += 1;
  }
  assert.deepEqual(decisions, ["granted", "granted", "pending"]);
});

test("FIFO fairness: free slot but queue ahead -> newcomer queues behind", () => {
  const d = welcomeClaimDecision({
    eligibility: "eligible",
    pendingQueue: [queued(1, { reason: "daily_cap_reached" })],
    grantedToday: 0, cap: 500, now: NOW,
  });
  assert.equal(d.status, "pending");
  // Unconfirmed-email rows do not block the line.
  const d2 = welcomeClaimDecision({
    eligibility: "eligible",
    pendingQueue: [queued(1, { reason: "email_unconfirmed" })],
    grantedToday: 0, cap: 500, now: NOW,
  });
  assert.equal(d2.status, "granted");
});

test("claim decision: paid/existing unaffected, domain rejected, unconfirmed queues", () => {
  for (const eligibility of ["paid_plan", "has_transactions", "has_balance"]) {
    const d = welcomeClaimDecision({ eligibility, now: NOW });
    assert.equal(d.status, "not_eligible", eligibility);
    assert.equal(d.provisioned, false);
  }
  assert.equal(welcomeClaimDecision(
    { eligibility: "already_granted", now: NOW }).status, "already_granted");
  assert.equal(welcomeClaimDecision(
    { eligibility: "domain_changed", now: NOW }).status, "rejected");
  const unconfirmed = welcomeClaimDecision(
    { eligibility: "email_unconfirmed", now: NOW });
  assert.equal(unconfirmed.status, "pending");
  assert.equal(unconfirmed.reason, "email_unconfirmed");
});

// ---------- pure logic: allocation batch planning ----------

test("carry-over 700 queued / 500 cap: 500 allocate FIFO, 200 carry over", () => {
  const queue = Array.from({ length: 700 }, (_, i) => queued(i + 1));
  const plan = planWelcomeAllocations({
    queue, grantedToday: 0, cap: 500, limit: 500, now: NOW,
  });
  assert.equal(plan.allocate.length, 500);
  assert.equal(plan.allocate[0], "user-0001");
  assert.equal(plan.allocate[499], "user-0500");
  assert.equal(plan.carryOver.length, 200);
  assert.equal(plan.carryOver[0], "user-0501");
  assert.equal(plan.granted_today, 500);
  assert.equal(plan.remaining_pending, 200);
  assert.equal(plan.reset_at, "2027-01-03T00:00:00.000Z");
  // Next UTC day: the carried 200 allocate, nobody twice.
  const nextDay = planWelcomeAllocations({
    queue: queue.slice(500).map((r) => ({
      ...r, eligible_after: "2027-01-03T00:00:00.000Z",
    })),
    grantedToday: 0, cap: 500, limit: 500,
    now: new Date("2027-01-03T00:05:00.000Z"),
  });
  assert.equal(nextDay.allocate.length, 200);
  assert.equal(new Set([...plan.allocate, ...nextDay.allocate]).size, 700);
});

test("duplicate/concurrent planning: same user twice plans one grant", () => {
  const plan = planWelcomeAllocations({
    queue: [queued(1), queued(1), queued(2), queued(1)],
    grantedToday: 0, cap: 500, now: NOW,
  });
  assert.deepEqual(plan.allocate, ["user-0001", "user-0002"]);
  // Replaying the same batch after allocation (grantedToday moved) with
  // already_granted rechecks grants nobody again.
  const replay = planWelcomeAllocations({
    queue: [queued(1, { eligibility: "already_granted" }),
            queued(2, { eligibility: "already_granted" })],
    grantedToday: 2, cap: 500, now: NOW,
  });
  assert.deepEqual(replay.allocate, []);
  assert.equal(replay.terminal.length, 2);
  assert.ok(replay.terminal.every((t) => t.status === "allocated"));
});

test("paid cancels, domain rejects, unconfirmed skips without consuming slot", () => {
  const plan = planWelcomeAllocations({
    queue: [
      queued(1, { eligibility: "paid_plan" }),
      queued(2, { eligibility: "domain_changed" }),
      queued(3, { eligibility: "email_unconfirmed" }),
      queued(4, { eligibility: "has_transactions" }),
      queued(5),
    ],
    grantedToday: 499, cap: 500, now: NOW,
  });
  assert.deepEqual(plan.allocate, ["user-0005"]); // last slot, FIFO among eligible
  assert.deepEqual(plan.terminal.map((t) => [t.user_id, t.status]), [
    ["user-0001", "cancelled"],
    ["user-0002", "rejected"],
    ["user-0004", "cancelled"],
  ]);
  assert.deepEqual(plan.skipped,
    [{ user_id: "user-0003", reason: "email_unconfirmed" }]);
  assert.equal(plan.granted_today, 500);
});

test("batch limit + not-yet-eligible rows defer, cap still hard", () => {
  const plan = planWelcomeAllocations({
    queue: [queued(1), queued(2),
            queued(3, { eligible_after: "2027-01-03T00:00:00.000Z" })],
    grantedToday: 0, cap: 9999, limit: 1, now: NOW,
  });
  assert.equal(plan.cap, 500);
  assert.deepEqual(plan.allocate, ["user-0001"]);
  assert.deepEqual(plan.deferred.sort(), ["user-0002", "user-0003"]);
});

// ---------- static SQL assertions: migration #51 ----------

test("SQL: tables, columns, status check, FIFO + unread indexes", () => {
  assert.match(sql, /create table if not exists public\.welcome_credit_queue/);
  assert.match(sql, /user_id uuid primary key references auth\.users\(id\) on delete cascade/);
  assert.match(sql, /check \(status in \('pending', 'allocated', 'rejected', 'cancelled'\)\)/);
  for (const col of ["reason", "queued_at", "eligible_after", "allocated_at",
    "allocation_day", "attempts", "last_error", "guard_domain",
    "notified_at", "notification_seen_at"]) {
    assert.match(sql, new RegExp(`\\b${col}\\b`), col);
  }
  assert.match(sql, /welcome_credit_queue_pending_fifo_idx[\s\S]*?\(queued_at, user_id\)\s*\n\s*where status = 'pending'/);
  assert.match(sql, /create table if not exists public\.welcome_daily_counter/);
  assert.match(sql, /grant_day date primary key/);
  assert.match(sql, /granted_count integer not null default 0 check \(granted_count >= 0\)/);
  assert.match(sql, /create table if not exists public\.notifications/);
  assert.match(sql, /unique \(user_id, dedupe_key\)/);
  assert.match(sql, /payload jsonb/);
  assert.match(sql, /read_at timestamptz/);
});

test("SQL: RLS on, client grants revoked, service-role only", () => {
  for (const t of ["welcome_credit_queue", "welcome_daily_counter", "notifications"]) {
    assert.match(sql, new RegExp(
      `alter table public\\.${t} enable row level security`));
  }
  assert.match(sql, /revoke all on public\.welcome_credit_queue,[\s\S]*?from public, anon, authenticated/);
  assert.match(sql, /grant all on public\.welcome_credit_queue,[\s\S]*?to service_role/);
  assert.doesNotMatch(sql, /create policy/i);
  assert.doesNotMatch(sql, /grant (all|select|insert|update|delete)[^;]*to (anon|authenticated)/i);
});

test("SQL: cap hard-clamped to 500 in claim and process", () => {
  const clamps = sql.match(
    /least\(greatest\(coalesce\(p_cap, 500\), 0\), 500\)/g) ?? [];
  assert.equal(clamps.length, 2);
  assert.match(sql, /jevexa_welcome_claim_or_queue\(\s*\n\s*p_user_id uuid,\s*\n\s*p_cap integer default 500/);
  assert.match(sql, /jevexa_welcome_queue_process\(\s*\n\s*p_limit integer default 100,\s*\n\s*p_cap integer default 500/);
});

test("SQL: advisory lock, FIFO, skip locked, counter FOR UPDATE, UTC day", () => {
  const locks = sql.match(/pg_advisory_xact_lock\(\s*\n\s*pg_catalog\.hashtextextended\('jevexa_welcome_queue', 0\)\)/g) ?? [];
  assert.equal(locks.length, 2);
  assert.match(sql, /order by q\.queued_at asc, q\.user_id asc[\s\S]*?for update skip locked/);
  assert.match(sql, /from public\.welcome_daily_counter c\s*\n\s*where c\.grant_day = v_day for update/);
  assert.match(sql, /\(pg_catalog\.now\(\) at time zone 'utc'\)::date/);
  assert.match(sql, /\(\(v_day \+ 1\)::timestamp at time zone 'utc'\)/);
  // FIFO fairness: pending ahead blocks a newcomer; unconfirmed does not.
  assert.match(sql, /coalesce\(q\.reason, ''\) <> 'email_unconfirmed'/);
  assert.match(sql, /not v_pending_ahead\s*\n\s*and v_granted_today < v_cap/);
});

test("SQL: eligibility recheck (free, balance, zero tx, welcome, confirmed, domain)", () => {
  assert.match(sql, /jevexa_welcome_eligibility/);
  assert.match(sql, /email_confirmed_at/);
  assert.match(sql, /coalesce\(v_plan, 'free'\) <> 'free'/);
  assert.match(sql, /coalesce\(v_balance, 0\) > 0/);
  assert.match(sql, /t\.reference = 'signup:' \|\| p_user_id::text/);
  assert.match(sql, /split_part\(coalesce\(v_email, ''\), '@', 2\)/);
  for (const reason of ["already_granted", "paid_plan", "has_transactions",
    "has_balance", "email_unconfirmed", "domain_changed", "user_not_found"]) {
    assert.match(sql, new RegExp(`'${reason}'`), reason);
  }
});

test("SQL: atomic grant 100 + signup ledger + counter in one transaction", () => {
  assert.match(sql, /'signup:' \|\| p_user_id::text, 'welcome', null, 'settled'/);
  assert.match(sql, /on conflict \(user_id, reference\) do nothing/);
  assert.match(sql, /set balance = balance \+ 100/);
  assert.match(sql, /granted_count = public\.welcome_daily_counter\.granted_count \+ 1/);
  assert.match(sql, /^begin;/m);
  assert.match(sql, /^commit;/m);
});

test("SQL: process terminal handling, carry-over, deduped exact notification", () => {
  assert.match(sql, /set status = 'rejected', reason = 'domain_changed'/);
  assert.match(sql, /set status = 'cancelled', reason = v_eligibility/);
  assert.match(sql, /set eligible_after = v_reset,\s*\n\s*reason = 'daily_cap_reached'/);
  assert.match(sql, /'welcome_allocated:' \|\| v_row\.user_id::text/);
  assert.match(sql, /'title_key', 'welcome_credits_added'/);
  const titles = sql.match(
    /'Your 100 Welcome Credits Have Been Added!'/g) ?? [];
  assert.equal(titles.length, 2); // claim-from-queue + cron process
  assert.match(sql, /attempts = attempts \+ 1/);
  assert.match(sql, /notified_at = v_now/);
});

test("SQL: unique ledger index with duplicate precheck, no data deletion", () => {
  assert.match(sql, /group by user_id, reference\s*\n\s*having pg_catalog\.count\(\*\) > 1/);
  assert.match(sql, /raise exception 'duplicate credit_transactions \(user_id, reference\) rows exist; reconcile manually before #51 \(no rows were deleted\)'/);
  assert.match(sql, /create unique index if not exists credit_transactions_user_reference_uidx\s*\n\s*on public\.credit_transactions \(user_id, reference\)/);
  assert.doesNotMatch(sql, /delete from public\.credit_transactions/i);
  assert.doesNotMatch(sql, /update public\.credit_transactions/i);
});

test("SQL: security definer + empty search_path + grants on every RPC", () => {
  const definers = sql.match(/security definer\s*\nset search_path = ''/g) ?? [];
  assert.equal(definers.length, 6);
  for (const fn of [
    "jevexa_welcome_claim_or_queue\\(uuid, integer, text\\)",
    "jevexa_welcome_queue_process\\(integer, integer\\)",
    "jevexa_welcome_status\\(uuid\\)",
    "jevexa_welcome_notification_ack\\(uuid\\)",
  ]) {
    assert.match(sql, new RegExp(`revoke all on function public\\.${fn}\\s*\\n\\s*from public, anon, authenticated`));
    assert.match(sql, new RegExp(`grant execute on function public\\.${fn}\\s*\\n\\s*to service_role`));
  }
  // Internal helpers: nobody via API, not even service_role.
  assert.match(sql, /revoke all on function public\.jevexa_welcome_eligibility\(uuid, text\)\s*\n\s*from public, anon, authenticated, service_role/);
  assert.match(sql, /revoke all on function public\.jevexa_welcome_grant\(uuid, date\)\s*\n\s*from public, anon, authenticated, service_role/);
});

test("SQL: numbering truth — requires #49 only, #50 superseded, ledger #51", () => {
  assert.match(sql, /where version = '20270102000200'/);
  assert.match(sql, /SUPERSEDED\/DUPLICATE for production/);
  assert.match(sql, /'20270102000400',\s*\n\s*'supabase\/migrations\/20270102000400_welcome_credit_queue\.sql'/);
  assert.match(sql, /on conflict \(version\) do nothing/);
  assert.match(sql, /Rollback notes/);
});

test("README: 52 numbered, #50 superseded for prod, #51 queue row present", () => {
  assert.match(readme, /\*\*52 numbered migrations\*\*/);
  assert.match(readme, /## Canonical sequence \(52 migrations\)/);
  assert.match(readme, /\| 50 \| `20270102000300` \|.*\*\*SUPERSEDED\/DUPLICATE for production — do NOT apply there\*\*/);
  assert.match(readme, /\| 51 \| `20270102000400` \| `supabase\/migrations\/20270102000400_welcome_credit_queue\.sql` \|/);
  assert.match(readme, /production ledger\s*\n?then holds \*\*50 rows\*\* ending `20270102000400`/);
  const rows = readme.split("\n")
    .filter((l) => /^\|\s*\d+\s*\|\s*`\d{14}`/.test(l));
  assert.equal(rows.length, 52);
});
