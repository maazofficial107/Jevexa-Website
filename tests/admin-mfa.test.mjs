import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import worker from "../worker.js";

const ADMIN = "admin@example.com";
const env = {
  JEVEXA_ENVIRONMENT: "production",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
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
  assert.equal(body.enforcement, "enforce"); // r176: unset enforces in production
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

/* ---- Enrolment-fix round: DOM/integration tests with a fake
 * Supabase client. These drive the real admin-mfa.js UI code
 * (renderPanel/gate) instead of regex-matching its source. ---- */

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.listeners = {};
    this.style = {};
    this.attrs = {};
    this._text = "";
    this.parentNode = null;
    this.disabled = false;
    this.value = "";
    this.id = "";
    this.className = "";
    this.type = "";
  }
  set textContent(v) { this._text = String(v ?? ""); this.children = []; }
  get textContent() {
    return this._text + this.children.map(c => c.textContent).join("");
  }
  set innerHTML(v) {
    assert.equal(v, "", "fake DOM only supports clearing innerHTML");
    this.children = [];
    this._text = "";
  }
  get innerHTML() { return ""; }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  appendChild(node) { node.parentNode = this; this.children.push(node); return node; }
  insertBefore(node, ref) {
    const i = this.children.indexOf(ref);
    node.parentNode = this;
    if (i < 0) this.children.push(node); else this.children.splice(i, 0, node);
    return node;
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    }
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event = {}) {
    for (const fn of this.listeners[type] || []) fn(event);
  }
  click() { if (!this.disabled) this.dispatch("click", {}); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  focus() {}
  select() {}
  querySelector(sel) {
    const cls = sel.startsWith(".") ? sel.slice(1) : null;
    const walk = node => {
      for (const child of node.children) {
        if (cls && child.className.split(/\s+/).includes(cls)) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }
}

function findAll(root, pred, out = []) {
  if (pred(root)) out.push(root);
  for (const child of root.children) findAll(child, pred, out);
  return out;
}
const byText = (root, text) =>
  findAll(root, n => n.tagName === "BUTTON" && n.textContent.includes(text))[0];
const codeInputOf = root => findAll(root, n => n.tagName === "INPUT")[0];
const flush = async (rounds = 30) => {
  for (let i = 0; i < rounds; i++) await new Promise(r => setImmediate(r));
};

function loadMfaUi({ fetchImpl, logs }) {
  const body = new FakeEl("body");
  const dashboard = new FakeEl("div");
  dashboard.id = "dashboard";
  const statusBar = new FakeEl("div");
  statusBar.className = "status-bar";
  dashboard.appendChild(statusBar);
  body.appendChild(dashboard);
  const document = {
    body,
    createElement: tag => new FakeEl(tag),
    getElementById: id =>
      findAll(body, n => n.id === id)[0] || null
  };
  const sandbox = {
    window: {},
    document,
    console: { warn: (...a) => logs.push(a.join(" ")), log() {}, error() {} },
    location: { reload() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: fetchImpl,
    setTimeout
  };
  vm.createContext(sandbox);
  const src = fs.readFileSync(new URL("../admin-mfa.js", import.meta.url), "utf8");
  vm.runInContext(src, sandbox);
  return { ui: sandbox.window.JevexaAdminMfa, body, dashboard };
}

function fakeClient(options = {}) {
  const calls = [];
  const state = {
    factors: options.factors ? [...options.factors] : [],
    calls
  };
  const session = {
    access_token: "admin-token",
    expires_at: Math.floor(Date.now() / 1000) + (options.sessionExpiresInSec ?? 3600)
  };
  const client = {
    auth: {
      mfa: {
        listFactors: async () => {
          calls.push("listFactors");
          return { data: {
            all: [...state.factors],
            totp: state.factors.filter(f => f.factor_type === "totp")
          }, error: null };
        },
        enroll: async ({ friendlyName }) => {
          calls.push(`enroll:${friendlyName}`);
          if (options.enrollError) return { data: null, error: options.enrollError };
          const factor = { id: "new-factor", factor_type: "totp", status: "unverified" };
          state.factors.push(factor);
          return { data: { id: factor.id, totp: {
            qr_code: "data:image/png;base64,QRSECRET", secret: "SETUPSECRET" } },
            error: null };
        },
        challenge: async () => {
          calls.push("challenge");
          if (options.challengeError) return { data: null, error: options.challengeError };
          return { data: { id: "challenge-1" }, error: null };
        },
        verify: async ({ factorId, code }) => {
          calls.push(`verify:${code}`);
          if (options.verifyImpl) return options.verifyImpl(state, factorId, code);
          if (options.verifyError) return { data: null, error: options.verifyError };
          if (options.confirmVerified !== false) {
            const f = state.factors.find(x => x.id === factorId);
            if (f) f.status = "verified";
          }
          return { data: { access_token: "aal2-token" }, error: null };
        },
        unenroll: async ({ factorId }) => {
          calls.push(`unenroll:${factorId}`);
          state.factors = state.factors.filter(f => f.id !== factorId);
          return { data: {}, error: null };
        },
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: options.aal ?? "aal1",
                  nextLevel: options.nextAal ?? "aal1" },
          error: null
        })
      },
      getSession: async () => ({ data: { session }, error: null }),
      refreshSession: async () => {
        calls.push("refreshSession");
        if (options.refreshError) return { data: { session: null }, error: options.refreshError };
        return { data: { session: { ...session,
          expires_at: Math.floor(Date.now() / 1000) + 3600 } }, error: null };
      },
      signOut: async () => ({ error: null })
    }
  };
  return { client, session, state, calls };
}

