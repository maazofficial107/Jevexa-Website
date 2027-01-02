import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";

// r160 security fixes: NEW-H1 credit release age guard, NEW-M1 workflow
// schedule cap + 15-minute floor + sweep fairness, NEW-M2 prepared
// client-write-revoke migration, NEW-L2 localhost CORS in production,
// NEW-L4 team invite accept requires confirmed email.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workerSrc = fs.readFileSync(path.join(repoRoot, "worker.js"), "utf8");

const USER_ID = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";
const WORKFLOW_ID = "11111111-2222-4333-8444-555555555555";
const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function harness(overrides = {}) {
  const state = {
    plan: "free",
    user: { id: USER_ID, email: "invitee@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
    reservationRow: null,
    scheduleCount: 0,
    invite: null,
    calls: [],
    ...overrides
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    let body = null;
    try { body = options.body ? JSON.parse(options.body) : null; } catch { body = null; }
    state.calls.push({ url, options, body });
    if (url.pathname === "/auth/v1/user") return Response.json(state.user);
    if (url.pathname.endsWith("/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if (url.pathname === "/rest/v1/user_credits") {
      return Response.json([{ plan: state.plan, balance: 100 }]);
    }
    if (url.pathname === "/rest/v1/credit_reservations") {
      return Response.json(state.reservationRow ? [state.reservationRow] : []);
    }
    if (url.pathname.endsWith("/jevexa_credit_release")) {
      return Response.json({ ok: true, released: true, balance: 100 });
    }
    if (url.pathname === "/rest/v1/workflows") {
      return Response.json([{ id: WORKFLOW_ID }]);
    }
    if (url.pathname === "/rest/v1/workflow_schedules") {
      if ((options.method || "GET") === "POST") {
        return Response.json([{
          id: "22222222-3333-4444-8555-666666666666", workflow_id: WORKFLOW_ID,
          cron: body.cron, timezone: body.timezone, enabled: true,
          next_run_at: body.next_run_at, last_run_at: null, last_status: null,
          created_at: new Date().toISOString(), updated_at: new Date().toISOString()
        }], { status: 201 });
      }
      return Response.json(Array.from({ length: state.scheduleCount }, (_, i) => ({ id: `s${i}` })));
    }
    if (url.pathname === "/rest/v1/team_invites") {
      if ((options.method || "GET") === "PATCH") {
        return Response.json([{ ...state.invite, status: body.status }]);
      }
      return Response.json(state.invite ? [state.invite] : []);
    }
    if (url.pathname === "/rest/v1/team_members") {
      return Response.json([{ id: "m1", email: "invitee@example.com", role: "Member", status: "Active" }]);
    }
    if (url.pathname === "/rest/v1/team_audit_logs") {
      return new Response(null, { status: 201 });
    }
    return Response.json({ ok: true });
  };
  return {
    state,
    restore() { globalThis.fetch = originalFetch; },
    callsTo(suffix, method) {
      return state.calls.filter(c => c.url.pathname.endsWith(suffix)
        && (!method || (c.options.method || "GET") === method));
    }
  };
}

const post = (pathName, body) => new Request(`https://jevexa.test${pathName}`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
  body: JSON.stringify(body)
});

/* ---------------- NEW-H1: credit release age guard ---------------- */

test("NEW-H1: fresh reserved hold cannot be released mid-stream (409 reservation_in_flight)", async () => {
  const requestId = crypto.randomUUID();
  const h = harness({
    reservationRow: { status: "reserved", charged_credits: null, created_at: new Date().toISOString() }
  });
  try {
    const res = await worker.fetch(post("/api/credits/release", { requestId }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 409);
    const payload = await res.json();
    assert.equal(payload.code, "reservation_in_flight");
    assert.equal(payload.released, false);
    assert.equal(h.callsTo("/jevexa_credit_release").length, 0);
    // created_at must be selected for the guard
    assert.match(h.callsTo("/credit_reservations")[0].url.search, /created_at/);
  } finally { h.restore(); }
});

test("NEW-H1: unknown/unparseable created_at refuses fail-closed", async () => {
  for (const created_at of [null, "not-a-date", undefined]) {
    const h = harness({ reservationRow: { status: "reserved", charged_credits: null, created_at } });
    try {
      const res = await worker.fetch(
        post("/api/credits/release", { requestId: crypto.randomUUID() }), { ...baseEnv }, { waitUntil() {} });
      assert.equal(res.status, 409, `created_at=${created_at}`);
      assert.equal((await res.json()).code, "reservation_in_flight");
      assert.equal(h.callsTo("/jevexa_credit_release").length, 0);
    } finally { h.restore(); }
  }
});

test("NEW-H1: stranded hold older than 10 minutes still releases; settled/released/missing unchanged", async () => {
  const old = new Date(Date.now() - 11 * 60_000).toISOString();
  const cases = [
    [{ status: "reserved", charged_credits: null, created_at: old }, 200, true],
    [{ status: "settled", charged_credits: 1.5, created_at: old }, 409, false],
    [{ status: "released", charged_credits: null, created_at: old }, 200, true],
    [null, 404, false]
  ];
  for (const [row, status, released] of cases) {
    const h = harness({ reservationRow: row });
    try {
      const res = await worker.fetch(
        post("/api/credits/release", { requestId: crypto.randomUUID() }), { ...baseEnv }, { waitUntil() {} });
      assert.equal(res.status, status, JSON.stringify(row));
      assert.equal((await res.json()).released, released);
    } finally { h.restore(); }
  }
});

test("NEW-H1 source contract: 600_000ms guard + per-user/IP fail-closed rate limit", () => {
  assert.match(workerSrc, /Date\.now\(\) - createdAtMs < 600_000/);
  assert.match(workerSrc, /allowEdgeRateLimit\(env, "credit_release", user\.id, 60_000, 10/);
  assert.match(workerSrc, /allowEdgeRateLimit\(env, "credit_release_ip"/);
  assert.match(workerSrc, /"credit_release", "credit_release_ip"/); // FAIL_CLOSED set
});

/* ---------------- NEW-M1: schedule cap + interval floor ---------------- */

test("NEW-M1: custom cron firing more often than every 15 minutes is rejected", async () => {
  for (const cron of ["* * * * *", "*/5 * * * *", "*/14 * * * *", "0,14 * * * *", "0,59 * * * *", "0-30/10 * * * *"]) {
    const h = harness();
    try {
      const res = await worker.fetch(
        post("/api/workflows/schedules", { workflowId: WORKFLOW_ID, cron }), { ...baseEnv }, { waitUntil() {} });
      assert.equal(res.status, 400, cron);
      assert.equal((await res.json()).code, "schedule_too_frequent", cron);
      assert.equal(h.callsTo("/workflow_schedules", "POST").length, 0, cron);
    } finally { h.restore(); }
  }
});

test("NEW-M1: presets and >=15-minute cron still work", async () => {
  for (const body of [
    { preset: "every_15_minutes" }, { preset: "hourly" }, { preset: "daily" },
    { cron: "*/15 * * * *" }, { cron: "0,15,30,45 * * * *" }, { cron: "30 9 * * 1" }
  ]) {
    const h = harness();
    try {
      const res = await worker.fetch(
        post("/api/workflows/schedules", { workflowId: WORKFLOW_ID, ...body }), { ...baseEnv }, { waitUntil() {} });
      assert.equal(res.status, 201, JSON.stringify(body));
      assert.equal((await res.json()).ok, true);
    } finally { h.restore(); }
  }
});

test("NEW-M1: per-plan schedule count cap (Free = workflowMaxActive 2)", async () => {
  const h = harness({ plan: "free", scheduleCount: 2 });
  try {
    const res = await worker.fetch(
      post("/api/workflows/schedules", { workflowId: WORKFLOW_ID, preset: "daily" }),
      { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 403);
    const payload = await res.json();
    assert.equal(payload.code, "schedule_limit_reached");
    assert.equal(payload.limit, 2);
    assert.equal(h.callsTo("/workflow_schedules", "POST").length, 0);
  } finally { h.restore(); }

  const h2 = harness({ plan: "pro", scheduleCount: 2 });
  try {
    const res = await worker.fetch(
      post("/api/workflows/schedules", { workflowId: WORKFLOW_ID, preset: "daily" }),
      { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 201); // Pro cap 20 not reached
  } finally { h2.restore(); }
});

test("NEW-M1 source contract: interval validator, cap, sweep fairness", () => {
  assert.match(workerSrc, /const MIN_SCHEDULE_INTERVAL_MINUTES = 15;/);
  assert.match(workerSrc, /function cronMinIntervalMinutes\(parsed\)/);
  assert.match(workerSrc, /const scheduleCap = planCaps\.workflowMaxActive;/);
  assert.match(workerSrc, /code: "schedule_limit_reached"/);
  assert.match(workerSrc, /order=next_run_at\.asc&limit=100/);
  assert.match(workerSrc, /if \(ownerRuns >= 5\) continue;/);
  assert.match(workerSrc, /if \(due\.length >= 20\) break;/);
});

/* ---------------- NEW-M2: prepared migration ---------------- */

test("NEW-M2: migration revokes client writes, keeps select, owner-approved r161", () => {
  const sql = fs.readFileSync(
    path.join(repoRoot, "supabase/migrations/20270101000100_workflow_client_write_revoke.sql"), "utf8");
  assert.match(sql, /Owner-approved 2027-01-01 \(r161\)/);
  assert.match(sql, /revoke all on public\.workflows from public, anon, authenticated;/);
  assert.match(sql, /revoke all on public\.workflow_schedules from public, anon, authenticated;/);
  assert.match(sql, /grant select \(id, owner_id, name, trigger, steps, version, created_at, updated_at\)\s+on public\.workflows to authenticated;/);
  assert.match(sql, /on public\.workflow_schedules to authenticated;/);
  assert.doesNotMatch(sql, /^grant\s+(insert|update|delete)\b[^;]*to authenticated/im);
  assert.doesNotMatch(sql, /^grant\s+select[^;]*,\s*(insert|update|delete)\b[^;]*to authenticated/im);
  assert.match(sql, /drop policy if exists "Owners insert own workflows"/);
  assert.match(sql, /drop policy if exists "Owners delete own workflow_schedules"/);
  assert.match(sql, /create policy "Owners select own workflows"/);
  assert.match(sql, /grant all on public\.workflows to service_role;/);
  assert.match(sql, /'20270101000100'/);
  assert.match(sql, /on conflict \(version\) do nothing/);
  // No money surface.
  assert.doesNotMatch(sql, /user_credits|credit_transactions|polar|pricing/i);
  const readme = fs.readFileSync(path.join(repoRoot, "supabase/migrations/README.md"), "utf8");
  assert.match(readme, /\| 47 \| `20270101000100` \| `supabase\/migrations\/20270101000100_workflow_client_write_revoke\.sql` \| \*\*APPLIED on production 2027-01-01/);
});

/* ---------------- NEW-L2: localhost CORS only outside production ---------------- */

test("NEW-L2: localhost Origin gets no CORS grant in production, allowed in staging", async () => {
  const options = () => new Request("https://jevexa.test/api/workflows/schedules", {
    method: "OPTIONS", headers: { Origin: "http://localhost:3000" }
  });
  const prod = await worker.fetch(options(), { ...baseEnv }, { waitUntil() {} });
  assert.notEqual(prod.headers.get("Access-Control-Allow-Origin"), "http://localhost:3000");
  const staging = await worker.fetch(
    options(), { ...baseEnv, JEVEXA_ENVIRONMENT: "staging" }, { waitUntil() {} });
  assert.equal(staging.headers.get("Access-Control-Allow-Origin"), "http://localhost:3000");
  // Real site origin unaffected in production.
  const site = await worker.fetch(new Request("https://jevexa.test/api/workflows/schedules", {
    method: "OPTIONS", headers: { Origin: "https://jevexaai.com" }
  }), { ...baseEnv }, { waitUntil() {} });
  assert.equal(site.headers.get("Access-Control-Allow-Origin"), "https://jevexaai.com");
});

test("NEW-L2 source contract: env threaded to every CORS call site", () => {
  assert.match(workerSrc, /function resolveAllowedCorsOrigin\(request, env\)/);
  assert.match(workerSrc, /environment !== "production"/);
  assert.doesNotMatch(workerSrc, /resolveAllowedCorsOrigin\(request\)/);
  assert.doesNotMatch(workerSrc, /applyStrictCors\([^)]*, request\);/);
});

/* ---------------- NEW-L4: invite accept needs confirmed email ---------------- */

const inviteRow = () => ({
  id: "33333333-4444-4555-8666-777777777777",
  workspace_user_id: "44444444-5555-4666-8777-888888888888",
  member_id: null, email: "invitee@example.com", role: "Member",
  status: "pending", expires_at: new Date(Date.now() + 86400_000).toISOString()
});
const TOKEN = "a".repeat(40);

test("NEW-L4: accept with unconfirmed email is refused before claiming the invite", async () => {
  const h = harness({
    invite: inviteRow(),
    user: { id: USER_ID, email: "invitee@example.com", email_confirmed_at: null }
  });
  try {
    const res = await worker.fetch(
      post("/api/team/invite/accept", { token: TOKEN }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "email_not_confirmed");
    assert.equal(h.callsTo("/team_invites", "PATCH").length, 0);
  } finally { h.restore(); }
});

test("NEW-L4: accept with confirmed email proceeds; decline needs no confirmation", async () => {
  const h = harness({ invite: inviteRow() });
  try {
    const res = await worker.fetch(
      post("/api/team/invite/accept", { token: TOKEN }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
  } finally { h.restore(); }

  const h2 = harness({
    invite: inviteRow(),
    user: { id: USER_ID, email: "invitee@example.com", email_confirmed_at: null }
  });
  try {
    const res = await worker.fetch(
      post("/api/team/invite/decline", { token: TOKEN }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
  } finally { h2.restore(); }
});
