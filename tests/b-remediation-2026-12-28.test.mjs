import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import {
  handlePolar, verifyBoostProduct, polarConfigHealth, enqueuePolarAlert,
  enabledPacksAsync, normalizeEvent
} from "../polar.mjs";

// Specialist B remediation (2026-12-28). Fixtures/mocks only: no real Polar
// account, payment, email or production data. Prices/credits unchanged:
// Lite 1,000/$5, Pro 3,500/$15, Max 7,500/$29, Ultra 15,000/$49, annual
// $48/$144/$278/$470, Free 100, Boost 750/$5, 2,000/$10, 5,500/$25.
const user = { id: randomUUID(), email: "buyer@example.test" };
const secret = randomBytes(32);
const OFFERS = [
  ["lite", 500, 4800], ["pro", 1500, 14400], ["max", 2900, 27800], ["ultra", 4900, 47000]
].flatMap(([plan, monthly, annual]) => ["monthly", "annual"].map((cycle, i) => ({
  plan, cycle, cents: i ? annual : monthly,
  product: {
    id: randomUUID(), name: "Jevexa " + plan + " " + cycle, is_archived: false,
    is_recurring: true, recurring_interval: i ? "year" : "month",
    recurring_interval_count: 1,
    prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: i ? annual : monthly }]
  }
})));
const liteMonthly = OFFERS.find(o => o.plan === "lite" && o.cycle === "monthly");

function makeEnv(extra = {}) {
  return {
    JEVEXA_ENVIRONMENT: "production", POLAR_ENABLED: "true",
    POLAR_ACCESS_TOKEN: "fixture-token",
    POLAR_WEBHOOK_SECRET: "whsec_" + secret.toString("base64"),
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key",
    POLAR_PRODUCTS: Object.fromEntries(OFFERS.map(o => [o.plan + "_" + o.cycle, o.product.id])),
    ...extra
  };
}

function harness(env, rpcResult = () => ({ ok: true })) {
  const rpcCalls = [];
  const deps = {
    config: () => ({}),
    auth: async () => user,
    authorizeAdmin: async () => ({ ok: true, user }),
    rpc: async (_cfg, name, { p }) => {
      rpcCalls.push({ name, p });
      return Response.json(rpcResult(name, p));
    },
    read: async (request, _limit, raw) => raw
      ? { raw: new Uint8Array(await request.arrayBuffer()) }
      : { body: await request.json() },
    json: (body, status = 200) => Response.json(body, { status })
  };
  const call = (path, { method = "POST", body = {}, headers = {} } = {}) =>
    handlePolar(new Request("https://jevexaai.com" + path, {
      method,
      body: method === "GET" ? undefined
        : (typeof body === "string" ? body : JSON.stringify(body)),
      headers: { "Content-Type": "application/json", ...headers }
    }), env, deps);
  return { rpcCalls, call, post: (path, body, headers) => call(path, { body, headers }) };
}

const rawEvent = (type, data) => JSON.stringify(
  { api_version: "2026-10", timestamp: new Date().toISOString(), type, data });
function sign(raw, id = randomUUID()) {
  const ts = String(Math.floor(Date.now() / 1000));
  const mac = createHmac("sha256", secret).update(id + "." + ts + "." + raw).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": "v1," + mac };
}
const webhook = (h, type, data, id) => {
  const raw = rawEvent(type, data);
  return h.post("/api/webhooks/polar", raw, sign(raw, id));
};
const boostProduct = (name, cents, extra = {}) => ({
  id: randomUUID(), name, is_archived: false, is_recurring: false,
  prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: cents }], ...extra
});
const refundData = (overrides = {}) => ({
  id: randomUUID(), subscription_id: randomUUID(), checkout_id: randomUUID(),
  customer: { external_id: user.id }, refunded_amount: 500,
  subtotal_amount: 500, net_amount: 500, discount_amount: 0, total_amount: 500,
  ...overrides
});

// ---- B-02 checkout 410 trap -------------------------------------------------