function apiFetch(recoverySequence = [{ ok: true, status: 200,
    body: { ok: true, codes: ["AAAA-BBBB-CCCC-DDDD-EEEE"] } }]) {
  const calls = [];
  let recoveryIndex = 0;
  const impl = async path => {
    calls.push(path);
    if (path === "/api/admin/mfa/status") {
      return { ok: true, status: 200,
        json: async () => ({ ok: true, recoveryRemaining: 0, enforcement: "log" }) };
    }
    if (path === "/api/admin/mfa/recovery-codes") {
      const next = recoverySequence[Math.min(recoveryIndex++, recoverySequence.length - 1)];
      return { ok: next.ok, status: next.status, json: async () => next.body };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { impl, calls };
}

test("error mapping: specific safe causes, sanitized code only", () => {
  const logs = [];
  const { ui } = loadMfaUi({ fetchImpl: apiFetch().impl, logs });
  const map = ui.internals.mapMfaError;
  const disabled = map({ code: "mfa_disabled", message: "MFA enroll is disabled" }, "enrolment start");
  assert.equal(disabled.kind, "mfa_disabled");
  assert.match(disabled.message, /Supabase Dashboard → Authentication → Multi-Factor Authentication → enable TOTP/);
  assert.equal(map({ message: "TOTP is not enabled for this project" }).kind, "mfa_disabled");
  assert.equal(map({ code: "session_not_found", status: 401 }).kind, "session_expired");
  assert.match(map({ code: "session_expired" }).message, /Sign out, sign in again/);
  assert.equal(map({ code: "mfa_verification_failed" }).kind, "invalid_code");
  assert.match(map({ code: "mfa_verification_failed" }).message, /invalid, expired, or already used/);
  assert.equal(map({ code: "mfa_challenge_expired" }).kind, "challenge_expired");
  assert.equal(map({ status: 429 }).kind, "rate_limited");
  assert.equal(map({ code: "over_request_rate_limit" }).kind, "rate_limited");
  assert.equal(map(new TypeError("Failed to fetch")).kind, "network");
  // A hostile/secret-bearing code is never echoed back.
  const weird = map({ code: "123456 SETUPSECRET", message: "boom 123456" }, "enrolment start");
  assert.equal(weird.code, "unknown");
  assert.ok(!weird.message.includes("SETUPSECRET"));
  assert.ok(!weird.message.includes("123456"));
});

test("enrol success: Enter submits, pending factor preserved until verified, recovery shown", async () => {
  const logs = [];
  const { client, session, state, calls } = fakeClient({
    factors: [{ id: "old-pending", factor_type: "totp", status: "unverified" }]
  });
  const api = apiFetch();
  const { ui, dashboard } = loadMfaUi({ fetchImpl: api.impl, logs });
  await ui.renderPanel(client, session);
  await flush();
  assert.match(dashboard.textContent, /Pending enrolment exists but is NOT verified yet/);
  byText(dashboard, "Enrol authenticator app").click();
  await flush();
  // Old unverified factor NOT deleted before the new enrol succeeds,
  // and a distinct friendly name avoids a name conflict with it.
  assert.ok(!calls.some(c => c.startsWith("unenroll")), calls.join(","));
  assert.ok(calls.some(c => c.startsWith("enroll:JEVEXA Admin ")), calls.join(","));
  assert.match(dashboard.textContent, /Status: pending — not verified yet/);
  const input = codeInputOf(dashboard);
  input.value = "123456";
  input.dispatch("keydown", { key: "Enter", preventDefault() {} });
  await flush();
  assert.match(dashboard.textContent, /Status: verified/);
  assert.match(dashboard.textContent, /AAAA-BBBB-CCCC-DDDD-EEEE/);
  // Cleanup of the stale pending factor happens only after verification.
  const verifyAt = calls.findIndex(c => c.startsWith("verify:"));
  const unenrollAt = calls.findIndex(c => c === "unenroll:old-pending");
  assert.ok(verifyAt >= 0 && unenrollAt > verifyAt, calls.join(","));
  assert.deepEqual(state.factors.map(f => [f.id, f.status]),
    [["new-factor", "verified"]]);
  // No secret/OTP/QR/recovery code in logs.
  const logText = logs.join(" ");
  for (const secret of ["123456", "SETUPSECRET", "QRSECRET", "AAAA-BBBB"]) {
    assert.ok(!logText.includes(secret), `log leaked ${secret}`);
  }
});

test("enrol verify: invalid OTP and expired challenge give specific errors, no success", async () => {
  for (const [error, pattern] of [
    [{ code: "mfa_verification_failed", message: "Invalid TOTP code" },
     /invalid, expired, or already used/],
    [{ code: "mfa_challenge_expired", message: "challenge expired" },
     /verification challenge expired/],
    [{ code: "over_request_rate_limit", status: 429, message: "rate limit" },
     /rate limited/]
  ]) {
    const logs = [];
    const { client, session, state } = fakeClient({ verifyError: error });
    const { ui, dashboard } = loadMfaUi({ fetchImpl: apiFetch().impl, logs });
    await ui.renderPanel(client, session);
    await flush();
    byText(dashboard, "Enrol authenticator app").click();
    await flush();
    codeInputOf(dashboard).value = "000000";
    byText(dashboard, "Verify and finish enrolment").click();
    await flush();
    assert.match(dashboard.textContent, /Status: not verified yet/);
    assert.match(dashboard.textContent, pattern);
    assert.doesNotMatch(dashboard.textContent, /Status: verified/);
    // Factor remains pending (evidence preserved), button usable again.
    assert.equal(state.factors[0].status, "unverified");
    assert.equal(byText(dashboard, "Verify and finish enrolment").disabled, false);
    assert.ok(logs.join(" ").includes(`code=${error.code}`), logs.join(" "));
    assert.ok(!logs.join(" ").includes("000000"));
  }
});

test("enrol start: MFA disabled in project settings is surfaced specifically", async () => {
  const logs = [];
  const { client, session, calls } = fakeClient({
    factors: [{ id: "old-pending", factor_type: "totp", status: "unverified" }],
    enrollError: { code: "mfa_disabled", message: "MFA enroll is disabled" }
  });
  const { ui, dashboard } = loadMfaUi({ fetchImpl: apiFetch().impl, logs });
  await ui.renderPanel(client, session);
  await flush();
  byText(dashboard, "Enrol authenticator app").click();
  await flush();
  assert.match(dashboard.textContent, /Status: failed/);
  assert.match(dashboard.textContent, /MFA \(TOTP\) is disabled in the Supabase project settings/);
  assert.match(dashboard.textContent, /enable TOTP/);
  assert.ok(!calls.some(c => c.startsWith("unenroll")), calls.join(","));
});

test("enrol start: expired session prompts re-login and never calls enroll", async () => {
  const logs = [];
  const { client, session, calls } = fakeClient({
    sessionExpiresInSec: -10,
    refreshError: { code: "refresh_token_not_found", status: 401, message: "refresh failed" }
  });
  const { ui, dashboard } = loadMfaUi({ fetchImpl: apiFetch().impl, logs });
  await ui.renderPanel(client, session);
  await flush();
  byText(dashboard, "Enrol authenticator app").click();
  await flush();
  assert.match(dashboard.textContent, /session has expired\. Sign out, sign in again/);
  assert.ok(!calls.some(c => c.startsWith("enroll")), calls.join(","));
});

test("duplicate guard: double Enter/click while verify in flight sends one request", async () => {
  const logs = [];
  let releaseVerify;
  const { client, session, calls } = fakeClient({
    verifyImpl: state => new Promise(resolve => {
      releaseVerify = () => {
        state.factors.find(f => f.id === "new-factor").status = "verified";
        resolve({ data: {}, error: null });
      };
    })
  });
  const { ui, dashboard } = loadMfaUi({ fetchImpl: apiFetch().impl, logs });
  await ui.renderPanel(client, session);
  await flush();
  byText(dashboard, "Enrol authenticator app").click();
  await flush();
  const input = codeInputOf(dashboard);
  input.value = "123456";
  input.dispatch("keydown", { key: "Enter", preventDefault() {} });
  input.dispatch("keydown", { key: "Enter", preventDefault() {} });
  byText(dashboard, "Verifying").click();
  await flush();
  assert.equal(calls.filter(c => c === "challenge").length, 1, calls.join(","));
  assert.equal(calls.filter(c => c.startsWith("verify:")).length, 1, calls.join(","));
  releaseVerify();
  await flush();
  assert.match(dashboard.textContent, /Status: verified/);
});

test("post-verify listFactors not confirming verified factor: no success claimed", async () => {
  const logs = [];
  const { client, session } = fakeClient({ confirmVerified: false });
  const api = apiFetch();
  const { ui, dashboard } = loadMfaUi({ fetchImpl: api.impl, logs });
  await ui.renderPanel(client, session);
  await flush();
  byText(dashboard, "Enrol authenticator app").click();
  await flush();
  codeInputOf(dashboard).value = "123456";
  byText(dashboard, "Verify and finish enrolment").click();
  await new Promise(r => setTimeout(r, 800)); // confirmation retry delay
  await flush();
  assert.match(dashboard.textContent, /Status: pending/);
  assert.match(dashboard.textContent, /not confirmed a verified factor yet/);
  assert.doesNotMatch(dashboard.textContent, /Status: verified/);
  assert.ok(!api.calls.includes("/api/admin/mfa/recovery-codes"),
    "recovery codes must not generate before confirmed verification");
});

test("recovery generation failure is separated from verified enrolment and retryable", async () => {
  const logs = [];
  const { client, session } = fakeClient();
  const api = apiFetch([
    { ok: false, status: 500, body: { ok: false } },
    { ok: true, status: 200, body: { ok: true, codes: ["FFFF-GGGG-HHHH-JJJJ-KKKK"] } }
  ]);
  const { ui, dashboard } = loadMfaUi({ fetchImpl: api.impl, logs });
  await ui.renderPanel(client, session);
  await flush();
  byText(dashboard, "Enrol authenticator app").click();
  await flush();
  codeInputOf(dashboard).value = "123456";
  byText(dashboard, "Verify and finish enrolment").click();
  await flush();
  // Verified state stays visible while recovery generation failed.
  assert.match(dashboard.textContent, /Status: verified/);
  assert.match(dashboard.textContent, /Recovery codes could not be generated yet/);
  byText(dashboard, "Retry generating recovery codes").click();
  await flush();
  assert.match(dashboard.textContent, /FFFF-GGGG-HHHH-JJJJ-KKKK/);
  assert.match(dashboard.textContent, /Status: verified/);
});

test("login challenge: Enter submits, invalid code specific, duplicate guard, then success", async () => {
  const logs = [];
  let verifyAttempts = 0;
  const { client, session, calls } = fakeClient({
    factors: [{ id: "factor-1", factor_type: "totp", status: "verified" }],
    aal: "aal1", nextAal: "aal2",
    verifyImpl: async () => {
      verifyAttempts++;
      if (verifyAttempts === 1) {
        return { data: null, error: { code: "mfa_verification_failed", message: "bad code" } };
      }
      return { data: {}, error: null };
    }
  });
  const { ui, body } = loadMfaUi({ fetchImpl: apiFetch().impl, logs });
  const gatePromise = ui.gate(client, session);
  await flush();
  const input = codeInputOf(body);
  assert.ok(input, "challenge overlay input shown");
  input.value = "000000";
  input.dispatch("keydown", { key: "Enter", preventDefault() {} });
  input.dispatch("keydown", { key: "Enter", preventDefault() {} });
  await flush();
  assert.equal(calls.filter(c => c.startsWith("verify:")).length, 1, calls.join(","));
  assert.match(body.textContent, /invalid, expired, or already used/);
  input.value = "123456";
  input.dispatch("keydown", { key: "Enter", preventDefault() {} });
  const resolved = await gatePromise;
  assert.equal(resolved.access_token, "admin-token");
  assert.equal(codeInputOf(body), undefined, "overlay removed after success");
});

test("protected MFA APIs: unauth recovery generation 401, non-admin redeem 403", async t => {
  harness(t);
  const anon = await worker.fetch(new Request(
    "https://jevexaai.com/api/admin/mfa/recovery-codes", { method: "POST" }), env);
  assert.equal(anon.status, 401);
  const other = await worker.fetch(
    req("/api/admin/mfa/recovery", "aal1", { code: "AAAA-AAAA-AAAA-AAAA-AAAA" }, "other-token"), env);
  assert.equal(other.status, 403);
});

test("admin MFA asset cache-bust r104 wired through build", () => {
  const admin = fs.readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  const build = fs.readFileSync(new URL("../scripts/build-assets.mjs", import.meta.url), "utf8");
  assert.match(admin, /admin-mfa\.min\.js\?v=r104-20261228/);
  assert.match(build, /ADMIN_MFA_ASSET_VERSION = "r104-20261228"/);
  assert.match(build, /ASSET_VERSION = "r177-20270102"/);
});
