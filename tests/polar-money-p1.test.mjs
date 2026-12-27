import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { handlePolar } from "../polar.mjs";

// P1 money-edge regression tests (2026-12-28). Fixtures only, no real
// Polar account or payment. Prices: Lite 1000/$5, Boost mini 750/$5.
const user = { id: randomUUID(), email: "buyer@example.test" };
const secret = randomBytes(32).toString("hex");
const liteProduct = {
  id: randomUUID(), name: "Jevexa lite monthly", is_archived: false, is_recurring: true,
  recurring_interval: "month", recurring_interval_count: 1,
  prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 500 }]
};
const otherProducts = [["pro", 1500, 14400], ["max", 2900, 27800], ["ultra", 4900, 47000]]
  .flatMap(([plan, monthly, annual]) =>
  ["monthly", "annual"].map(cycle => ({
    id: randomUUID(), name: `Jevexa ${plan} ${cycle}`, is_archived: false, is_recurring: true,
    recurring_interval: cycle === "annual" ? "year" : "month", recurring_interval_count: 1,
    prices: [{ amount_type: "fixed", price_currency: "usd",
      price_amount: cycle === "annual" ? annual : monthly }]
  })));
const liteAnnual = {
  id: randomUUID(), name: "Jevexa lite annual", is_archived: false, is_recurring: true,
  recurring_interval: "year", recurring_interval_count: 1,
  prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 4800 }]
};
const ALL_PRODUCTS = [liteProduct, liteAnnual, ...otherProducts];
const PINS = {
  lite_monthly: liteProduct.id, lite_annual: liteAnnual.id,
  pro_monthly: otherProducts[0].id, pro_annual: otherProducts[1].id,
  max_monthly: otherProducts[2].id, max_annual: otherProducts[3].id,
  ultra_monthly: otherProducts[4].id, ultra_annual: otherProducts[5].id
};

function makeEnv(extra = {}) {
  return {
    JEVEXA_ENVIRONMENT: "production", POLAR_ENABLED: "true",
    POLAR_ACCESS_TOKEN: "fixture-token",
    POLAR_WEBHOOK_SECRET: secret,
    POLAR_PRODUCTS: PINS, SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key", ...extra
  };
}

function harness(env, rpcResult = () => ({ ok: true })) {
  const rpcCalls = [];
  const deps = {
    config: () => ({}),
    auth: async () => user,
    authorizeAdmin: async () => ({ ok: false, status: 403 }),
    rpc: async (_cfg, name, { p }) => {
      rpcCalls.push({ name, p });
      const out = rpcResult(name, p);
      if (out && typeof out === "object" && "__status" in out)
        return Response.json(out.body ?? {}, { status: out.__status });
      return Response.json(out);
    },
    read: async (request, _limit, raw) => raw
      ? { raw: new Uint8Array(await request.arrayBuffer()) }
      : { body: await request.json() },
    json: (body, status = 200) => Response.json(body, { status })
  };
  const post = (path, body, headers = {}) => handlePolar(new Request(
    "https://jevexaai.com" + path,
    { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...headers } }), env, deps);
  return { rpcCalls, post };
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

function subscriptionOrder(overrides = {}) {
  const sub = {
    id: randomUUID(), product_id: liteProduct.id, checkout_id: randomUUID(),
    customer: { external_id: user.id }, status: "active", amount: 500, currency: "usd",
    recurring_interval: "month", recurring_interval_count: 1,
    current_period_start: "2026-12-28T00:00:00Z", current_period_end: "2027-01-28T00:00:00Z",
    metadata: { user_id: user.id, jevexa_attempt: randomUUID() }
  };
  return {
    id: randomUUID(), subscription: sub, subscription_id: sub.id, product_id: liteProduct.id,
    checkout_id: sub.checkout_id,
    paid: true, billing_reason: "subscription_create", currency: "usd",
    subtotal_amount: 500, discount_amount: 0, net_amount: 500, tax_amount: 0,
    total_amount: 500, refunded_amount: 0, ...overrides
  };
}

test("P1-1 unmatched refund is retryable 503, never a silent 200", async () => {
  const h = harness(makeEnv(), (name, p) =>
    name === "jevexa_polar_adjust" && p.kind === "order.refunded"
      ? { ok: true, unmatched: true } : { ok: true });
  const res = await webhook(h, "order.refunded", {
    id: randomUUID(), subscription_id: randomUUID(), checkout_id: randomUUID(),
    customer: { external_id: user.id }, refunded_amount: 500,
    subtotal_amount: 500, net_amount: 500, discount_amount: 0, total_amount: 500
  });
  assert.equal(res.status, 503);
  const adjust = h.rpcCalls.find(c => c.p.kind === "order.refunded");
  assert.ok(adjust.p.checkout_id, "adjust payload must carry checkout_id for matching");
  assert.equal(adjust.p.net_amount, 500);
});

test("P1-1 subscription order.paid already refunded syncs the reversal", async () => {
  const h = harness(makeEnv());
  const order = subscriptionOrder({ refunded_amount: 500 });
  const res = await webhook(h, "order.paid", order);
  assert.equal(res.status, 200);
  const grant = h.rpcCalls.find(c => c.name === "jevexa_polar");
  assert.equal(grant.p.refunded_cents, 500);
  const sync = h.rpcCalls.find(c =>
    c.name === "jevexa_polar_adjust" && c.p.kind === "order.refunded");
  assert.ok(sync, "refund-sync adjust call must follow the grant");
  assert.equal(sync.p.order_id, order.id);
  assert.equal(sync.p.refunded_amount, 500);
});