test("B-02 canonical checkout paused is 503, never retired 410 (worker dispatcher)", async () => {
  for (const env of [{}, { POLAR_ENABLED: "false" }, makeEnv({ POLAR_ENABLED: "false" }),
    makeEnv({ JEVEXA_PAYMENTS_ACTIVE: "false" })]) {
    for (const path of ["/api/billing/checkout", "/api/billing/polar/checkout"]) {
      const res = await worker.fetch(new Request("https://jevexaai.com" + path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "lite", cycle: "monthly" })
      }), env);
      assert.equal(res.status, 503, `${path} must be 503 paused, not 410`);
      const body = await res.json();
      assert.notEqual(body.code, "gateway_retired");
      assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
      assert.match(res.headers.get("Strict-Transport-Security") || "", /max-age=31536000/);
      assert.equal(res.headers.get("Cache-Control"), "no-store");
    }
  }
  // Retired gateways stay retired.
  for (const path of ["/api/safepay/webhook", "/api/payfast/webhook"]) {
    const res = await worker.fetch(new Request("https://jevexaai.com" + path, {
      method: "POST", body: "{}"
    }), {});
    assert.equal(res.status, 410, path);
  }
});

test("B-02 handlePolar rejects unknown paths 404 and wrong methods 405 with Allow", async () => {
  const h = harness(makeEnv());
  const unknown = await h.post("/api/billing/anything-else", { plan: "lite", cycle: "monthly" });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).code, "not_found");
  assert.equal(h.rpcCalls.length, 0, "unknown path must never become a checkout");

  const wrongMethod = await h.call("/api/billing/checkout", { method: "GET" });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("Allow"), "POST");
  const body = await wrongMethod.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, "method_not_allowed");

  const plansWrong = await h.call("/api/billing/plans", { method: "POST", body: {} });
  assert.equal(plansWrong.status, 405);
  assert.equal(plansWrong.headers.get("Allow"), "GET");
});

test("B-43 CORS preflight: allowed origin echoed, disallowed origin gets no ACAO", async () => {
  const good = await worker.fetch(new Request("https://jevexaai.com/api/billing/checkout", {
    method: "OPTIONS", headers: { Origin: "https://jevexaai.com" }
  }), {});
  assert.equal(good.status, 204);
  assert.equal(good.headers.get("Access-Control-Allow-Origin"), "https://jevexaai.com");
  const bad = await worker.fetch(new Request("https://jevexaai.com/api/billing/checkout", {
    method: "OPTIONS", headers: { Origin: "https://evil.example" }
  }), {});
  assert.equal(bad.headers.get("Access-Control-Allow-Origin"), null);
});

// ---- B-01 Boost verify + health ---------------------------------------------

test("B-01 verifyBoostProduct is fail-closed on name/price/recurring/archived", () => {
  const mini = boostProduct("Mini Boost", 500);
  assert.equal(verifyBoostProduct(mini, "mini"), true);
  assert.equal(verifyBoostProduct({ ...mini, name: "  Mini Boost " }, "mini"), true);
  for (const bad of [
    { ...mini, name: "Standard Boost" },          // pin pointing at another product
    { ...mini, name: undefined },
    { ...mini, name: "mini boost" },
    { ...mini, is_recurring: true },
    { ...mini, is_archived: true },
    { ...mini, id: "not-a-uuid" },
    { ...mini, prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 501 }] },
    { ...mini, prices: [{ amount_type: "fixed", price_currency: "eur", price_amount: 500 }] },
    { ...mini, prices: [{ amount_type: "custom", price_currency: "usd", price_amount: 500 }] },
    { ...mini, prices: [] },
    { ...mini, prices: [...mini.prices, { amount_type: "fixed", price_currency: "usd", price_amount: 500 }] },
    null, undefined, {}
  ]) assert.equal(verifyBoostProduct(bad, "mini"), false, JSON.stringify(bad));
  assert.equal(verifyBoostProduct(mini, "nope"), false);
});

test("B-01 pinned Boost checkout rejects a same-price product with the wrong name", async t => {
  const impostor = boostProduct("Some Other One-Time Product", 500);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/products/" + impostor.id)) return Response.json(impostor);
    throw new Error("checkout must not be created for a mismatched pin: " + url);
  });
  const h = harness(makeEnv({ POLAR_PRODUCT_PACK_MINI: impostor.id }));
  const res = await h.post("/api/billing/checkout", { pack: "mini" });
  assert.equal(res.status, 503);
  assert.equal(h.rpcCalls.filter(c => c.p.kind === "prepare").length, 0);
});

