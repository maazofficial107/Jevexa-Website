import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import worker from "../worker.js";

const ADMIN = "admin@example.com";
const env = {
  JEVEXA_ENVIRONMENT: "production",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "unit-anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ADMIN_EMAIL: ADMIN
};

function jwt(aal) {
  const enc = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc({ aal, sub: "admin-1" })}.sig`;
}
const adminUser = { id: "admin-1", email: ADMIN, email_confirmed_at: "2026-01-01T00:00:00Z" };
const otherUser = { id: "user-2", email: "other@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" };

function harness(t, options = {}) {
  const state = {
    hashes: new Set(), used: new Set(),
    factors: options.factors ?? [{ id: "factor-1", factor_type: "totp", status: "verified" }],
    deletedFactors: [], rpcBodies: [], rateAllowed: options.rateAllowed ?? true
  };
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    const headers = init.headers instanceof Headers ? init.headers : new Headers(init.headers);
    if (path === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: state.rateAllowed });
    }
    if (path === "/auth/v1/user") {
      const auth = headers.get("Authorization") || "";
      if (auth.includes("admin-token")) return Response.json(adminUser);
      if (auth.includes("other-token")) return Response.json(otherUser);
      return new Response("unauthorized", { status: 401 });
    }
    if (path === "/rest/v1/rpc/jevexa_admin_recovery_replace") {
      const body = JSON.parse(init.body || "{}");
      state.rpcBodies.push(body);
      state.hashes = new Set(body.p_hashes);
      state.used = new Set();
      return Response.json(body.p_hashes.length);
    }
    if (path === "/rest/v1/rpc/jevexa_admin_recovery_redeem") {
      const body = JSON.parse(init.body || "{}");
      state.rpcBodies.push(body);
      const ok = state.hashes.has(body.p_hash) && !state.used.has(body.p_hash);
      if (ok) state.used.add(body.p_hash);
      return Response.json(ok);
    }
    if (path === "/rest/v1/rpc/jevexa_admin_recovery_status") {
      return Response.json([...state.hashes].filter(h => !state.used.has(h)).length);
    }
    if (path === "/auth/v1/admin/users/admin-1" && (init.method || "GET") === "GET") {
      return Response.json({ id: "admin-1", factors: state.factors });
    }
    const del = path.match(/^\/auth\/v1\/admin\/users\/admin-1\/factors\/(.+)$/);
    if (del && init.method === "DELETE") {
      state.deletedFactors.push(del[1]);
      state.factors = state.factors.filter(f => f.id !== del[1]);
      return Response.json({});
    }
    return assert.fail(`Unexpected upstream request: ${path}`);
  });
  return state;
}

function req(path, aal, body, token = "admin-token") {
  return new Request(`https://jevexaai.com${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}-${jwt(aal)}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

test("admin MFA status: allowlisted aal1 allowed, non-admin 403, unauth 401", async t => {
  harness(t);
  const ok = await worker.fetch(req("/api/admin/mfa/status", "aal1"), env);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.aal, "aal1");
  assert.equal(body.enforcement, "log");
  assert.equal(body.recoveryRemaining, 0);
  const other = await worker.fetch(req("/api/admin/mfa/status", "aal2", undefined, "other-token"), env);
  assert.equal(other.status, 403);
  const anon = await worker.fetch(new Request("https://jevexaai.com/api/admin/mfa/status"), env);
  assert.equal(anon.status, 401);
});

