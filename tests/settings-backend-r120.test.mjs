// r120 Specialist A — Settings backend forensic fixes (S-01..S-06, S-09,
// S-12..S-15). Behavioural tests through worker.fetch / worker.scheduled
// with a mocked upstream fetch; source assertions only where behaviour
// is not reachable without production config (CSP hash count, dry-run).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { pruneD1Archive } from "../d1-archive.mjs";

const USER_ID = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";
const baseEnv = {
  JEVEXA_ENVIRONMENT: "production",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  TURNSTILE_SECRET_KEY: "unit-turnstile-secret"
};

// Mock upstream fetch. handler.rate(body) may override the rate-limit RPC
// verdict per bucket; handler.user overrides /auth/v1/user;
// handler.fetch(url, init) handles everything else.
function harness(t, handler = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const parsed = new URL(String(url));
    calls.push({ url: parsed, init });
    if (parsed.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      const body = JSON.parse(init.body || "{}");
      if (handler.rate) return handler.rate(body);
      return Response.json({ allowed: true });
    }
    if (parsed.pathname === "/auth/v1/user") {
      return Response.json(handler.user || {
        id: USER_ID, email: "user@example.com",
        email_confirmed_at: "2026-01-01T00:00:00Z"
      });
    }
    if (handler.fetch) return handler.fetch(parsed, init, calls);
    throw new Error("unexpected upstream " + parsed.pathname);
  });
  return calls;
}