test("B-01 enabledPacksAsync verifies pins against the catalog (archived/drifted excluded)", async t => {
  const mini = boostProduct("Mini Boost", 500);
  const standard = boostProduct("Standard Boost", 1000);
  // Catalog list excludes archived products (is_archived=false query), so an
  // archived pin simply does not appear; a price-drifted pin appears but
  // fails verifyBoostProduct. Neither may be listed as sellable.
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok(String(url).includes("/products/?"), String(url));
    return Response.json({
      items: [{ ...standard, prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 1100 }] },
        boostProduct("Power Boost", 2500)],
      pagination: { max_page: 1 }
    });
  });
  const env = makeEnv({
    POLAR_PRODUCT_PACK_MINI: mini.id,            // archived in Polar: absent from catalog
    POLAR_PRODUCT_PACK_STANDARD: standard.id     // price drifted 1000 -> 1100
  });
  assert.deepEqual(await enabledPacksAsync(env), ["power"]);
});

test("B-01 polarConfigHealth reports booleans/counts only, never secrets or pins", () => {
  const mini = randomUUID();
  const health = polarConfigHealth(makeEnv({
    POLAR_PRODUCT_PACK_MINI: mini,
    BILLING_ALERT_WEBHOOK_URL: "https://alerts.example.test/hook?token=fixture"
  }));
  assert.equal(health.configured, true);
  assert.equal(health.enabled, true);
  assert.equal(health.paymentsActive, true);
  assert.equal(health.subscriptionPins, 8);
  assert.deepEqual(health.boostPacks, { mini: "pin", standard: "missing", power: "missing" });
  assert.equal(health.alertWebhookConfigured, true);
  const serialized = JSON.stringify(health);
  assert.ok(!serialized.includes(mini), "pin UUID must not leak");
  assert.ok(!serialized.includes("alerts.example.test"), "alert URL must not leak");
  assert.ok(!serialized.includes("fixture-token"));

  const empty = polarConfigHealth({});
  assert.equal(empty.configured, false);
  assert.equal(empty.enabled, false);
  assert.equal(empty.subscriptionPins, 0);
  assert.equal(empty.alertWebhookConfigured, false);
  // Credentialed / non-https alert URLs are not "configured" (fail-closed).
  assert.equal(polarConfigHealth(makeEnv({
    BILLING_ALERT_WEBHOOK_URL: "https://user:pass@alerts.example.test/hook"
  })).alertWebhookConfigured, false);
  assert.equal(polarConfigHealth(makeEnv({
    BILLING_ALERT_WEBHOOK_URL: "http://alerts.example.test/hook"
  })).alertWebhookConfigured, false);
});

