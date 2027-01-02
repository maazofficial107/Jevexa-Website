// r179 integration glue: bootstrap claim-or-queue (no edge ceiling, no
// fallback grant), welcome queue cron, welcome/notification endpoints,
// localized test email behind the OFF flag, pending/allocated banner,
// header bell, and registry-driven language selectors.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const workerSrc = read("worker.js");
const scriptSrc = read("script.js");
const indexSrc = read("index.html");

const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  TURNSTILE_SECRET_KEY: "unit-turnstile-secret",
  TURNSTILE_SITE_KEY: "unit-site-key"
};
const USER = { id: "11111111-1111-4111-8111-111111111111", email: "real@company.com" };
const RESET = "2027-01-03T00:00:00.000Z";

function harness({
  user = USER, wallet = [], tx = [], sub = [],
  claim = { status: 200, body: { ok: true, status: "granted", provisioned: true, balance: 100, monthly_allowance: 0, plan: "free", credits: 100, reset_at: RESET, granted_today: 1, cap: 500 } },
  welcomeStatus = { ok: true, status: "pending", reason: "daily_cap_reached", credits: 100, balance: 0, plan: "free", reset_at: RESET, notification: null },
  queueProcess = [{ ok: true, processed: 0, allocated: 0, rejected: 0, cancelled: 0, skipped_unconfirmed: 0, carry_over: 0, remaining_pending: 0, granted_today: 0 }],
  queueProcessStatus = 200,
  notifications = [], patchRows = [], checkRows = []
} = {}) {
  const calls = [];
  const original = globalThis.fetch;
  let queueIdx = 0;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: url.toString(), pathname: url.pathname, method, body });
    if (url.hostname === "api.resend.com") return Response.json({ id: "email-1" });
    if (url.pathname === "/auth/v1/user") {
      return user ? Response.json(user) : Response.json({ error: "no" }, { status: 401 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") return Response.json({ allowed: true });
    if (url.pathname === "/rest/v1/rpc/jevexa_welcome_claim_or_queue") {
      return Response.json(claim.body, { status: claim.status });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_welcome_status") return Response.json(welcomeStatus);
    if (url.pathname === "/rest/v1/rpc/jevexa_welcome_notification_ack") return Response.json({ ok: true, acked: 1 });
    if (url.pathname === "/rest/v1/rpc/jevexa_welcome_queue_process") {
      const bodyOut = queueProcess[Math.min(queueIdx, queueProcess.length - 1)];
      queueIdx += 1;
      return Response.json(bodyOut, { status: queueProcessStatus });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_telemetry_prune") return Response.json(0);
    if (url.pathname === "/rest/v1/workflow_schedules") return Response.json([]);
    if (url.pathname.startsWith("/rest/v1/rpc/")) return Response.json({ ok: true });
    if (url.pathname === "/rest/v1/user_credits") return Response.json(wallet);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json(tx);
    if (url.pathname === "/rest/v1/polar_subscriptions") return Response.json(sub);
    if (url.pathname === "/rest/v1/notifications") {
      if (method === "PATCH") return Response.json(patchRows);
      if (url.search.includes("select=id,read_at")) return Response.json(checkRows);
      return Response.json(notifications);
    }
    return Response.json([]);
  };
  return {
    calls,
    restore: () => { globalThis.fetch = original; },
    rpc: name => calls.filter(c => c.pathname === `/rest/v1/rpc/${name}`)
  };
}

const req = (path, { method = "POST", body = {}, auth = true } = {}) =>
  new Request("https://jevexaai.com" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.9",
      ...(auth ? { Authorization: "Bearer unit-token" } : {})
    },
    ...(method === "GET" || method === "HEAD" ? {} : { body: JSON.stringify(body) })
  });
const tick = () => new Promise(resolve => setImmediate(resolve));

// --- Bootstrap -------------------------------------------------------------

test("bootstrap pending: 200 queue shape, cap clamped to 500, guard domain, no edge ceiling, no telemetry", async () => {
  const h = harness({
    claim: { status: 200, body: {
      ok: true, status: "pending", provisioned: false, reason: "daily_cap_reached",
      credits: 100, balance: 0, monthly_allowance: 0, plan: "free",
      queued_at: "2027-01-02T10:00:00.000Z", eligible_after: RESET, reset_at: RESET,
      position: 3, granted_today: 500, cap: 500
    } }
  });
  try {
    const env = { ...baseEnv, JEVEXA_TELEMETRY_ENABLED: "true", JEVEXA_WELCOME_GLOBAL_DAILY_CAP: "9999" };
    const res = await worker.fetch(req("/api/auth/bootstrap"), env, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, "pending");
    assert.equal(body.provisioned, false);
    assert.equal(body.balance, 0);
    assert.equal(body.credits, 100);
    assert.equal(body.reason, "daily_cap_reached");
    assert.equal(body.reset_at, RESET);
    assert.equal(body.eligible_after, RESET);
    assert.equal(body.position, 3);
    assert.equal(body.granted_today, 500);
    assert.equal(body.cap, 500);
    assert.equal(body.message_key, "welcome_credits_pending");
    assert.deepEqual(body.welcome, { status: "pending", credits: 100, reset_at: RESET });
    const claimCalls = h.rpc("jevexa_welcome_claim_or_queue");
    assert.equal(claimCalls.length, 1);
    assert.deepEqual(claimCalls[0].body, {
      p_user_id: USER.id, p_cap: 500, p_guard_domain: "company.com"
    });
    const buckets = h.rpc("jevexa_rate_limit_check").map(c => String(c.body.p_key).split(":")[0]);
    assert.ok(!buckets.includes("global_welcome_daily"), "edge ceiling removed");
    await tick(); await tick();
    assert.equal(h.rpc("jevexa_telemetry_record").length, 0,
      "pending signup does not record signup_completed");
  } finally { h.restore(); }
});

test("bootstrap granted: provisioned passthrough + signup_completed telemetry", async () => {
  const h = harness();
  try {
    const env = { ...baseEnv, JEVEXA_TELEMETRY_ENABLED: "true" };
    const res = await worker.fetch(req("/api/auth/bootstrap"), env, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "granted");
    assert.equal(body.provisioned, true);
    assert.equal(body.balance, 100);
    assert.deepEqual(body.welcome, { status: "granted", credits: 100, reset_at: RESET });
    await tick(); await tick();
    const telemetry = h.rpc("jevexa_telemetry_record");
    assert.equal(telemetry.length, 1);
    assert.match(JSON.stringify(telemetry[0].body), /signup_completed/);
  } finally { h.restore(); }
});

test("bootstrap RPC failure: 503 fail-closed, no fallback grant path touched", async () => {
  const h = harness({ claim: { status: 500, body: { message: "boom" } } });
  try {
    const res = await worker.fetch(req("/api/auth/bootstrap"), baseEnv, {});
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "welcome_claim_unavailable");
    assert.equal(h.rpc("jevexa_provision_welcome_wallet").length, 0);
    const writes = h.calls.filter(c =>
      (c.pathname === "/rest/v1/user_credits" || c.pathname === "/rest/v1/credit_transactions")
      && c.method !== "GET");
    assert.deepEqual(writes, [], "no REST fallback grant");
  } finally { h.restore(); }
});