function postJson(path, body, headers = {}) {
  return new Request(`https://jevexaai.com${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

// ---------------------------------------------------------------- S-04
test("S-04 username claim: well-formed PATCH URL, normalised name, unique:true", async t => {
  const patches = [];
  harness(t, {
    fetch: async (url, init) => {
      assert.equal(url.pathname, "/rest/v1/profiles");
      assert.equal(init.method, "PATCH");
      patches.push({ url, init });
      return Response.json([{ id: USER_ID, username: "maaz_1" }]);
    }
  });
  const res = await worker.fetch(postJson("/api/profile/username", { username: "@Maaz_1" }), baseEnv);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, username: "maaz_1", unique: true });
  assert.equal(patches.length, 1);
  // The r118 bug made id="eq.<uuid>?select=id,username".
  assert.equal(patches[0].url.searchParams.get("id"), `eq.${USER_ID}`);
  assert.equal(patches[0].url.searchParams.get("select"), "id,username");
  assert.deepEqual(JSON.parse(patches[0].init.body), { username: "maaz_1" });
});

test("S-04 username claim: taken (409 + SQLSTATE 23505 in body) -> 409 username_taken", async t => {
  let mode = "http409";
  harness(t, {
    fetch: async () => mode === "http409"
      ? Response.json({ code: "23505", message: "duplicate key value violates unique constraint" }, { status: 409 })
      : Response.json({ code: "23505", message: "duplicate key" }, { status: 400 })
  });
  for (const m of ["http409", "bodyCode"]) {
    mode = m;
    const res = await worker.fetch(postJson("/api/profile/username", { username: "taken_name" }), baseEnv);
    assert.equal(res.status, 409, m);
    assert.equal((await res.json()).code, "username_taken", m);
  }
});

test("S-04 username claim: column absent -> 503 username_not_enabled; DB 500 -> 503 unavailable + logged; DB 429 -> 429", async t => {
  const warns = [];
  t.mock.method(console, "warn", (...a) => warns.push(a.join(" ")));
  let mode = "missing";
  harness(t, {
    fetch: async () => {
      if (mode === "missing") return Response.json(
        { code: "PGRST204", message: "Could not find the 'username' column of 'profiles' in the schema cache" },
        { status: 400 });
      if (mode === "limited") return new Response("slow down", { status: 429 });
      return new Response("db exploded", { status: 500 });
    }
  });
  let res = await worker.fetch(postJson("/api/profile/username", { username: "some_name" }), baseEnv);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "username_not_enabled");

  mode = "limited";
  res = await worker.fetch(postJson("/api/profile/username", { username: "some_name" }), baseEnv);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, "username_rate_limited");

  mode = "down";
  res = await worker.fetch(postJson("/api/profile/username", { username: "some_name" }), baseEnv);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "username_unavailable");
  assert.ok(warns.some(w => w.includes("username_claim_db_error") && w.includes('"status":500')),
    "DB error is logged, not swallowed");
  assert.ok(!warns.join(" ").includes("some_name"), "attempted username not logged");
});

test("S-04 username claim: non-string/missing rejected 400 with no DB write; empty string clears explicitly", async t => {
  const patches = [];
  harness(t, {
    fetch: async (url, init) => {
      patches.push(JSON.parse(init.body));
      return Response.json([{ id: USER_ID, username: null }]);
    }
  });
  for (const body of [{ username: ["abc"] }, { username: 123 }, { username: true },
                      { username: null }, {}, { username: { name: "abc" } }]) {
    const res = await worker.fetch(postJson("/api/profile/username", body), baseEnv);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json()).code, "username_invalid");
  }
  assert.equal(patches.length, 0, "no coercion into a claim");

  const clear = await worker.fetch(postJson("/api/profile/username", { username: "  " }), baseEnv);
  assert.equal(clear.status, 200);
  assert.deepEqual(await clear.json(), { ok: true, username: null, unique: true });
  assert.deepEqual(patches, [{ username: null }]);
});

test("S-04 username claim: reserved/invalid 400, oversized 413, wrong content-type 415, zero-row 503", async t => {
  harness(t, { fetch: async () => Response.json([]) });
  let res = await worker.fetch(postJson("/api/profile/username", { username: "admin" }), baseEnv);
  assert.equal(res.status, 400);
  res = await worker.fetch(postJson("/api/profile/username", { username: "ab" }), baseEnv);
  assert.equal(res.status, 400);
  res = await worker.fetch(postJson("/api/profile/username",
    JSON.stringify({ username: "valid_name", pad: "x".repeat(5000) })), baseEnv);
  assert.equal(res.status, 413, "bounded parse");
  res = await worker.fetch(new Request("https://jevexaai.com/api/profile/username", {
    method: "POST",
    headers: { "Content-Type": "text/plain", Authorization: "Bearer unit-token" },
    body: JSON.stringify({ username: "valid_name" })
  }), baseEnv);
  assert.equal(res.status, 415);
  res = await worker.fetch(postJson("/api/profile/username", { username: "valid_name" }), baseEnv);
  assert.equal(res.status, 503, "zero-row PATCH never claims unique");
  assert.equal((await res.json()).code, "username_unavailable");
});

test("S-04 username OPTIONS preflight advertises POST only", async () => {
  const res = await worker.fetch(new Request("https://jevexaai.com/api/profile/username", {
    method: "OPTIONS", headers: { Origin: "https://jevexaai.com" }
  }), baseEnv);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Methods"), "POST, OPTIONS");
});

// ---------------------------------------------------------------- S-01
const ADMIN = "admin@example.com";
function jwt(aal, sub = "admin-1") {
  const enc = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc({ aal, sub })}.sig`;
}
function adminHarness(t) {
  harness(t, {
    user: { id: "admin-1", email: ADMIN, email_confirmed_at: "2026-01-01T00:00:00Z" },
    fetch: async url => {
      if (url.pathname === "/rest/v1/Contacts") return Response.json([]);
      if (url.pathname === "/rest/v1/rpc/jevexa_admin_recovery_status") return Response.json(0);
      throw new Error("unexpected " + url.pathname);
    }
  });
}
const adminEnv = extra => ({ ...baseEnv, JEVEXA_ADMIN_EMAIL: ADMIN, ...extra });
const adminReq = (path, aal) => new Request(`https://jevexaai.com${path}`, {
  headers: { Authorization: `Bearer ${jwt(aal)}`, "CF-Connecting-IP": "192.0.2.60" }
});

test("S-01 MFA: unrecognised mode value fails closed to enforce, aal2 still passes", async t => {
  adminHarness(t);
  for (const typo of ["enforced", "yes", "on", "ENFORCE ", "required!"]) {
    const env = adminEnv({ JEVEXA_ADMIN_REQUIRE_AAL2: typo });
    // "ENFORCE " trims/lower-cases to a documented value; the rest are typos.
    const blocked = await worker.fetch(adminReq("/api/admin/contacts", "aal1"), env);
    assert.equal(blocked.status, 403, `value ${JSON.stringify(typo)} must not downgrade to log`);
    assert.equal((await blocked.json()).code, "admin_mfa_required");
    const ok = await worker.fetch(adminReq("/api/admin/contacts", "aal2"), env);
    assert.equal(ok.status, 200, `aal2 passes for ${JSON.stringify(typo)}`);
  }
});

test("S-01 MFA: documented values keep exact meaning; status reports real mode incl. off", async t => {
  adminHarness(t);
  for (const [value, aal1Status, reported] of [
    // r176: unset enforces in production (fail-closed default);
    // log-only is explicit-only.
    [undefined, 403, "enforce"], ["log", 200, "log"], ["off", 200, "off"],
    ["enforce", 403, "enforce"], ["true", 403, "enforce"],
    ["1", 403, "enforce"], ["required", 403, "enforce"],
    ["typo-value", 403, "enforce"]
  ]) {
    const env = adminEnv(value === undefined ? {} : { JEVEXA_ADMIN_REQUIRE_AAL2: value });
    const data = await worker.fetch(adminReq("/api/admin/contacts", "aal1"), env);
    assert.equal(data.status, aal1Status, `mode ${value}`);
    // aal1 exception: MFA status stays reachable in every mode (recovery path).
    const status = await worker.fetch(adminReq("/api/admin/mfa/status", "aal1"), env);
    assert.equal(status.status, 200, `status reachable in mode ${value}`);
    assert.equal((await status.json()).enforcement, reported, `reported mode for ${value}`);
  }
});

// ------------------------------------------------------- S-02 + S-15
test("S-02 test-email: fail-closed per-user + IP limits before any send", async t => {
  let denyBucket = "email_test_user";
  const rateCalls = [];
  const calls = harness(t, {
    rate: body => {
      rateCalls.push(body);
      return Response.json({ allowed: !String(body.p_key).startsWith(denyBucket) });
    },
    fetch: async url => {
      if (url.hostname === "api.resend.com") return Response.json({ id: "mail-1" });
      throw new Error("unexpected " + url.pathname);
    }
  });
  const env = { ...baseEnv, EMAIL_NOTIFICATIONS_ENABLED: "true", RESEND_API_KEY: "re_unit" };
  const send = () => worker.fetch(postJson("/api/notifications/test-email", {},
    { "CF-Connecting-IP": "192.0.2.61" }), env);

  let res = await send();
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, "email_test_rate_limited");
  assert.equal(calls.filter(c => c.url.hostname === "api.resend.com").length, 0, "no send when limited");

  denyBucket = "email_test_ip";
  res = await send();
  assert.equal(res.status, 429, "IP bucket also enforced");
  assert.equal(calls.filter(c => c.url.hostname === "api.resend.com").length, 0);

  denyBucket = "none";
  res = await send();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).sent, true);
  assert.equal(calls.filter(c => c.url.hostname === "api.resend.com").length, 1);
  const userBucket = rateCalls.find(b => String(b.p_key).startsWith("email_test_user"));
  const ipBucket = rateCalls.find(b => String(b.p_key).startsWith("email_test_ip"));
  assert.equal(userBucket.p_max_hits, 3);
  assert.equal(userBucket.p_window_seconds, 3600);
  assert.equal(ipBucket.p_max_hits, 10);
  assert.equal(ipBucket.p_window_seconds, 3600);
});