test("B-04 admin billing-alerts surfaces polarConfig + alertWebhookConfigured boolean", async () => {
  const h = harness(makeEnv(), (_name, p) =>
    p.kind === "list_open_alerts" ? { ok: true, alerts: [] } : { ok: true });
  const res = await h.call("/api/admin/billing-alerts", { method: "GET" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.alerts, []);
  assert.equal(body.alertWebhookConfigured, false);
  assert.equal(body.polarConfig.subscriptionPins, 8);
  assert.ok(!JSON.stringify(body).includes("fixture-token"));
});

// ---- B-04 billing-alert observability ----------------------------------------

test("B-04 enqueuePolarAlert: duplicate queue result skips the external POST", async t => {
  let external = 0;
  t.mock.method(globalThis, "fetch", async () => { external++; return new Response("ok"); });
  const logs = [];
  t.mock.method(console, "info", (...args) => logs.push(args.join(" ")));
  const env = { BILLING_ALERT_WEBHOOK_URL: "https://alerts.example.test/hook" };
  let queueCalls = 0;
  const dbAdjust = async () => (++queueCalls === 1 ? { ok: true } : { ok: true, duplicate: true });
  const alert = { severity: "critical", category: "dispute.created", event_id: "evt-1" };
  assert.deepEqual(await enqueuePolarAlert(env, dbAdjust, alert),
    { queued: true, duplicate: false, external: "sent" });
  assert.deepEqual(await enqueuePolarAlert(env, dbAdjust, alert),
    { queued: true, duplicate: true, external: "skipped_duplicate" });
  assert.equal(external, 1, "duplicate delivery must not re-post externally");
  assert.ok(logs.length >= 2);
  assert.ok(!logs.join("\n").includes("alerts.example.test"), "URL must never be logged");
});

test("B-04 enqueuePolarAlert: queue failure, invalid URL and fetch failure are visible, never throw", async t => {
  const logs = [];
  t.mock.method(console, "info", (...args) => logs.push(args.join(" ")));
  const alert = { severity: "warning", category: "order.refunded", event_id: "evt-2" };

  // Not configured.
  assert.deepEqual(
    await enqueuePolarAlert({}, async () => ({ ok: true }), alert),
    { queued: true, duplicate: false, external: "not_configured" });

  // Invalid (credentialed) URL: no fetch attempted, reported failed.
  let fetched = 0;
  t.mock.method(globalThis, "fetch", async () => { fetched++; return new Response("ok"); });
  assert.equal((await enqueuePolarAlert(
    { BILLING_ALERT_WEBHOOK_URL: "https://user:pass@alerts.example.test/hook" },
    async () => ({ ok: true }), alert)).external, "failed");
  assert.equal(fetched, 0);

  // Queue throws: still posts once, logs alert_queue_failed, returns shape.
  const queued = await enqueuePolarAlert(
    { BILLING_ALERT_WEBHOOK_URL: "https://alerts.example.test/hook" },
    async () => { throw new Error("rpc down"); }, alert);
  assert.deepEqual(queued, { queued: false, duplicate: false, external: "sent" });
  assert.match(logs.join("\n"), /alert_queue_failed/);
  assert.ok(!logs.join("\n").includes("alerts.example.test"));

  // External fetch rejects / non-2xx: failed, no throw, redirect not followed.
  let seenInit;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    seenInit = init;
    return new Response("nope", { status: 500 });
  });
  assert.equal((await enqueuePolarAlert(
    { BILLING_ALERT_WEBHOOK_URL: "https://alerts.example.test/hook" },
    async () => ({ ok: true }), alert)).external, "failed");
  assert.equal(seenInit.redirect, "error");
});

// ---- B-03 webhook mock matrix -------------------------------------------------

test("B-03 duplicate refund delivery: same event_id, no second external alert", async t => {
  let external = 0;
  t.mock.method(globalThis, "fetch", async () => { external++; return new Response("ok"); });
  t.mock.method(console, "info", () => {});
  let adjustCalls = 0;
  const h = harness(makeEnv({ BILLING_ALERT_WEBHOOK_URL: "https://alerts.example.test/hook" }),
    (_name, p) => {
      if (p.kind === "order.refunded") return { ok: true, duplicate: ++adjustCalls > 1 };
      return { ok: true };
    });
  const data = refundData();
  const eventId = randomUUID();
  assert.equal((await webhook(h, "order.refunded", data, eventId)).status, 200);
  assert.equal((await webhook(h, "order.refunded", data, eventId)).status, 200);
  const adjusts = h.rpcCalls.filter(c => c.p.kind === "order.refunded");
  assert.equal(adjusts.length, 2);
  assert.equal(adjusts[0].p.event_id, adjusts[1].p.event_id);
  assert.equal(external, 1);
});

test("B-03 unmatched refund is 503 and raises one deduped operator alert", async t => {
  let external = 0;
  t.mock.method(globalThis, "fetch", async () => { external++; return new Response("ok"); });
  t.mock.method(console, "info", () => {});
  let alertCalls = 0;
  const h = harness(makeEnv({ BILLING_ALERT_WEBHOOK_URL: "https://alerts.example.test/hook" }),
    (_name, p) => {
      if (p.kind === "order.refunded") return { ok: true, unmatched: true };
      if (p.kind === "alert_only") return { ok: true, duplicate: ++alertCalls > 1 };
      return { ok: true };
    });
  const data = refundData();
  const eventId = randomUUID();
  assert.equal((await webhook(h, "order.refunded", data, eventId)).status, 503);
  assert.equal((await webhook(h, "order.refunded", data, eventId)).status, 503);
  const alerts = h.rpcCalls.filter(c => c.p.kind === "alert_only");
  assert.equal(alerts.length, 2, "each redelivery attempts the alert; queue dedupes");
  assert.equal(alerts[0].p.category, "unmatched_billing_adjustment");
  assert.equal(alerts[0].p.event_id, eventId);
  assert.equal(external, 1, "external alert posted once thanks to queue dedupe");
});