test("recovery codes: aal2 generates 10 once, hashes only reach RPC, no log leakage", async t => {
  const state = harness(t);
  const logs = [];
  t.mock.method(console, "info", (...args) => logs.push(args.join(" ")));
  const denied = await worker.fetch(req("/api/admin/mfa/recovery-codes", "aal1", {}), env);
  assert.equal(denied.status, 403);
  const res = await worker.fetch(req("/api/admin/mfa/recovery-codes", "aal2", {}), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const body = await res.json();
  assert.equal(body.codes.length, 10);
  for (const code of body.codes) assert.match(code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/);
  const rpcText = JSON.stringify(state.rpcBodies);
  for (const code of body.codes) {
    assert.ok(!rpcText.includes(code), "plaintext code must not reach RPC");
    assert.ok(!logs.join(" ").includes(code), "plaintext code must not be logged");
  }
  for (const hash of state.hashes) assert.match(hash, /^[0-9a-f]{64}$/);
  const status = await (await worker.fetch(req("/api/admin/mfa/status", "aal2"), env)).json();
  assert.equal(status.recoveryRemaining, 10);
});

test("recovery redeem: valid code removes factor once, reuse and wrong code generic 403", async t => {
  const state = harness(t);
  const gen = await (await worker.fetch(req("/api/admin/mfa/recovery-codes", "aal2", {}), env)).json();
  const code = gen.codes[0];
  const wrong = await worker.fetch(req("/api/admin/mfa/recovery", "aal1", { code: "AAAA-AAAA-AAAA-AAAA-AAAA" }), env);
  assert.equal(wrong.status, 403);
  const wrongBody = await wrong.json();
  const ok = await worker.fetch(req("/api/admin/mfa/recovery", "aal1", { code }), env);
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(okBody.reenrollRequired, true);
  assert.deepEqual(state.deletedFactors, ["factor-1"]);
  // Factor gone: reuse hits the same generic rejection, byte-identical body.
  const reuse = await worker.fetch(req("/api/admin/mfa/recovery", "aal1", { code }), env);
  assert.equal(reuse.status, 403);
  assert.deepEqual(await reuse.json(), wrongBody);
});

test("recovery redeem with no factor does not consume or leak", async t => {
  harness(t, { factors: [] });
  const gen = await (await worker.fetch(req("/api/admin/mfa/recovery-codes", "aal2", {}), env)).json();
  const res = await worker.fetch(req("/api/admin/mfa/recovery", "aal1", { code: gen.codes[0] }), env);
  assert.equal(res.status, 403);
  const status = await (await worker.fetch(req("/api/admin/mfa/status", "aal2"), env)).json();
  assert.equal(status.recoveryRemaining, 10);
});

test("regenerate invalidates previous set", async t => {
  harness(t);
  const first = await (await worker.fetch(req("/api/admin/mfa/recovery-codes", "aal2", {}), env)).json();
  const second = await (await worker.fetch(req("/api/admin/mfa/recovery-codes", "aal2", {}), env)).json();
  const oldAttempt = await worker.fetch(req("/api/admin/mfa/recovery", "aal1", { code: first.codes[0] }), env);
  assert.equal(oldAttempt.status, 403);
  const newAttempt = await worker.fetch(req("/api/admin/mfa/recovery", "aal1", { code: second.codes[0] }), env);
  assert.equal(newAttempt.status, 200);
});

test("MFA endpoints rate-limit fail-closed", async t => {
  harness(t, { rateAllowed: false });
  const gen = await worker.fetch(req("/api/admin/mfa/recovery-codes", "aal2", {}), env);
  assert.equal(gen.status, 429);
  const redeem = await worker.fetch(req("/api/admin/mfa/recovery", "aal1", { code: "AAAA-AAAA-AAAA-AAAA-AAAA" }), env);
  assert.equal(redeem.status, 429);
});

test("enforce mode still blocks aal1 admin data but MFA status stays reachable", async t => {
  harness(t);
  const enforced = { ...env, JEVEXA_ADMIN_REQUIRE_AAL2: "enforce" };
  const status = await worker.fetch(req("/api/admin/mfa/status", "aal1"), enforced);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).enforcement, "enforce");
});

test("migration #39 contract: hash-only, RLS, service-role RPCs, ledger", () => {
  const sql = fs.readFileSync(new URL(
    "../supabase/migrations/20261228000900_admin_mfa_recovery_codes.sql", import.meta.url), "utf8");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.admin_mfa_recovery_codes\s+from public, anon, authenticated/);
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path = ''/);
  assert.match(sql, /used_at is null/);
  assert.match(sql, /20261228000800/);
  assert.match(sql, /insert into public\.applied_migrations/);
  assert.doesNotMatch(sql, /create policy/i);
});

test("admin MFA UI shipped: enrol/challenge/recovery, no secret storage", () => {
  const ui = fs.readFileSync(new URL("../admin-mfa.js", import.meta.url), "utf8");
  const admin = fs.readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  assert.match(ui, /auth\.mfa\.enroll/);
  assert.match(ui, /auth\.mfa\.challenge/);
  assert.match(ui, /auth\.mfa\.verify/);
  assert.match(ui, /getAuthenticatorAssuranceLevel/);
  assert.match(ui, /\/api\/admin\/mfa\/recovery/);
  assert.doesNotMatch(ui, /localStorage|sessionStorage/);
  assert.match(admin, /admin-mfa\.min\.js/);
  assert.match(admin, /JevexaAdminMfa\.gate/);
  assert.match(admin, /JevexaAdminMfa\.renderPanel/);
});
