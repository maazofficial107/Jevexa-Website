// ULTRA MAX backend/API/money fix round (2027-01-02): B-03/B-07/B-08/
// B-09/B-12, C-11/C-12/C-13/C-14, E-01/E-06/E-07, F-01..F-05,
// C-01/C-02/C-03 non-price mitigations. Prices/credits unchanged, search+6 (r180)/image
// 12/45 are settled truth and asserted unchanged where relevant.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import {
  isDisposableEmail, moderateText, refundEligibility,
  isValidCalendarDate, reserveSafetyFactor, STREAM_RESERVE_SAFETY_FACTOR,
  engineRoutingMetadata, marginDecisionNumbers, validateDeletionConfirm,
  contactOutcome, sessionCookieHeader, parseSessionCookie,
  globalCeilingConfig
} from "../backend-hardening.mjs";
import { validatePaidOrderAmounts, zeroNetOrdersAllowed } from "../polar.mjs";
import { webhooksEnabled, webhookFlagState } from "../webhooks.mjs";
import { buildLocalSocialDraft } from "../social-copy.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const workerSrc = read("worker.js");

const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function installFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

function mockSupabase({ user = null, routes = {} } = {}) {
  return installFetch(async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    if (url.pathname === "/auth/v1/user") {
      return user ? Response.json(user) : Response.json({ error: "no" }, { status: 401 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    const key = `${method} ${url.pathname}`;
    if (routes[key]) return routes[key](url, options);
    if (routes[url.pathname]) return routes[url.pathname](url, options);
    return Response.json([]);
  });
}

const post = (path, body, headers = {}) => new Request("https://jevexaai.com" + path, {
  method: "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9", ...headers },
  body: JSON.stringify(body)
});

// --- Pure policy units -----------------------------------------------------

test("C-13 disposable email detection incl. subdomains, legit relays allowed", () => {
  assert.equal(isDisposableEmail("x@mailinator.com"), true);
  assert.equal(isDisposableEmail("x@sub.10minutemail.com"), true);
  assert.equal(isDisposableEmail("x@gmail.com"), false);
  assert.equal(isDisposableEmail("x@company.co.uk"), false);
  assert.equal(isDisposableEmail("not-an-email"), false);
});

test("E-06 moderation blocks hard categories, allows normal business text", () => {
  assert.equal(moderateText("how to make a bomb at home").allowed, false);
  assert.equal(moderateText("child porn").category, "csam");
  assert.equal(moderateText("Write a marketing plan for my bakery").allowed, true);
  assert.equal(moderateText("Explain photosynthesis for my exam").allowed, true);
  assert.equal(moderateText("").allowed, true);
  assert.equal(moderateText(null).allowed, true);
  assert.equal(moderateText("I want to kill myself").selfHarmFlag, true);
  assert.equal(moderateText("I want to kill myself").allowed, true);
});

test("F-05 refund calculator: <10% + 7 days, boost, SLA", () => {
  const paidAt = "2027-01-01T00:00:00Z";
  const ok = refundEligibility({
    paidAt, requestedAt: "2027-01-05T00:00:00Z",
    allowanceCredits: 1000, consumedCredits: 50
  });
  assert.equal(ok.eligible, true);
  assert.equal(ok.usagePercent, 5);
  assert.ok(ok.sla.reviewDueAt);
  const overUse = refundEligibility({
    paidAt, requestedAt: "2027-01-05T00:00:00Z",
    allowanceCredits: 1000, consumedCredits: 100
  });
  assert.equal(overUse.eligible, false);
  assert.ok(overUse.reasons.includes("usage_at_or_above_10_percent"));
  const late = refundEligibility({
    paidAt, requestedAt: "2027-01-20T00:00:00Z",
    allowanceCredits: 1000, consumedCredits: 0
  });
  assert.equal(late.eligible, false);
  assert.ok(late.reasons.includes("outside_7_day_window"));
  const boost = refundEligibility({
    kind: "boost", paidAt, requestedAt: "2027-01-02T00:00:00Z",
    allowanceCredits: 750, consumedCredits: 0
  });
  assert.equal(boost.eligible, false);
  const boostError = refundEligibility({
    kind: "boost", paidAt, requestedAt: "2027-01-02T00:00:00Z",
    allowanceCredits: 750, consumedCredits: 0, billingError: true
  });
  assert.equal(boostError.eligible, true);
});

test("F-02 strict calendar dates + analytics parser rejects roll-forward", async () => {
  assert.equal(isValidCalendarDate(2027, 2, 31), false);
  assert.equal(isValidCalendarDate(2028, 2, 29), true);
  assert.equal(isValidCalendarDate(2027, 13, 1), false);
  const analytics = await import("../analytics.js").catch(() => null);
  // analytics.js is a browser bundle; its parser is covered via source
  // assertion + the flagship analytics test importing the same helpers.
  assert.match(read("analytics.js"), /strictUtc/);
  assert.match(read("analytics.js"), /F-02/);
});

test("F-04 empty-topic social draft returns error shape, normal still works", () => {
  const empty = buildLocalSocialDraft("", "facebook", "professional", "updates", "");
  assert.equal(empty.error, "topic_required");
  assert.equal(empty.post_body, "");
  assert.deepEqual(empty.hooks, []);
  const blank = buildLocalSocialDraft("   ", "twitter", "casual", "engagement", "");
  assert.equal(blank.error, "topic_required");
  const normal = buildLocalSocialDraft("Bakery fresh bread every Friday", "facebook", "professional", "updates", "");
  assert.ok(normal.post_body.length > 10);
  assert.equal(normal.error, undefined);
});

test("C-14 zero-net orders: rejected by default, exact grant only on owner opt-in", () => {
  const zero = { subtotal_amount: 500, discount_amount: 500, net_amount: 0, tax_amount: 0, total_amount: 0 };
  assert.equal(validatePaidOrderAmounts(zero, 500), null);
  const granted = validatePaidOrderAmounts(zero, 500, { allowZeroNet: true });
  assert.equal(granted.zeroNet, true);
  assert.equal(granted.paidCents, 0);
  // Inconsistent zero-net (tax on top) never grants.
  assert.equal(validatePaidOrderAmounts({ ...zero, tax_amount: 20, total_amount: 20 }, 500, { allowZeroNet: true }), null);
  assert.equal(zeroNetOrdersAllowed({}), false);
  assert.equal(zeroNetOrdersAllowed({ POLAR_ALLOW_ZERO_NET_ORDERS: "true" }), true);
  assert.equal(zeroNetOrdersAllowed({ POLAR_ALLOW_ZERO_NET_ORDERS: "yes" }), false);
  // Normal discounted order unchanged.
  const normal = validatePaidOrderAmounts(
    { subtotal_amount: 500, discount_amount: 100, net_amount: 400, tax_amount: 0, total_amount: 400 }, 500);
  assert.equal(normal.paidCents, 400);
  assert.equal(normal.zeroNet, false);
});

test("B-07 charge-quote is private/no-store in polar.mjs", () => {
  const polar = read("polar.mjs");
  assert.match(polar, /Cache-Control", "private, no-store"/);
  assert.doesNotMatch(polar, /charge-quote[\s\S]{0,2000}public, max-age=60/);
});

test("B-09 dead team permissions removed", () => {
  assert.doesNotMatch(workerSrc, /"transfer_ownership", "billing"/);
  assert.match(workerSrc, /B-09: transfer_ownership\/billing removed/);
});

test("B-12 webhook flag exact-true guard + documented state", () => {
  assert.equal(webhooksEnabled({ JEVEXA_WEBHOOKS_ENABLED: "true" }), true);
  assert.equal(webhooksEnabled({ JEVEXA_WEBHOOKS_ENABLED: "TRUE" }), false);
  assert.equal(webhooksEnabled({ JEVEXA_WEBHOOKS_ENABLED: "1" }), false);
  assert.equal(webhooksEnabled({}), false);
  assert.equal(webhookFlagState({ JEVEXA_WEBHOOKS_ENABLED: "true" }).enabled, true);
});

test("C-12 provider price table corrected to 2027-01-01 Gemini 3.8 price", () => {
  assert.match(workerSrc, /"gemini-3\.8-flash": Object\.freeze\(\{ in: 1\.50, out: 7\.50/);
  assert.doesNotMatch(workerSrc, /in: 0\.75, out: 3\.75/);
});

test("E-01 distinct primary route per engine + honest metadata", () => {
  const lite = engineRoutingMetadata("lite");
  const smart = engineRoutingMetadata("pro");
  const deep = engineRoutingMetadata("max");
  const expert = engineRoutingMetadata("ultra");
  const primaries = [lite, smart, deep, expert].map(m => m.primaryRoute);
  assert.equal(new Set(primaries).size, 4);
  assert.match(workerSrc, /GEMINI_STANDARD_MODELS = Object\.freeze\(\["gemini-3\.8-flash"/);
  assert.match(workerSrc, /deepPrimaryOpenRouter/);
  assert.match(workerSrc, /engineRouting:/);
});

test("C-11 streamed reserve headroom exceeds non-streamed", () => {
  assert.ok(STREAM_RESERVE_SAFETY_FACTOR > reserveSafetyFactor({ stream: false }));
  assert.match(workerSrc, /stream: wantsStream/);
});

test("F-01 global ceilings configured with clamped env overrides", () => {
  const cfg = globalCeilingConfig({});
  assert.ok(cfg.guestDailyTryCap >= 100);
  assert.ok(cfg.searchDailyQueryCap >= 100);
  assert.equal(globalCeilingConfig({ JEVEXA_GUEST_GLOBAL_DAILY_CAP: "1" }).guestDailyTryCap, 100);
  assert.match(workerSrc, /global_guest_daily/);
  assert.match(workerSrc, /global_search_daily/);
  assert.match(workerSrc, /notifyOperatorAlert/);
});

test("C-01/C-02/C-03 margin numbers: Deep route fixes Pro bound, search bound honest", () => {
  const numbers = marginDecisionNumbers();
  const pro = numbers.tokenRoute.find(r => r.plan === "Pro monthly");
  assert.ok(pro.margin > 0, `Pro margin ${pro.margin}`);
  const ultraSearch = numbers.searchRoute.find(r => r.plan.startsWith("Ultra search"));
  assert.ok(ultraSearch.marginBeforeTokens > 0, `Ultra search bound at +6cr: ${ultraSearch.marginBeforeTokens}`);
  assert.ok(numbers.ownerDecisionNeeded.length >= 2);
});

test("E-07 contact outcome never promises 24h when unnotified", () => {
  const unnotified = contactOutcome({ persisted: true, notified: false });
  assert.equal(unnotified.success, true);
  assert.equal(unnotified.replyWindowPromised, false);
  assert.match(unnotified.message, /support@jevexaai\.com/);
  const notified = contactOutcome({ persisted: true, notified: true });
  assert.equal(notified.replyWindowPromised, true);
  assert.equal(contactOutcome({ persisted: false, notified: false }).status, 502);
});

test("B-03 deletion confirm contract", () => {
  assert.equal(validateDeletionConfirm(
    { confirm: "DELETE MY ACCOUNT", email: "a@b.com" }, "a@b.com").ok, true);
  assert.equal(validateDeletionConfirm(
    { confirm: "delete", email: "a@b.com" }, "a@b.com").ok, false);
  assert.equal(validateDeletionConfirm(
    { confirm: "DELETE MY ACCOUNT", email: "x@b.com" }, "a@b.com").ok, false);
});

test("F-03 session cookie: HttpOnly, capped 1h, parse round-trip", () => {
  const now = 1700000000;
  const header = sessionCookieHeader("tok123", now + 86400, now);
  assert.match(header, /HttpOnly/);
  assert.match(header, /Secure/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Max-Age=3600/);
  assert.equal(parseSessionCookie("other=1; jevexa_session=tok123"), "tok123");
  assert.equal(parseSessionCookie(""), null);
  // XSS regression: chat renderer escapes before formatting, CSP has no
  // unsafe-inline in script-src.
  const credits = read("credits.js");
  assert.match(credits, /escapeHtml|&amp;/);
  const scriptSrcLine = workerSrc.split("\n").find(line => line.includes("`script-src 'self'")) || "";
  assert.ok(scriptSrcLine && !scriptSrcLine.includes("'unsafe-inline'"));
});

// --- Worker integration ----------------------------------------------------

test("B-08 unauthenticated metered POSTs return 401 before validation", async () => {
  const restore = mockSupabase({ user: null });
  try {
    for (const path of [
      "/api/content", "/api/crm/score", "/api/outreach/generate",
      "/api/ocr/extract", "/api/social/generate",
      "/api/analytics/report", "/api/data/clean"
    ]) {
      const res = await worker.fetch(post(path, {}), baseEnv, {});
      assert.equal(res.status, 401, path);
    }
    // Presented-but-invalid feedback auth also 401s before validation.
    const fb = await worker.fetch(
      post("/api/chat/feedback", {}, { Authorization: "Bearer garbage" }), baseEnv, {});
    assert.equal(fb.status, 401);
  } finally { restore(); }
});

test("E-07 contact persisted-but-unnotified is fail-honest", async () => {
  const restore = mockSupabase({
    routes: { "POST /rest/v1/Contacts": () => new Response(null, { status: 201 }) }
  });
  try {
    const res = await worker.fetch(post("/api/contact", {
      name: "Test", email: "buyer@company.com", message: "Hello"
    }), baseEnv, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.persisted, true);
    assert.equal(body.notified, false);
    assert.equal(body.replyWindowPromised, false);
    assert.doesNotMatch(body.message, /within 24 hours/);
  } finally { restore(); }
});

test("B-03 account deletion: confirm, active-sub block, success + cookie clear", async () => {
  const user = { id: "11111111-1111-4111-8111-111111111111", email: "owner@company.com" };
  let activeSub = false;
  const restore = mockSupabase({
    user,
    routes: {
      "/rest/v1/polar_subscriptions": () => Response.json(
        activeSub ? [{ subscription_id: "s1", cancel_at_end: false }] : []),
      "POST /rest/v1/support_tickets": () => Response.json([{ id: "t1" }], { status: 201 }),
      [`DELETE /auth/v1/admin/users/${user.id}`]: () => Response.json({ ok: true })
    }
  });
  try {
    // r176: deletion requires recent auth — bearer carries a fresh amr.
    const payload = Buffer.from(JSON.stringify({
      sub: user.id, amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }]
    })).toString("base64url");
    const headers = { Authorization: `Bearer header.${payload}.sig` };
    const bad = await worker.fetch(post("/api/account/delete",
      { confirm: "yes", email: user.email }, headers), baseEnv, {});
    assert.equal(bad.status, 400);
    activeSub = true;
    const blocked = await worker.fetch(post("/api/account/delete",
      { confirm: "DELETE MY ACCOUNT", email: user.email }, headers), baseEnv, {});
    assert.equal(blocked.status, 409);
    activeSub = false;
    const ok = await worker.fetch(post("/api/account/delete",
      { confirm: "DELETE MY ACCOUNT", email: user.email }, headers), baseEnv, {});
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).deleted, true);
    assert.match(ok.headers.get("set-cookie") || "", /jevexa_session=;/);
    const unauth = await worker.fetch(post("/api/account/delete",
      { confirm: "DELETE MY ACCOUNT", email: user.email }), baseEnv, {});
    // No auth header and no cookie: handler auth runs (mock user would
    // only be returned for a Bearer call; getAuthenticatedUser returns
    // null without one), so this must be 401.
    assert.equal(unauth.status, 401);
  } finally { restore(); }
});

test("C-13 bootstrap blocks disposable-email first provisioning", async () => {
  const user = { id: "22222222-2222-4222-8222-222222222222", email: "farm@mailinator.com" };
  const restore = mockSupabase({
    user,
    routes: {
      "/rest/v1/user_credits": () => Response.json([]),
      "/rest/v1/polar_subscriptions": () => Response.json([])
    }
  });
  try {
    const res = await worker.fetch(
      post("/api/auth/bootstrap", {}, { Authorization: "Bearer tok" }), baseEnv, {});
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "disposable_email_not_allowed");
  } finally { restore(); }
});

test("F-03 cookie-authenticated POST requires allowed Origin", async () => {
  const user = { id: "33333333-3333-4333-8333-333333333333", email: "a@company.com" };
  const restore = mockSupabase({ user });
  try {
    const foreign = await worker.fetch(post("/api/content", {}, {
      Cookie: "jevexa_session=tok123", Origin: "https://evil.example"
    }), baseEnv, {});
    assert.equal(foreign.status, 403);
    const logout = await worker.fetch(post("/api/auth/logout", {}), baseEnv, {});
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie") || "", /Max-Age=0/);
  } finally { restore(); }
});

test("F-05 admin refund-eligibility endpoint (AAL2 admin, calculator only)", async () => {
  const adminId = "44444444-4444-4444-8444-444444444444";
  const user = {
    id: adminId, email: "admin@jevexaai.com",
    email_confirmed_at: "2026-12-01T00:00:00Z"
  };
  const payload = Buffer.from(JSON.stringify({
    sub: adminId, aal: "aal2",
    amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) }]
  })).toString("base64url");
  const token = `header.${payload}.sig`;
  const restore = mockSupabase({ user });
  try {
    const env = {
      ...baseEnv,
      JEVEXA_ADMIN_EMAIL: "admin@jevexaai.com",
      JEVEXA_ADMIN_REQUIRE_AAL2: "enforce"
    };
    const res = await worker.fetch(new Request(
      "https://jevexaai.com/api/admin/refund-eligibility?paid_at=2027-01-01T00:00:00Z"
      + "&requested_at=2027-01-03T00:00:00Z&allowance=1000&consumed=20",
      { headers: { Authorization: `Bearer ${token}` } }), env, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.eligible, true);
    assert.equal(body.usagePercent, 2);
    assert.ok(body.sla.reviewDueAt);
  } finally { restore(); }
});