test("bootstrap returning/funded wallet: direct wallet response, no claim RPC", async () => {
  for (const opts of [
    { wallet: [{ balance: 42, monthly_allowance: 0, plan: "free" }] },
    { wallet: [{ balance: 0, monthly_allowance: 0, plan: "free" }], tx: [{ id: "t1" }] },
    { wallet: [{ balance: 0, monthly_allowance: 1000, plan: "lite" }] }
  ]) {
    const h = harness(opts);
    try {
      const res = await worker.fetch(req("/api/auth/bootstrap"), baseEnv, {});
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.provisioned, false);
      assert.equal(h.rpc("jevexa_welcome_claim_or_queue").length, 0);
    } finally { h.restore(); }
  }
});

test("bootstrap paid subscription: disposable guard skipped, claim RPC safe passthrough", async () => {
  const h = harness({
    user: { id: USER.id, email: "farm@mailinator.com" },
    wallet: [{ balance: 0, monthly_allowance: 0, plan: "free" }],
    sub: [{ subscription_id: "s1" }],
    claim: { status: 200, body: {
      ok: true, status: "not_eligible", provisioned: false, reason: "paid_plan",
      credits: 100, balance: 0, monthly_allowance: 0, plan: "free", reset_at: RESET, cap: 500
    } }
  });
  try {
    const res = await worker.fetch(req("/api/auth/bootstrap"), baseEnv, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "not_eligible");
    assert.equal(body.provisioned, false);
    assert.equal(h.rpc("jevexa_welcome_claim_or_queue").length, 1);
  } finally { h.restore(); }
});