test("S-15 email flag fail-closed: only exact 'true' enables; OFF contacts nothing", async t => {
  let fetchCalls = 0;
  t.mock.method(globalThis, "fetch", async () => { fetchCalls++; throw new Error("must not fetch"); });
  for (const value of [undefined, "", "1", "yes", "on", "enabled", "truee"]) {
    const env = { JEVEXA_ENVIRONMENT: "production", RESEND_API_KEY: "re_unit",
      ...(value === undefined ? {} : { EMAIL_NOTIFICATIONS_ENABLED: value }) };
    const status = await worker.fetch(
      new Request("https://jevexaai.com/api/notifications/email-status"), env);
    assert.equal((await status.json()).emailNotifications.enabled, false, `value ${value}`);
    const res = await worker.fetch(postJson("/api/notifications/test-email", {}), env);
    assert.equal(res.status, 503, `value ${value}`);
    assert.equal((await res.json()).code, "email_notifications_not_enabled");
  }
  assert.equal(fetchCalls, 0);
});

// ---------------------------------------------------------------- S-03
test("S-03 unsubscribe: security headers, 405 for other methods, constant-time token, rate limit", async t => {
  const deletes = [];
  let rateAllowed = true;
  harness(t, {
    rate: () => Response.json({ allowed: rateAllowed }),
    fetch: async (url, init) => {
      if (url.pathname === "/rest/v1/newsletter_subscribers" && init.method === "DELETE") {
        deletes.push(url.search);
        return new Response(null, { status: 204 });
      }
      throw new Error("unexpected " + url.pathname);
    }
  });
  const email = "reader@example.com";
  const token = createHash("sha256")
    .update("unit-turnstile-secret:newsletter-unsubscribe:" + email).digest("hex");
  const url = `https://jevexaai.com/api/newsletter/unsubscribe?email=${encodeURIComponent(email)}&token=${token}`;

  const get = await worker.fetch(new Request(url), baseEnv);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(get.headers.get("X-Frame-Options"), "DENY");
  assert.equal(get.headers.get("X-Content-Type-Options"), "nosniff");
  assert.match(get.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.match(await get.text(), /<form method="POST"/);
  assert.equal(deletes.length, 0, "GET prefetch does not delete");

  for (const method of ["PUT", "DELETE", "PATCH"]) {
    const res = await worker.fetch(new Request(url, { method }), baseEnv);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("Allow"), "GET, HEAD, POST");
    assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
  }
  assert.equal(deletes.length, 0);

  const wrong = "0".repeat(64);
  const badPost = await worker.fetch(new Request(
    `https://jevexaai.com/api/newsletter/unsubscribe?email=${encodeURIComponent(email)}&token=${wrong}`,
    { method: "POST" }), baseEnv);
  assert.equal(badPost.status, 200);
  assert.match(await badPost.text(), /not valid/);
  assert.equal(deletes.length, 0, "wrong token deletes nothing");

  const post = await worker.fetch(new Request(url, { method: "POST" }), baseEnv);
  assert.equal(post.status, 200);
  assert.match(await post.text(), /removed from JEVEXA/);
  assert.equal(deletes.length, 1, "legit POST flow preserved");

  rateAllowed = false;
  const limited = await worker.fetch(new Request(url), baseEnv);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Referrer-Policy"), "no-referrer");
});

