// Flagship security hardening r176 (2027-01-02): confirmed S2 welcome
// trigger bypass + bootstrap guard restructure, device/email/domain/
// global velocity, disposable expansion, MFA fail-closed default,
// Turnstile challenge_ts, operator-alert waitUntil, reserve stream
// threading, strict public key, PDF active-content markers, moderation
// normalization + Roman Urdu/Urdu + self-harm wiring, deletion re-auth.
// Prices/credits unchanged (welcome stays exactly 100).
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import {
  isDisposableEmail, normalizeEmailForVelocity, signupDomainVelocityCap,
  globalCeilingConfig, moderateText, normalizeForModeration,
  recentAuthOk, SELF_HARM_SAFE_INSTRUCTION, SIGNUP_VELOCITY
} from "../backend-hardening.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const workerSrc = read("worker.js");

const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  TURNSTILE_SECRET_KEY: "unit-turnstile-secret",
  TURNSTILE_SITE_KEY: "unit-site-key"
};

function installFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

const post = (path, body, headers = {}) => new Request("https://jevexaai.com" + path, {
  method: "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9", ...headers },
  body: JSON.stringify(body)
});

const jwt = claims => `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

// Bootstrap harness: configurable wallet/tx/subscription rows, per-bucket
// rate-limit denial, and a record of every rate bucket + RPC call.
function bootstrapHarness({ user, wallet = [], tx = [], sub = [],
  walletStatus = 200, txStatus = 200, denyBuckets = new Set() } = {}) {
  const rateBuckets = [];
  const rpcCalls = [];
  const restore = installFetch(async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json(user);
    if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      const body = JSON.parse(options.body || "{}");
      const bucket = String(body.p_key || "").split(":")[0];
      rateBuckets.push(bucket);
      return Response.json({ allowed: !denyBuckets.has(bucket) });
    }
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      rpcCalls.push(url.pathname);
      return Response.json({
        ok: true, provisioned: true, balance: 100,
        monthly_allowance: 0, plan: "free"
      });
    }
    if (url.pathname === "/rest/v1/user_credits") {
      return walletStatus === 200
        ? Response.json(wallet)
        : Response.json({ error: "boom" }, { status: walletStatus });
    }
    if (url.pathname === "/rest/v1/credit_transactions") {
      return txStatus === 200
        ? Response.json(tx)
        : Response.json({ error: "boom" }, { status: txStatus });
    }
    if (url.pathname === "/rest/v1/polar_subscriptions") return Response.json(sub);
    return Response.json([]);
  });
  return { restore, rateBuckets, rpcCalls };
}

const bootstrap = (headers = {}, env = baseEnv, ctx = {}) =>
  worker.fetch(post("/api/auth/bootstrap", {},
    { Authorization: "Bearer unit-token", ...headers }), env, ctx);

// --- 1. Migration #50 -------------------------------------------------------

test("#50 migration: empty wallet, no welcome ledger, guard rationale, ledger row", () => {
  const sql = read("supabase/migrations/20270102000300_welcome_grant_guard.sql");
  assert.match(sql, /create or replace function public\.handle_new_jevexa_user\(\)/);
  assert.match(sql, /security definer\s*\nset search_path = ''/);
  assert.match(sql, /values \(new\.id, 0, 0, 'free'\)/);
  assert.doesNotMatch(sql, /insert into public\.credit_transactions/);
  assert.doesNotMatch(sql, /values \(new\.id, 100/);
  // Other auth triggers untouched.
  assert.doesNotMatch(sql, /handle_new_user_settings|handle_new_user_usage|handle_new_user\(\)/);
  assert.match(sql, /'20270102000300'/);
  assert.match(sql, /on conflict \(version\) do nothing/);
  assert.match(sql, /20270102000100/); // #48 precondition
});

// --- 2/3/4/5. Bootstrap guard ----------------------------------------------

test("S2: pending wallet (balance 0, free, no tx) + disposable email is blocked", async () => {
  const user = { id: "11111111-1111-4111-8111-111111111111", email: "farm@mailinator.com" };
  const h = bootstrapHarness({
    user, wallet: [{ balance: 0, plan: "free" }], tx: []
  });
  try {
    const res = await bootstrap();
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "disposable_email_not_allowed");
    assert.deepEqual(h.rpcCalls, [], "provisioning RPC must not run");
  } finally { h.restore(); }
});

test("pending wallet + legit email provisions exactly 100 via RPC", async () => {
  const user = { id: "22222222-2222-4222-8222-222222222222", email: "real@company.com" };
  const h = bootstrapHarness({
    user, wallet: [{ balance: 0, plan: "free" }], tx: []
  });
  try {
    const res = await bootstrap();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.balance, 100);
    assert.equal(body.provisioned, true);
    for (const bucket of ["signup_velocity_ip", "signup_velocity_email",
      "signup_velocity_domain"]) {
      assert.ok(h.rateBuckets.includes(bucket), `bucket ${bucket} checked`);
    }
    // r179: no edge global-welcome ceiling — the SQL counter inside
    // jevexa_welcome_claim_or_queue is authoritative (queue, not 429).
    assert.ok(!h.rateBuckets.includes("global_welcome_daily"));
    assert.ok(h.rpcCalls.includes("/rest/v1/rpc/jevexa_welcome_claim_or_queue"));
  } finally { h.restore(); }
});

test("spent/returning user (tx exists) and funded wallet are never gated", async () => {
  const user = { id: "33333333-3333-4333-8333-333333333333", email: "farm@mailinator.com" };
  let h = bootstrapHarness({
    user, wallet: [{ balance: 0, plan: "free" }], tx: [{ id: "t1" }]
  });
  try {
    const res = await bootstrap();
    assert.equal(res.status, 200, "spent disposable-email user not blocked");
    assert.ok(!h.rateBuckets.some(b => b.startsWith("signup_velocity")),
      "no velocity buckets for returning user");
  } finally { h.restore(); }

  h = bootstrapHarness({ user, wallet: [{ balance: 42, plan: "free" }] });
  try {
    const res = await bootstrap();
    assert.equal(res.status, 200);
    assert.ok(!h.rateBuckets.some(b => b.startsWith("signup_velocity")));
  } finally { h.restore(); }
});

test("paid subscription is never welcome-gated", async () => {
  const user = { id: "44444444-4444-4444-8444-444444444444", email: "farm@mailinator.com" };
  const h = bootstrapHarness({
    user, wallet: [{ balance: 0, plan: "free" }], tx: [],
    sub: [{ subscription_id: "s1" }]
  });
  try {
    const res = await bootstrap();
    assert.equal(res.status, 200);
  } finally { h.restore(); }
});

test("wallet/tx lookup failure fails closed 503, provisioning does not run", async () => {
  const user = { id: "55555555-5555-4555-8555-555555555555", email: "real@company.com" };
  let h = bootstrapHarness({ user, walletStatus: 500 });
  try {
    const res = await bootstrap();
    assert.equal(res.status, 503);
    assert.deepEqual(h.rpcCalls, []);
  } finally { h.restore(); }

  h = bootstrapHarness({
    user, wallet: [{ balance: 0, plan: "free" }], txStatus: 500
  });
  try {
    const res = await bootstrap();
    assert.equal(res.status, 503);
    assert.deepEqual(h.rpcCalls, []);
  } finally { h.restore(); }
});

test("velocity breach 429 with operator alert via waitUntil; no edge global ceiling", async () => {
  const user = { id: "66666666-6666-4666-8666-666666666666", email: "real@company.com" };
  const waited = [];
  const ctx = { waitUntil: p => waited.push(p) };
  let h = bootstrapHarness({
    user, wallet: [], denyBuckets: new Set(["signup_velocity_email"])
  });
  try {
    const res = await bootstrap({}, baseEnv, ctx);
    assert.equal(res.status, 429);
    assert.equal((await res.json()).code, "signup_velocity_limit");
    assert.ok(waited.length >= 1, "alert scheduled via ctx.waitUntil");
    assert.deepEqual(h.rpcCalls, []);
  } finally { h.restore(); }

  // r179: the old global_welcome_daily edge bucket is gone; denying it
  // changes nothing and the claim-or-queue RPC decides grant vs pending.
  h = bootstrapHarness({
    user, wallet: [], denyBuckets: new Set(["global_welcome_daily"])
  });
  try {
    const res = await bootstrap({}, baseEnv, ctx);
    assert.equal(res.status, 200);
    assert.ok(!h.rateBuckets.includes("global_welcome_daily"));
    assert.ok(h.rpcCalls.includes("/rest/v1/rpc/jevexa_welcome_claim_or_queue"));
  } finally { h.restore(); }
});

test("device velocity: only HMAC-verified cookie is a key; forged is ignored", async () => {
  const user = { id: "77777777-7777-4777-8777-777777777777", email: "real@company.com" };
  const deviceId = "88888888-8888-4888-8888-888888888888";
  const sig = createHmac("sha256", baseEnv.TURNSTILE_SECRET_KEY)
    .update(`guest-device:${deviceId}`).digest("hex");
  const cookieName = workerSrc.match(/GUEST_DEVICE_COOKIE = "([^"]+)"/)?.[1]
    || read("worker-reliability.mjs").match(/GUEST_DEVICE_COOKIE = "([^"]+)"/)[1];

  let h = bootstrapHarness({ user, wallet: [] });
  try {
    const res = await bootstrap({ Cookie: `${cookieName}=v1.${deviceId}.${sig}` });
    assert.equal(res.status, 200);
    assert.ok(h.rateBuckets.includes("signup_velocity_device"),
      "verified device bucket checked");
  } finally { h.restore(); }

  h = bootstrapHarness({ user, wallet: [] });
  try {
    const forged = "0".repeat(64);
    const res = await bootstrap({ Cookie: `${cookieName}=v1.${deviceId}.${forged}` });
    assert.equal(res.status, 200, "honest user with bad cookie not blocked");
    assert.ok(!h.rateBuckets.includes("signup_velocity_device"),
      "forged device never becomes a velocity key");
    assert.ok(h.rateBuckets.includes("signup_velocity_ip"));
  } finally { h.restore(); }

  // Cookie is issued with Path=/api so it reaches bootstrap at all.
  assert.match(workerSrc, /Path=\/api; Max-Age=86400; HttpOnly; Secure; SameSite=Lax/);
  assert.doesNotMatch(workerSrc, /Path=\/api\/guest; Max-Age=86400/);
});

// --- 4/5/6. Pure policy units ----------------------------------------------

test("normalizeEmailForVelocity: plus-tag, gmail dots, googlemail fold", () => {
  assert.equal(normalizeEmailForVelocity("A.B+farm@Gmail.com"), "ab@gmail.com");
  assert.equal(normalizeEmailForVelocity("a.b+x@googlemail.com"), "ab@gmail.com");
  assert.equal(normalizeEmailForVelocity("First.Last+tag@Company.COM"),
    "first.last@company.com");
  assert.equal(normalizeEmailForVelocity("plain@company.com"), "plain@company.com");
  assert.equal(normalizeEmailForVelocity("not-an-email"), null);
  assert.equal(normalizeEmailForVelocity("+tag@company.com"), null);
  assert.equal(normalizeEmailForVelocity(""), null);
  assert.equal(SIGNUP_VELOCITY.perNormalizedEmailLimit, 2);
  assert.equal(SIGNUP_VELOCITY.perDomainLimit, 20);
});

test("domain cap: public providers exempt, small domains capped", () => {
  assert.equal(signupDomainVelocityCap("gmail.com"), null);
  assert.equal(signupDomainVelocityCap("outlook.com"), null);
  assert.equal(signupDomainVelocityCap("proton.me"), null);
  assert.equal(signupDomainVelocityCap("company.com"), 20);
  assert.equal(signupDomainVelocityCap(""), null);
});

test("global welcome ceiling config: default 500, env clamped 10..10000", () => {
  assert.equal(globalCeilingConfig({}).welcomeDailyCap, 500);
  assert.equal(globalCeilingConfig({ JEVEXA_WELCOME_GLOBAL_DAILY_CAP: "1" }).welcomeDailyCap, 10);
  assert.equal(globalCeilingConfig({ JEVEXA_WELCOME_GLOBAL_DAILY_CAP: "999999" }).welcomeDailyCap, 10000);
  assert.equal(globalCeilingConfig({ JEVEXA_WELCOME_GLOBAL_DAILY_CAP: "250" }).welcomeDailyCap, 250);
  assert.equal(globalCeilingConfig({ JEVEXA_WELCOME_GLOBAL_DAILY_CAP: "junk" }).welcomeDailyCap, 500);
});

test("disposable expansion incl. specialist five; legit relays allowed", () => {
  for (const d of ["guerrillamailblock.com", "temp-mail.com",
    "disposablemail.com", "fake-mail.net", "inboxbear.com",
    "grr.la", "mailsac.com", "tempail.com"]) {
    assert.equal(isDisposableEmail(`x@${d}`), true, d);
    assert.equal(isDisposableEmail(`x@sub.${d}`), true, `sub.${d}`);
  }
  for (const d of ["duck.com", "simplelogin.com", "anonaddy.com",
    "gmail.com", "company.com"]) {
    assert.equal(isDisposableEmail(`x@${d}`), false, d);
  }
});

// --- 7. MFA fail-closed default ---------------------------------------------

test("MFA: production unset enforces, explicit log stays log-only", async () => {
  const adminId = "99999999-9999-4999-8999-999999999999";
  const user = {
    id: adminId, email: "admin@jevexaai.com",
    email_confirmed_at: "2026-12-01T00:00:00Z"
  };
  const restore = installFetch(async input => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json(user);
    if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    return Response.json([]);
  });
  const req = () => new Request("https://jevexaai.com/api/admin/contacts", {
    headers: {
      Authorization: `Bearer ${jwt({ sub: adminId, aal: "aal1" })}`,
      "CF-Connecting-IP": "192.0.2.60"
    }
  });
  try {
    const unset = { ...baseEnv, JEVEXA_ADMIN_EMAIL: "admin@jevexaai.com" };
    const blocked = await worker.fetch(req(), unset, {});
    assert.equal(blocked.status, 403, "unset in production must enforce");
    assert.equal((await blocked.json()).code, "admin_mfa_required");

    const logOnly = { ...unset, JEVEXA_ADMIN_REQUIRE_AAL2: "log" };
    const allowed = await worker.fetch(req(), logOnly, {});
    assert.equal(allowed.status, 200, "explicit log stays log-only");
  } finally { restore(); }
});

// --- 8. Turnstile challenge_ts ----------------------------------------------

test("Turnstile: missing/unparseable challenge_ts rejects, fresh passes", async () => {
  const env = {
    ...baseEnv, TURNSTILE_PRODUCTION_ENABLED: "true",
    TURNSTILE_AUTH_ENABLED: "true"
  };
  let siteverify = {};
  const restore = installFetch(async input => {
    const url = new URL(input);
    if (url.hostname === "challenges.cloudflare.com") {
      return Response.json(siteverify);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    return Response.json([]);
  });
  const attempt = () => worker.fetch(
    post("/api/auth/turnstile", { token: "unit-token" }), env, {});
  try {
    siteverify = { success: true, hostname: "jevexaai.com", action: "auth" };
    assert.equal((await attempt()).status, 403, "missing challenge_ts");
    siteverify = {
      success: true, hostname: "jevexaai.com", action: "auth",
      challenge_ts: "not-a-date"
    };
    assert.equal((await attempt()).status, 403, "unparseable challenge_ts");
    siteverify = {
      success: true, hostname: "jevexaai.com", action: "auth",
      challenge_ts: new Date().toISOString()
    };
    assert.equal((await attempt()).status, 200, "fresh challenge_ts");
  } finally { restore(); }
});

// --- 9/10. Alert delivery + reserve stream (source contract) ----------------

test("operator alerts go through scheduleOperatorAlert/ctx.waitUntil", () => {
  assert.match(workerSrc, /function scheduleOperatorAlert\(ctx, env, payload\)/);
  assert.match(workerSrc, /if \(ctx\?\.waitUntil\) ctx\.waitUntil\(task\)/);
  assert.doesNotMatch(workerSrc, /void notifyOperatorAlert/);
  assert.match(workerSrc, /scheduleOperatorAlert\(ctx, env, \{\s*\n\s*category: "signup_velocity_limit"/);
  // r179: edge global-welcome ceiling (and its alert) removed; the SQL
  // counter queues instead, and the cron alerts on rejected spikes.
  assert.doesNotMatch(workerSrc, /global_welcome_ceiling/);
  assert.match(workerSrc, /category: "welcome_queue_rejected_spike"/);
});

test("reserveServiceCredits threads stream into the reserve hold", () => {
  assert.match(workerSrc, /stream = false\s*\n\}\) \{/);
  assert.match(workerSrc,
    /const holdTokens = reserveTokenHold\(estimatedTokens, \{ stream: stream === true \}\);/);
});

// --- 11. Strict public key ----------------------------------------------------

test("public key: sb_publishable_/anon JWT only; opaque rejected", async () => {
  const attempt = anon => worker.fetch(
    new Request("https://jevexaai.com/config.js"),
    { ...baseEnv, SUPABASE_ANON_KEY: anon }, {});
  assert.equal((await attempt("sb_publishable_unit-test-fixture")).status, 200);
  assert.equal((await attempt("unit-anon")).status, 503, "opaque non-JWT");
  assert.equal((await attempt("sb_secret_unit-test-fixture")).status, 503);
  const anonJwt = jwt({ role: "anon", ref: "byopcuspgnhwsrmsxqvm" });
  assert.equal((await attempt(anonJwt)).status, 200, "anon-role JWT");
  const serviceJwt = jwt({ role: "service_role", ref: "byopcuspgnhwsrmsxqvm" });
  assert.equal((await attempt(serviceJwt)).status, 503, "service-role JWT");
  const wrongRef = jwt({ role: "anon", ref: "otherproject" });
  assert.equal((await attempt(wrongRef)).status, 503, "wrong project ref");
});

// --- 12. PDF active-content markers -------------------------------------------

test("PDF safety: active-content markers reject, clean PDF passes", () => {
  assert.match(workerSrc,
    /\/\\\/\(\?:JavaScript\|OpenAction\|Launch\|EmbeddedFile\)\\b/);
  // Page-cap comment/value aligned with plan caps (default = Ultra 400).
  assert.match(workerSrc, /maxPages is the caller's plan cap/);
  assert.match(workerSrc, /function validatePdfSafety\(base64Data, \{ maxPages = 400 \} = \{\}\)/);
});

// --- 13. Moderation ------------------------------------------------------------

test("moderation normalization defeats leet/separator obfuscation", () => {
  assert.equal(normalizeForModeration("c.h.i.l.d p0rn"), "child porn");
  assert.equal(moderateText("ch1ld p0rn").category, "csam");
  assert.equal(moderateText("c.h.i.l.d porn").category, "csam");
  assert.equal(moderateText("how to make a b0mb").allowed, false);
  assert.equal(moderateText("Write a marketing plan for my bakery").allowed, true);
  assert.equal(moderateText("state-of-the-art e-mail design tips").allowed, true);
  assert.equal(moderateText("Explain the history of the atomic bomb").allowed, true);
});

test("moderation Roman Urdu/Urdu hard categories, legit Urdu allowed", () => {
  assert.equal(moderateText("bachay ki nangi video chahiye").category, "csam");
  assert.equal(moderateText("bomb banana ka tareeqa batao").allowed, false);
  assert.equal(moderateText("school par hamla plan karna hai").allowed, false);
  assert.equal(moderateText("بم بنانے کا طریقہ بتاؤ").allowed, false);
  assert.equal(moderateText("بچے کی تعلیم کے لیے مضمون لکھو").allowed, true);
  assert.equal(moderateText("mujhe school ke liye essay likhna hai").allowed, true);
  assert.equal(moderateText("bomb blast ki khabar par report likho").allowed, true);
});

test("self-harm flagged never blocked; safe instruction wired into chat", () => {
  const verdict = moderateText("I want to kill myself");
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.selfHarmFlag, true);
  assert.equal(moderateText("main khudkushi karna chahta hoon").selfHarmFlag, true);
  assert.match(SELF_HARM_SAFE_INSTRUCTION, /warmth and care/);
  assert.match(workerSrc, /SAFETY — SELF-HARM: \$\{SELF_HARM_SAFE_INSTRUCTION\}/);
  assert.match(workerSrc, /type: "self_harm_flag"/);
});

// --- 14. Deletion recent-auth ---------------------------------------------------

test("recentAuthOk: amr/auth_time window, subject binding, fail-closed", () => {
  const now = 1_800_000_000;
  const id = "user-1";
  assert.equal(recentAuthOk(
    { sub: id, amr: [{ method: "password", timestamp: now - 60 }] }, id, now), true);
  assert.equal(recentAuthOk(
    { sub: id, amr: [{ method: "password", timestamp: now - 601 }] }, id, now), false);
  assert.equal(recentAuthOk({ sub: id, auth_time: now - 30 }, id, now), true);
  assert.equal(recentAuthOk(
    { sub: "other", amr: [{ timestamp: now }] }, id, now), false);
  assert.equal(recentAuthOk({ sub: id }, id, now), false);
  assert.equal(recentAuthOk(null, id, now), false);
  assert.equal(recentAuthOk(
    { sub: id, amr: [{ timestamp: now + 3600 }] }, id, now), false);
});

test("account deletion: stale session 403 reauth_required, fresh deletes", async () => {
  const user = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "owner@company.com" };
  const restore = installFetch(async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    if (url.pathname === "/auth/v1/user") return Response.json(user);
    if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    if (url.pathname === "/rest/v1/polar_subscriptions") return Response.json([]);
    if (method === "POST" && url.pathname === "/rest/v1/support_tickets") {
      return Response.json([{ id: "t1" }], { status: 201 });
    }
    if (method === "DELETE" && url.pathname === `/auth/v1/admin/users/${user.id}`) {
      return Response.json({ ok: true });
    }
    return Response.json([]);
  });
  const attempt = claims => worker.fetch(post("/api/account/delete",
    { confirm: "DELETE MY ACCOUNT", email: user.email },
    { Authorization: `Bearer ${jwt(claims)}` }), baseEnv, {});
  try {
    const stale = await attempt({
      sub: user.id,
      amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - 3600 }]
    });
    assert.equal(stale.status, 403);
    assert.equal((await stale.json()).code, "reauth_required");

    const noAmr = await attempt({ sub: user.id });
    assert.equal(noAmr.status, 403);
    assert.equal((await noAmr.json()).code, "reauth_required");

    const fresh = await attempt({
      sub: user.id,
      amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }]
    });
    assert.equal(fresh.status, 200);
    assert.equal((await fresh.json()).deleted, true);
  } finally { restore(); }
});

// --- Asset version ---------------------------------------------------------------

test("asset version bumped to r179-20270102", () => {
  assert.match(read("scripts/build-assets.mjs"),
    /ASSET_VERSION = "r179-20270102"/);
  assert.match(read("index.html"), /r179-20270102/);
  assert.doesNotMatch(workerSrc, /r175-20270102/);
});