// --- Cron ------------------------------------------------------------------

test("cron welcome_queue_process: limit/cap args, full-batch repeat, counts-only log", async t => {
  const logs = [];
  t.mock.method(console, "log", (...a) => logs.push(a.join(" ")));
  const h = harness({
    queueProcess: [
      { ok: true, processed: 500, allocated: 500, rejected: 0, cancelled: 0, skipped_unconfirmed: 0, carry_over: 0, remaining_pending: 3, granted_today: 500 },
      { ok: true, processed: 3, allocated: 0, rejected: 0, cancelled: 3, skipped_unconfirmed: 0, carry_over: 0, remaining_pending: 0, granted_today: 500 }
    ]
  });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2027, 0, 3, 0, 1) }, baseEnv);
    const calls = h.rpc("jevexa_welcome_queue_process");
    assert.equal(calls.length, 2, "processed==limit repeats once here");
    assert.deepEqual(calls[0].body, { p_limit: 500, p_cap: 500 });
    const summary = logs.find(l => l.includes('"type":"welcome_queue_process"'));
    assert.ok(summary, "counts logged");
    const parsed = JSON.parse(summary);
    assert.equal(parsed.processed, 503);
    assert.equal(parsed.allocated, 500);
    assert.equal(parsed.batches, 2);
    assert.ok(!summary.includes(USER.id) && !summary.includes("@"), "no PII in log");
    assert.ok(logs.some(l => l.includes('"task":"welcome_queue_process"') && l.includes('"ok":true')));
  } finally { h.restore(); }
});

test("cron welcome queue: rejected spike operator alert; missing RPC pre-migration skips cleanly", async t => {
  const warns = [];
  t.mock.method(console, "warn", (...a) => warns.push(a.join(" ")));
  t.mock.method(console, "log", () => {});
  let h = harness({
    queueProcess: [{ ok: true, processed: 12, allocated: 0, rejected: 12, cancelled: 0, skipped_unconfirmed: 0, carry_over: 0, remaining_pending: 0, granted_today: 0 }]
  });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2027, 0, 3, 0, 2) }, baseEnv);
    assert.ok(warns.some(l => l.includes("welcome_queue_rejected_spike")), "operator alert logged");
  } finally { h.restore(); }

  h = harness({ queueProcessStatus: 404, queueProcess: [{ code: "PGRST202", message: "Could not find the function" }] });
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2027, 0, 3, 0, 3) }, baseEnv);
  } finally { h.restore(); }
});

// --- Endpoints -------------------------------------------------------------

test("welcome/notification endpoints: unauth 401, wrong method 405", async () => {
  const h = harness({ user: null });
  try {
    for (const [path, method] of [
      ["/api/welcome-status", "GET"],
      ["/api/welcome-notification/ack", "POST"],
      ["/api/notifications", "GET"],
      ["/api/notifications/read", "POST"]
    ]) {
      const res = await worker.fetch(req(path, { method, auth: false }), baseEnv, {});
      assert.equal(res.status, 401, path);
    }
    const wrong = await worker.fetch(req("/api/welcome-status", { method: "POST" }), baseEnv, {});
    assert.equal(wrong.status, 405);
    const wrong2 = await worker.fetch(req("/api/notifications/read", { method: "GET" }), baseEnv, {});
    assert.equal(wrong2.status, 405);
  } finally { h.restore(); }
});