test("P1-1 Boost order.paid already refunded grants then syncs, not 422", async () => {
  const packProductId = randomUUID();
  const h = harness(makeEnv({ POLAR_PRODUCT_PACK_MINI: packProductId }));
  const data = {
    id: randomUUID(), checkout_id: randomUUID(), product_id: packProductId,
    customer: { external_id: user.id }, metadata: { user_id: user.id, jevexa_pack: "mini" },
    currency: "usd", paid: true, billing_reason: "purchase",
    subtotal_amount: 500, discount_amount: 50, net_amount: 450, tax_amount: 0,
    total_amount: 450, refunded_amount: 450
  };
  const res = await webhook(h, "order.paid", data);
  assert.equal(res.status, 200);
  assert.ok(h.rpcCalls.find(c => c.name === "jevexa_boost"));
  const sync = h.rpcCalls.find(c =>
    c.name === "jevexa_polar_adjust" && c.p.kind === "order.refunded");
  assert.ok(sync);
  assert.equal(sync.p.refunded_amount, 450);
});

test("P1-5 stranded paid order RPC exception raises a critical operator alert", async () => {
  const h = harness(makeEnv(), (name, p) => {
    if (name === "jevexa_polar") return { __status: 500, body: { message: "boom" } };
    return { ok: true };
  });
  const order = subscriptionOrder();
  const res = await webhook(h, "order.paid", order);
  assert.equal(res.status, 503);
  const alert = h.rpcCalls.find(c =>
    c.name === "jevexa_polar_adjust" && c.p.kind === "alert_only");
  assert.ok(alert, "operator alert must be enqueued");
  assert.equal(alert.p.severity, "critical");
  assert.equal(alert.p.category, "stranded_paid_order");
  assert.equal(alert.p.order_id, order.id);
});

test("P1-5 invalid full-price paid order alerts the operator", async () => {
  const h = harness(makeEnv());
  const order = subscriptionOrder({ net_amount: 300, total_amount: 300 });
  const res = await webhook(h, "order.paid", order);
  assert.equal(res.status, 422);
  const alert = h.rpcCalls.find(c =>
    c.name === "jevexa_polar_adjust" && c.p.kind === "alert_only");
  assert.ok(alert);
  assert.equal(alert.p.order_id, order.id);
});

test("P1-5 recent open checkout blocks with honest copy and no portal lookup", async t => {
  let subscriptionLookups = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).includes("/products/?"))
      return Response.json({ items: ALL_PRODUCTS, pagination: { max_page: 1 } });
    if (String(url).includes("/subscriptions/?")) {
      subscriptionLookups++;
      return Response.json({ items: [] });
    }
    throw new Error("unexpected fetch " + url);
  });
  const h = harness(makeEnv(), (_name, p) =>
    p.kind === "prepare" ? { ok: false, reason: "recent_checkout" } : { ok: true });
  const res = await h.post("/api/billing/polar/checkout", { plan: "lite", cycle: "monthly" });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, "subscription_or_checkout_exists");
  assert.doesNotMatch(body.error, /retry in a minute/);
  assert.match(body.error, /30 minutes/);
  assert.equal(subscriptionLookups, 0);
});

test("P1-5 checkout link failure alerts with the checkout id", async t => {
  const checkoutId = randomUUID();
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u.includes("/products/?"))
      return Response.json({ items: ALL_PRODUCTS, pagination: { max_page: 1 } });
    if (u.includes("/checkouts/") && options.method === "POST")
      return Response.json({
        id: checkoutId, product_id: liteProduct.id, amount: 500, currency: "usd",
        url: "https://checkout.polar.sh/checkout/" + checkoutId
      });
    throw new Error("unexpected fetch " + u);
  });
  const h = harness(makeEnv(), (_name, p) =>
    p.kind === "link" ? { ok: false } : { ok: true });
  const res = await h.post("/api/billing/polar/checkout", { plan: "lite", cycle: "monthly" });
  assert.equal(res.status, 503);
  const alert = h.rpcCalls.find(c =>
    c.name === "jevexa_polar_adjust" && c.p.kind === "alert_only");
  assert.ok(alert, "link failure must alert the operator");
  assert.equal(alert.p.category, "checkout_link_failed");
  assert.match(JSON.stringify(alert.p), new RegExp(checkoutId));
});

test("P1 migration #31 carries the money-edge SQL fixes", () => {
  const path = new URL(
    "../supabase/migrations/20261228000100_polar_money_edges.sql", import.meta.url);
  const sql = fs.readFileSync(path, "utf8");
  assert.match(sql, /create table if not exists public\.polar_orders/);
  assert.match(sql, /create table if not exists public\.polar_pending_adjustments/);
  assert.match(sql, /paid_cents/);
  assert.match(sql, /dispute_restored_credits/);
  assert.match(sql, /interval '30 minutes'/);
  // Sweeper respects expires_at only; the 5-minute created_at override is gone.
  assert.match(sql, /jevexa_credit_sweep_expired/);
  assert.doesNotMatch(sql, /created_at <= pg_catalog\.now\(\) - interval '5 minutes'/);
  assert.match(sql, /expired_timeout/);
  assert.match(sql, /20261228000100/);
});