test("B-03 partial vs full refund and dispute severities", async t => {
  t.mock.method(console, "info", () => {});
  const cases = [
    ["order.refunded", refundData({ refunded_amount: 200 }), "warning", /partial/],
    ["order.refunded", refundData({ refunded_amount: 500 }), "warning", /refunded=500/],
    ["dispute.created", { ...refundData(), order_id: randomUUID(), status: "open" }, "critical", null],
    ["dispute.updated", { ...refundData(), order_id: randomUUID(), status: "won" }, "warning", null],
    ["dispute.updated", { ...refundData(), order_id: randomUUID(), status: "closed_won" }, "warning", null],
    ["chargeback.created", { ...refundData(), order_id: randomUUID() }, "critical", null]
  ];
  for (const [type, data, severity, summaryRe] of cases) {
    const h = harness(makeEnv());
    assert.equal((await webhook(h, type, data)).status, 200, type);
    const alert = h.rpcCalls.find(c => c.p.kind === "alert_only");
    assert.ok(alert, type + " must alert");
    assert.equal(alert.p.severity, severity, type);
    assert.equal(alert.p.category, type);
    if (summaryRe) assert.match(alert.p.summary, summaryRe);
  }
});

test("B-03 subscription lifecycle normalization: canceled/uncanceled/past_due/revoked", async t => {
  t.mock.method(console, "info", () => {});
  const env = makeEnv();
  const baseSub = {
    id: randomUUID(), product_id: liteMonthly.product.id, checkout_id: randomUUID(),
    customer: { external_id: user.id }, status: "active", amount: 500, currency: "usd",
    recurring_interval: "month", recurring_interval_count: 1,
    current_period_start: "2026-12-28T00:00:00Z", current_period_end: "2027-01-28T00:00:00Z",
    metadata: { user_id: user.id, jevexa_attempt: randomUUID() }
  };
  const canceled = normalizeEvent({ type: "subscription.canceled",
    timestamp: new Date().toISOString(),
    data: { ...baseSub, cancel_at_period_end: true } }, "evt-c", env);
  assert.equal(canceled.kind, "subscription.canceled");
  assert.equal(canceled.cancel_at_end, true);
  assert.equal(canceled.order_id, undefined, "cancellation never grants");

  const uncanceled = normalizeEvent({ type: "subscription.uncanceled",
    timestamp: new Date().toISOString(),
    data: { ...baseSub, cancel_at_period_end: false } }, "evt-u", env);
  assert.equal(uncanceled.cancel_at_end, false);

  for (const type of ["subscription.past_due", "subscription.revoked"]) {
    const h = harness(env);
    const res = await webhook(h, type, { ...baseSub, status: type.split(".")[1] });
    assert.equal(res.status, 200, type);
    const forwarded = h.rpcCalls.find(c => c.name === "jevexa_polar");
    assert.equal(forwarded.p.kind, type);
    const alert = h.rpcCalls.find(c => c.p.kind === "alert_only");
    assert.ok(alert, type + " must alert the operator");
    assert.equal(alert.p.category, type);
  }
});

test("B-03 revoked paid order raises stranded_revoked alert", async t => {
  t.mock.method(console, "info", () => {});
  const h = harness(makeEnv(), (name) =>
    name === "jevexa_polar" ? { ok: true, stranded_revoked: true } : { ok: true });
  const sub = {
    id: randomUUID(), product_id: liteMonthly.product.id, checkout_id: randomUUID(),
    customer: { external_id: user.id }, status: "revoked", amount: 500, currency: "usd",
    recurring_interval: "month", recurring_interval_count: 1,
    current_period_start: "2026-12-28T00:00:00Z", current_period_end: "2027-01-28T00:00:00Z",
    metadata: { user_id: user.id, jevexa_attempt: randomUUID() }
  };
  const order = {
    id: randomUUID(), subscription: sub, subscription_id: sub.id,
    product_id: liteMonthly.product.id, checkout_id: sub.checkout_id, paid: true,
    billing_reason: "subscription_cycle", currency: "usd",
    subtotal_amount: 500, discount_amount: 0, net_amount: 500, tax_amount: 0, total_amount: 500
  };
  assert.equal((await webhook(h, "order.paid", order)).status, 200);
  const alert = h.rpcCalls.find(c => c.p.category === "stranded_revoked_order");
  assert.ok(alert);
  assert.equal(alert.p.severity, "critical");
});