// ---------------------------------------------------------------- S-05
test("S-05 CSP report: valid logged, malformed/oversized (declared, streamed, multibyte) dropped with 204", async t => {
  const warns = [];
  t.mock.method(console, "warn", (...a) => warns.push(a.join(" ")));
  const report = pad => JSON.stringify({ "csp-report": {
    "violated-directive": "script-src", "blocked-uri": "inline",
    "document-uri": "https://jevexaai.com/pricing", disposition: "enforce", pad
  } });
  const post = (body, headers = {}) => worker.fetch(new Request("https://jevexaai.com/api/csp-report", {
    method: "POST",
    headers: { "Content-Type": "application/csp-report", "CF-Connecting-IP": "192.0.2.62", ...headers },
    body
  }), baseEnv);
  const logged = () => warns.filter(w => w.includes("csp_report")).length;

  assert.equal((await post(report(""))).status, 204);
  assert.equal(logged(), 1, "valid report logged");

  assert.equal((await post("{not json")).status, 204);
  assert.equal(logged(), 1, "malformed dropped");

  assert.equal((await post(report("x".repeat(9000)))).status, 204);
  assert.equal(logged(), 1, "oversized declared length dropped");

  // Streamed without Content-Length: cap must trip mid-stream.
  const big = report("y".repeat(20000));
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      for (let i = 0; i < big.length; i += 1000) controller.enqueue(enc.encode(big.slice(i, i + 1000)));
      controller.close();
    }
  });
  const streamed = await worker.fetch(new Request("https://jevexaai.com/api/csp-report", {
    method: "POST",
    headers: { "Content-Type": "application/csp-report", "CF-Connecting-IP": "192.0.2.63" },
    body: stream, duplex: "half"
  }), baseEnv);
  assert.equal(streamed.status, 204);
  assert.equal(logged(), 1, "oversized streamed body dropped");

  // Byte cap, not char cap: ~5.1k chars but >8 KB of UTF-8 bytes.
  assert.equal((await post(report("é".repeat(5000)))).status, 204);
  assert.equal(logged(), 1, "multibyte oversized dropped");

  const get = await worker.fetch(new Request("https://jevexaai.com/api/csp-report"), baseEnv);
  assert.equal(get.status, 405);
});