test("welcome-status + ack happy path passthrough", async () => {
  const h = harness({
    welcomeStatus: {
      ok: true, status: "allocated", reason: null, credits: 100, balance: 100,
      plan: "free", reset_at: RESET,
      notification: { id: "n1", type: "welcome_credits_added",
        payload: { title_key: "welcome_credits_added", title: "Your 100 Welcome Credits Have Been Added!", credits: 100 },
        created_at: "2027-01-03T00:00:30.000Z" }
    }
  });
  try {
    const res = await worker.fetch(req("/api/welcome-status", { method: "GET" }), baseEnv, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "allocated");
    assert.equal(body.notification.payload.title, "Your 100 Welcome Credits Have Been Added!");
    assert.deepEqual(body.welcome, { status: "allocated", credits: 100, reset_at: RESET });
    const ack = await worker.fetch(req("/api/welcome-notification/ack"), baseEnv, {});
    assert.equal(ack.status, 200);
    assert.deepEqual(await ack.json(), { ok: true, acked: 1 });
    assert.deepEqual(h.rpc("jevexa_welcome_notification_ack")[0].body, { p_user_id: USER.id });
  } finally { h.restore(); }
});

test("notifications list is own-row filtered with unread count; read marks own row only", async () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const h = harness({
    notifications: [
      { id, type: "welcome_credits_added", payload: { title_key: "welcome_credits_added" }, created_at: RESET, read_at: null },
      { id: "33333333-3333-4333-8333-333333333333", type: "info", payload: {}, created_at: RESET, read_at: RESET }
    ],
    patchRows: [{ id, read_at: RESET }]
  });
  try {
    const res = await worker.fetch(req("/api/notifications", { method: "GET" }), baseEnv, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.notifications.length, 2);
    assert.equal(body.unread_count, 1);
    const listCall = h.calls.find(c => c.pathname === "/rest/v1/notifications" && c.method === "GET");
    assert.ok(listCall.url.includes(`user_id=eq.${USER.id}`), "own-row filter");
    assert.ok(listCall.url.includes("limit=20"));

    const readRes = await worker.fetch(
      req("/api/notifications/read", { body: { id } }), baseEnv, {});
    assert.equal(readRes.status, 200);
    assert.deepEqual(await readRes.json(), { ok: true, id, read: true, updated: true });
    const patch = h.calls.find(c => c.pathname === "/rest/v1/notifications" && c.method === "PATCH");
    assert.ok(patch.url.includes(`id=eq.${id}`) && patch.url.includes(`user_id=eq.${USER.id}`),
      "update scoped to own row");
    assert.ok(patch.body.read_at, "read_at set");
  } finally { h.restore(); }
});

test("notifications read: foreign/missing id 404, invalid id 400", async () => {
  const h = harness({ patchRows: [], checkRows: [] });
  try {
    const foreign = await worker.fetch(req("/api/notifications/read",
      { body: { id: "44444444-4444-4444-8444-444444444444" } }), baseEnv, {});
    assert.equal(foreign.status, 404);
    const invalid = await worker.fetch(req("/api/notifications/read",
      { body: { id: "not-a-uuid" } }), baseEnv, {});
    assert.equal(invalid.status, 400);
  } finally { h.restore(); }
});

// --- Email -----------------------------------------------------------------

test("test email OFF flag: 503, zero provider sends", async () => {
  const h = harness();
  try {
    const res = await worker.fetch(req("/api/notifications/test-email"), baseEnv, {});
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "email_notifications_not_enabled");
    assert.equal(h.calls.filter(c => c.url.includes("api.resend.com")).length, 0);
  } finally { h.restore(); }
});