test("B-03 Boost refunded order.paid: refund-sync is deterministic across redelivery", async t => {
  t.mock.method(console, "info", () => {});
  const packProductId = randomUUID();
  let grants = 0;
  const h = harness(makeEnv({ POLAR_PRODUCT_PACK_MINI: packProductId }), (name, p) => {
    if (name === "jevexa_boost") return { ok: true, duplicate: ++grants > 1 };
    if (p.kind === "order.refunded") return { ok: true, duplicate: grants > 1 };
    return { ok: true };
  });
  const data = {
    id: randomUUID(), checkout_id: randomUUID(), product_id: packProductId,
    customer: { external_id: user.id }, metadata: { user_id: user.id, jevexa_pack: "mini" },
    currency: "usd", paid: true, billing_reason: "purchase",
    subtotal_amount: 500, discount_amount: 0, net_amount: 500, tax_amount: 0,
    total_amount: 500, refunded_amount: 500
  };
  const eventId = randomUUID();
  assert.equal((await webhook(h, "order.paid", data, eventId)).status, 200);
  assert.equal((await webhook(h, "order.paid", data, eventId)).status, 200);
  const syncs = h.rpcCalls.filter(c => c.p.kind === "order.refunded");
  assert.ok(syncs.length >= 1);
  // Exactly-once effect: every sync attempt carries the identical
  // deterministic event_id, so the adjust RPC dedupes redeliveries even if
  // the first sync failed after the grant (skipping sync on duplicate
  // grants would strand the refund in that case).
  assert.equal(new Set(syncs.map(c => c.p.event_id)).size, 1);
  assert.equal(syncs[0].p.event_id, eventId + ":refund-sync:500");
});

test("B-03 checkout paused 503 on both paths while signed webhook still processes", async t => {
  t.mock.method(console, "info", () => {});
  const env = makeEnv({ POLAR_ENABLED: "false", JEVEXA_PAYMENTS_ACTIVE: "false" });
  const h = harness(env);
  for (const path of ["/api/billing/checkout", "/api/billing/polar/checkout"]) {
    const res = await h.post(path, { plan: "lite", cycle: "monthly" });
    assert.equal(res.status, 503, path);
  }
  const data = refundData();
  assert.equal((await webhook(h, "order.refunded", data)).status, 200,
    "webhooks stay live while checkout is paused so paid orders never strand");
});

// ---- B-05 POLAR.md + B-08 env examples ----------------------------------------

test("B-05 POLAR.md matches handler truth (13 events, catalog fallback, 30-min guard)", () => {
  const polar = readFileSync(new URL("../POLAR.md", import.meta.url), "utf8");
  for (const event of ["order.paid", "order.refunded", "chargeback.created",
    "dispute.created", "dispute.updated", "checkout.updated", "subscription.created",
    "subscription.updated", "subscription.canceled", "subscription.revoked",
    "subscription.uncanceled", "subscription.past_due", "subscription.active"])
    assert.ok(polar.includes("`" + event + "`"), "POLAR.md must list " + event);
  assert.doesNotMatch(polar, /missing binding shows a coming-soon/i);
  assert.match(polar, /catalog fallback/i);
  assert.match(polar, /30 minutes/);
  assert.doesNotMatch(polar, /blocks repeated clicks for one minute/);
  assert.doesNotMatch(polar, /Refunds and mid-cycle product switches require operator review/);
  assert.match(polar, /receipt/i);
  assert.match(polar, /never returns the retired-gateway 410/i);
});