// ------------------------------------------------------- S-06 + S-12
test("S-06 contact: savedToContacts ignored — insert failure + no mail = honest 502, never persisted:true", async t => {
  let insertOk = false;
  harness(t, {
    fetch: async url => {
      if (url.pathname === "/rest/v1/Contacts") {
        return insertOk ? Response.json([], { status: 201 })
          : new Response("insert failed", { status: 500 });
      }
      throw new Error("unexpected " + url.pathname);
    }
  });
  const body = { name: "Sam Lee", email: "sam@example.test", message: "Demo inquiry", savedToContacts: true };
  const submit = ip => worker.fetch(postJson("/api/contact", body, { "CF-Connecting-IP": ip }), baseEnv);

  const failed = await submit("192.0.2.64");
  assert.equal(failed.status, 502, "flag cannot fake persistence");
  insertOk = true;
  const ok = await submit("192.0.2.65");
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(okBody.persisted, true);
  assert.equal(okBody.notified, false);
});

test("S-12 sender override: jevexa-domain/malformed env falls back to support@, logged; external preserved", async t => {
  const warns = [];
  t.mock.method(console, "warn", (...a) => warns.push(a.join(" ")));
  const sent = [];
  harness(t, {
    fetch: async (url, init) => {
      if (url.pathname === "/rest/v1/Contacts") return Response.json([], { status: 201 });
      if (url.hostname === "api.resend.com") { sent.push(JSON.parse(init.body)); return Response.json({ id: "m" }); }
      throw new Error("unexpected " + url.pathname);
    }
  });
  const body = { name: "Sam Lee", email: "sam@example.test", message: "Demo inquiry" };
  let n = 66;
  for (const [from, expected] of [
    ["boss@jevexaai.com", "support@jevexaai.com"],
    ["not-an-email", "support@jevexaai.com"],
    ["sender@example.test", "sender@example.test"],
    ["support@jevexaai.com", "support@jevexaai.com"]
  ]) {
    const env = { ...baseEnv, RESEND_API_KEY: "re_unit", CONTACT_FROM_EMAIL: from };
    const res = await worker.fetch(postJson("/api/contact", body,
      { "CF-Connecting-IP": `192.0.2.${n++}` }), env);
    assert.equal(res.status, 200, from);
    assert.equal(sent.at(-1).from, expected, from);
  }
  assert.ok(warns.some(w => w.includes("support_mailbox_override")), "override observable");
  assert.ok(warns.some(w => w.includes("support_mailbox_invalid_env")), "invalid observable");
  assert.ok(!warns.join(" ").includes("boss@"), "address itself not logged");
});

// ---------------------------------------------------------------- S-09
test("S-09 blog canonical redirects for the three ai-tools posts (.html, slash, case)", async () => {
  const env = { ...baseEnv, ASSETS: {
    fetch: async () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } })
  } };
  for (const slug of ["ai-tools-for-freelancers", "ai-tools-for-online-sellers", "ai-tools-for-students"]) {
    for (const variant of [`/blog/${slug}.html`, `/blog/${slug}/`, `/BLOG/${slug.toUpperCase()}`]) {
      const res = await worker.fetch(new Request(`https://jevexaai.com${variant}`), env);
      assert.equal(res.status, 301, variant);
      assert.equal(new URL(res.headers.get("Location")).pathname, `/blog/${slug}`, variant);
    }
  }
});

// ---------------------------------------------------------------- S-13
test("S-13 duplicate CSP hash removed from worker.js (exactly one copy remains)", () => {
  const src = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  // r153: hash rotated — admin.html inline config embeds the asset version.
  const hash = "sha256-DsX6lXsOe217kebA8B2hvuLv5XTU+2t41+/MU0opJuE=";
  assert.equal(src.split(hash).length - 1, 1);
});