test("test email ON: localized render from account language/timezone metadata", async () => {
  const h = harness({
    user: { id: USER.id, email: "real@company.com",
      user_metadata: { full_name: "Real User", language: "urdu", regional: { timezone: "Asia/Karachi" } } }
  });
  try {
    const env = { ...baseEnv, EMAIL_NOTIFICATIONS_ENABLED: "true", RESEND_API_KEY: "unit-resend-key" };
    const res = await worker.fetch(req("/api/notifications/test-email"), env, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.sent, true);
    assert.equal(body.locale, "urdu");
    const send = h.calls.find(c => c.url.includes("api.resend.com"));
    assert.ok(send, "provider called once");
    assert.deepEqual(send.body.to, ["real@company.com"], "own inbox only");
    assert.match(send.body.html, /dir="rtl"/);
    assert.match(send.body.html, /Asia\/Karachi/);
    assert.notEqual(send.body.subject, "JEVEXA email notifications test",
      "subject localized, not the old hardcoded English");
  } finally { h.restore(); }
});

// --- Client / markup / wiring source ---------------------------------------

test("client banner: pending countdown 1s + local reset, allocated exact title + ack", () => {
  assert.match(scriptSrc, /Your 100 welcome credits are pending\. They will be added automatically on \{reset_time\} \(in \{countdown\}\)\./);
  assert.match(scriptSrc, /JEVEXA_REGIONAL\?\.formatDateTime/);
  assert.match(scriptSrc, /setInterval\(render, 1000\)/);
  assert.match(scriptSrc, /'Your 100 Welcome Credits Have Been Added!'/);
  assert.match(scriptSrc, /\/api\/welcome-notification\/ack/);
  assert.match(scriptSrc, /\/api\/welcome-status/);
  assert.match(scriptSrc, /JEVEXA_WELCOME\?\.handleBootstrap/);
  assert.match(scriptSrc, /\/api\/notifications\/read/);
});

test("bell markup minimal + signed-in only, dropdown list and unread dot", () => {
  assert.match(indexSrc, /id="jevexaNotifications" class="jevexa-notifications" hidden/);
  assert.match(indexSrc, /id="jevexaNotificationsToggle"[^>]*aria-label="Notifications"/);
  assert.match(indexSrc, /id="jevexaNotificationsDot"/);
  assert.match(indexSrc, /id="jevexaNotificationsList"/);
  assert.match(scriptSrc, /notificationsBell\.hidden = !signedIn/);
  assert.match(scriptSrc, /jevexaRefreshNotifications/);
});

test("language selectors derive from registry; index select values are registry codes", () => {
  assert.match(scriptSrc, /window\.JEVEXA_I18N\?\.selectorOptions\?\.\(\)/);
  assert.ok(!scriptSrc.includes("JEVEXA_PROFILE_LANGUAGES"), "hardcoded profile array gone");
  assert.match(scriptSrc, /jevexaLanguageSelectorOptions\(\)/);
  const registryCodes = ["auto", "en", "roman_urdu", "urdu", "hindi", "es", "fr", "de", "ar"];
  for (const selectId of ["outreachLanguage", "chatLanguageSelect"]) {
    const block = indexSrc.match(new RegExp(`<select id="${selectId}"[^>]*>([\\s\\S]*?)</select>`));
    assert.ok(block, selectId);
    const values = [...block[1].matchAll(/<option value="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(values, registryCodes, selectId);
  }
});

test("wiring: package check covers new modules; worker has no edge ceiling or direct-provision call", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts.check, /node --check email-templates\.mjs/);
  assert.match(pkg.scripts.check, /node --check welcome-queue\.mjs/);
  assert.ok(!workerSrc.includes("global_welcome_daily"));
  assert.ok(!workerSrc.includes("jevexa_provision_welcome_wallet"));
  assert.match(workerSrc, /import \{ renderEmail \} from "\.\/email-templates\.mjs";/);
  assert.match(workerSrc, /runTask\("welcome_queue_process"/);
});