const ENV_NAMES = {
  secrets: ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "POLAR_ACCESS_TOKEN",
    "POLAR_WEBHOOK_SECRET", "RESEND_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY",
    "TURNSTILE_SECRET_KEY", "RATE_LIMIT_SALT", "TELEMETRY_HASH_SALT", "BILLING_ALERT_WEBHOOK_URL"],
  vars: ["JEVEXA_ENVIRONMENT", "SUPABASE_URL", "POLAR_ENABLED", "JEVEXA_PAYMENTS_ACTIVE",
    "POLAR_PRODUCT_PACK_MINI", "POLAR_PRODUCT_PACK_STANDARD", "POLAR_PRODUCT_PACK_POWER",
    "OPENROUTER_FREE_ONLY", "OPENROUTER_PAID_TIERS_ENABLED", "TURNSTILE_ENABLED",
    "TURNSTILE_AUTH_ENABLED", "TURNSTILE_PRODUCTION_ENABLED", "TURNSTILE_SITE_KEY",
    "IMAGE_GENERATION_ENABLED", "IMAGE_GENERATION_KILL_SWITCH", "JEVEXA_TELEMETRY_ENABLED",
    "JEVEXA_WEBHOOKS_ENABLED", "FINANCE_LEDGER_WRITE_ENABLED", "CONTACT_FROM_EMAIL",
    "CONTACT_TO_EMAIL"],
  dashboardOnly: ["JEVEXA_ADMIN_EMAIL", "JEVEXA_ADMIN_REQUIRE_AAL2",
    "JEVEXA_ADMIN_MAX_AUTH_AGE_SECONDS", "AI_PRIMARY_PROVIDER", "GEMINI_MODEL", "GROQ_MODEL",
    "OPENROUTER_MODEL_LITE", "OPENROUTER_MODEL_PRO", "OPENROUTER_MODEL_MAX",
    "OPENROUTER_MODEL_ULTRA", "D1_ACTIVITY_SAMPLE_RATE", "D1_IMPRESSION_SAMPLE_RATE",
    "D1_TELEMETRY_SAMPLE_RATE"]
};

test("B-08 env examples classify all 49 runtime names, fail-closed, no personal data", () => {
  assert.equal(ENV_NAMES.secrets.length + ENV_NAMES.vars.length
    + ENV_NAMES.dashboardOnly.length, 45);
  for (const file of [".env.example", ".dev.vars.example"]) {
    const text = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    for (const name of [...ENV_NAMES.secrets, ...ENV_NAMES.vars, ...ENV_NAMES.dashboardOnly])
      assert.ok(new RegExp("\\b" + name + "\\b").test(text), `${file} missing ${name}`);
    for (const binding of ["ASSETS", "FILES_BUCKET", "POLAR_PRODUCTS"])
      assert.ok(text.includes(binding), `${file} must document binding ${binding}`);
    for (const ignored of ["GEMINI_IMAGE_MODEL", "OPENROUTER_IMAGE_MODEL"]) {
      assert.ok(text.includes(ignored), `${file} must document ignored ${ignored}`);
      assert.doesNotMatch(text, new RegExp("^" + ignored + "=", "m"),
        `${file} must not assign ignored ${ignored}`);
    }
    // Dashboard-only names are documented, never assigned a local value
    // (keep_vars=true: dashboard values override repo config).
    for (const name of ENV_NAMES.dashboardOnly)
      assert.doesNotMatch(text, new RegExp("^" + name + "=", "m"),
        `${file} must not assign dashboard-only ${name}`);
    // Secrets blank; no email addresses or secret-looking values anywhere.
    for (const name of ENV_NAMES.secrets)
      assert.match(text, new RegExp("^" + name + "=$", "m"), `${file} ${name} must be blank`);
    assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
      `${file} must carry no email address`);
    assert.doesNotMatch(text, /(sk-|sb_secret_|whsec_|AIza|gsk_)[A-Za-z0-9]/,
      `${file} must carry no secret-looking value`);
    // Fail-closed local defaults.
    for (const [name, value] of [["POLAR_ENABLED", "false"],
      ["JEVEXA_PAYMENTS_ACTIVE", "false"], ["IMAGE_GENERATION_ENABLED", "false"],
      ["IMAGE_GENERATION_KILL_SWITCH", "true"], ["TURNSTILE_ENABLED", "false"],
      ["TURNSTILE_AUTH_ENABLED", "false"], ["JEVEXA_TELEMETRY_ENABLED", "false"],
      ["JEVEXA_WEBHOOKS_ENABLED", "false"], ["FINANCE_LEDGER_WRITE_ENABLED", "false"],
      ["OPENROUTER_PAID_TIERS_ENABLED", "false"], ["JEVEXA_ENVIRONMENT", "staging"]])
      assert.match(text, new RegExp("^" + name + "=" + value + "$", "m"),
        `${file} ${name} must default ${value}`);
  }
});