// ---------------------------------------------------------------- S-14
test("S-14 cron: telemetry prune runs even when collection disabled, p_keep_days=1, result logged", async t => {
  const logs = [];
  t.mock.method(console, "log", (...a) => logs.push(a.join(" ")));
  const pruneBodies = [];
  harness(t, {
    fetch: async (url, init) => {
      if (url.pathname === "/rest/v1/rpc/jevexa_telemetry_prune") {
        pruneBodies.push(JSON.parse(init.body));
        return Response.json(3);
      }
      // r150 workflow-schedule sweep: PostgREST list query returns an array.
      if (url.pathname === "/rest/v1/workflow_schedules") return Response.json([]);
      return Response.json({ ok: true });
    }
  });
  // No JEVEXA_TELEMETRY_ENABLED: collection OFF, pruning must still run.
  await worker.scheduled({}, baseEnv);
  assert.deepEqual(pruneBodies, [{ p_keep_days: 1 }]);
  assert.ok(logs.some(l => l.includes('"type":"telemetry_prune"') && l.includes('"deleted":3')
    && l.includes('"collectionEnabled":false')), "prune outcome observable");
  assert.ok(logs.some(l => l.includes('"type":"cron_summary"') && l.includes('"ok":true')));
});

test("S-14 cron: telemetry prune failure surfaces in cron summary, other tasks still run", async t => {
  const errors = [];
  t.mock.method(console, "error", (...a) => errors.push(a.join(" ")));
  t.mock.method(console, "log", () => {});
  const seen = [];
  harness(t, {
    fetch: async url => {
      seen.push(url.pathname);
      if (url.pathname === "/rest/v1/rpc/jevexa_telemetry_prune") {
        return new Response("prune down", { status: 500 });
      }
      return Response.json({ ok: true });
    }
  });
  await worker.scheduled({}, baseEnv);
  assert.ok(seen.includes("/rest/v1/rpc/jevexa_rate_limits_prune"), "later/earlier tasks unaffected");
  const summary = errors.find(e => e.includes("cron_summary"));
  assert.ok(summary, "failure logged");
  assert.match(summary, /"task":"telemetry_prune","ok":false/);
  assert.match(summary, /Telemetry prune failed \(HTTP 500\)/);
});

test("S-14 D1 prune: 90-day row cutoff + session hashes nulled after 2 days", async () => {
  const statements = [];
  const db = {
    prepare: sql => ({ bind: (...args) => ({ sql, args }) }),
    batch: async stmts => { statements.push(...stmts); return stmts.map(() => ({ success: true })); }
  };
  const res = await pruneD1Archive(db, { keepDays: 90 });
  assert.equal(res.ok, true);
  const day = ms => new Date(Date.now() - ms).toISOString().slice(0, 10);
  assert.equal(res.cutoffDay, day(90 * 86400000));
  assert.equal(res.sessionHashCutoffDay, day(86400000));
  const update = statements.find(s => s.sql.includes("UPDATE telemetry_archive SET session_hash = NULL"));
  assert.ok(update, "hash-nulling statement issued");
  assert.deepEqual(update.args, [day(86400000)]);
  // r145: daily-summary table joined the 90-day prune in the analytics
  // round; the stale count of 2 predated it. All three tables, same cutoff.
  const deletes = statements.filter(s => s.sql.startsWith("DELETE FROM"));
  assert.equal(deletes.length, 3);
  assert.deepEqual(deletes.map(s => s.sql), [
    "DELETE FROM activity_logs WHERE day_utc < ?",
    "DELETE FROM telemetry_archive WHERE day_utc < ?",
    "DELETE FROM telemetry_daily_summary WHERE day_utc < ?"
  ]);
  assert.ok(deletes.every(s => s.args[0] === res.cutoffDay));
});

test("S-14 attachment sweep stays dry-run / no deletion in cron", () => {
  const src = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const sweep = src.slice(src.indexOf("chat_attachment_expiry_dry_run"),
    src.indexOf("chat_attachment_expiry_dry_run") + 1200);
  assert.match(sweep, /dryRun: true/);
  assert.match(sweep, /deleteEnabled: false/);
  assert.match(sweep, /deleted: 0/);
});
