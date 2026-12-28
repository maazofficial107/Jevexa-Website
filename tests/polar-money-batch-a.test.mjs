import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { handlePolar, reconcilePolar } from "../polar.mjs";

// Batch A (2026-12-28): reconciliation + remaining money gaps on top of
// P1/#31. Fixtures only; no real Polar account, payment or token.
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
const makeEnv = (extra = {}) => ({
  JEVEXA_ENVIRONMENT: "production", POLAR_ENABLED: "true",
  POLAR_ACCESS_TOKEN: "fixture-token", POLAR_WEBHOOK_SECRET: secret,
  POLAR_PRODUCTS: PINS, SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key", ...extra
});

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
  return { rpcCalls, post, deps };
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
    checkout_id: sub.checkout_id, paid: true, billing_reason: "subscription_create",
    currency: "usd", subtotal_amount: 500, discount_amount: 0, net_amount: 500,
    tax_amount: 0, total_amount: 500, refunded_amount: 0, ...overrides
  };
}

test("A-8 reconciliation without Polar token dead-letters then skips, no fetch", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("must not fetch"); });
  const calls = [];
  const result = await reconcilePolar(makeEnv({ POLAR_ACCESS_TOKEN: "" }), {
    config: () => ({}),
    rpc: async (_cfg, name, { p }) => {
      calls.push({ name, p });
      return Response.json({ ok: true, dead_lettered: 2 });
    }
  });
  assert.equal(result.skipped, "polar_token_absent");
  assert.equal(result.deadLettered, 2);
  assert.deepEqual(calls.map(c => c.p.kind), ["dead_letter"]);
});

test("A-8 reconciliation alerts only on paid orders unknown to the ledger", async t => {
  const known = randomUUID(), unknown = randomUUID(), unpaid = randomUUID();
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(String(url), /orders\/\?limit=100&page=1/);
    return Response.json({ items: [
      { id: known, paid: true }, { id: unknown, paid: true }, { id: unpaid, paid: false }
    ], pagination: { max_page: 1 } });
  });
  const calls = [];
  const result = await reconcilePolar(makeEnv(), {
    config: () => ({}),
    rpc: async (_cfg, name, { p }) => {
      calls.push({ name, p });
      return Response.json(p.kind === "dead_letter"
        ? { ok: true, dead_lettered: 0 }
        : { ok: true, unknown_count: 1, unknown_order_ids: [unknown] });
    }
  });
  assert.equal(result.checkedOrders, 2);
  assert.equal(result.unknownOrders, 1);
  const seen = calls.find(c => c.p.kind === "seen_orders");
  assert.deepEqual(seen.p.order_ids, [known, unknown]);
});

test("A-8 reconciliation with unapplied migration is a guarded skip", async () => {
  const result = await reconcilePolar(makeEnv(), {
    config: () => ({}),
    rpc: async () => Response.json({ message: "function missing" }, { status: 404 })
  });
  assert.equal(result.skipped, "reconciliation_unavailable");
});

test("A-8 paid off-site order (ungrantable billing_reason) alerts, never silent", async () => {
  const h = harness(makeEnv());
  const order = subscriptionOrder({ billing_reason: "purchase" });
  const res = await webhook(h, "order.paid", order);
  assert.equal(res.status, 202);
  const alert = h.rpcCalls.find(c => c.p.kind === "alert_only");
  assert.ok(alert, "operator alert must be enqueued");
  assert.equal(alert.p.category, "stranded_paid_order");
  assert.equal(alert.p.order_id, order.id);
});

test("A-7 paid order for revoked subscription alerts via stranded flag", async () => {
  const h = harness(makeEnv(), (name) =>
    name === "jevexa_polar" ? { ok: true, stranded_revoked: true } : { ok: true });
  const order = subscriptionOrder();
  const res = await webhook(h, "order.paid", order);
  assert.equal(res.status, 200);
  const alert = h.rpcCalls.find(c =>
    c.p.kind === "alert_only" && c.p.category === "stranded_revoked_order");
  assert.ok(alert);
  assert.equal(alert.p.order_id, order.id);
});

test("A-5 checkout creation failure after prepare alerts the operator", async t => {
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u.includes("/products/?"))
      return Response.json({ items: ALL_PRODUCTS, pagination: { max_page: 1 } });
    if (u.includes("/checkouts/") && options.method === "POST")
      return Response.json({ detail: "boom" }, { status: 500 });
    throw new Error("unexpected fetch " + u);
  });
  const h = harness(makeEnv());
  const res = await h.post("/api/billing/polar/checkout", { plan: "lite", cycle: "monthly" });
  assert.equal(res.status, 503);
  const alert = h.rpcCalls.find(c =>
    c.p.kind === "alert_only" && c.p.category === "checkout_create_failed");
  assert.ok(alert, "prepared-but-failed checkout must alert");
  assert.equal(alert.p.user_id, user.id);
});

test("A-5 Boost recent checkout copy states the 30-minute guard", async t => {
  const packProductId = randomUUID();
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    if (u.includes("/products/" + packProductId))
      return Response.json({
        id: packProductId, name: "Mini Boost", is_archived: false, // exact BOOST_PACKS name (B-01 verify)
        is_recurring: false,
        prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 500 }]
      });
    throw new Error("unexpected fetch " + u);
  });
  const h = harness(makeEnv({ POLAR_PRODUCT_PACK_MINI: packProductId }),
    (_name, p) => p.kind === "prepare"
      ? { ok: false, reason: "recent_checkout" } : { ok: true });
  const res = await h.post("/api/billing/polar/checkout", { pack: "mini" });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.match(body.error, /30 minutes/);
  assert.doesNotMatch(body.error, /retry in a minute/);
});

test("A migration #32 carries the remaining money-gap SQL", () => {
  const sql = fs.readFileSync(new URL(
    "../supabase/migrations/20261228000200_polar_reconciliation.sql", import.meta.url), "utf8");
  // Unknown-order refund parks even when the subscription matches.
  assert.match(sql, /v_order_id is not null and v_o\.order_id is null/);
  // Pending replay by checkout_id, Boost 30-minute guard, stale revoked.
  assert.match(sql, /checkout_id=cid/);
  assert.match(sql, /polar_boost_checkouts[\s\S]*interval '30 minutes'/);
  assert.match(sql, /stranded_revoked_order/);
  assert.match(sql, /ended_at'\)::timestamptz>=s\.paid_end/);
  // Old-cycle dispute-won restore + order-level refunded basis.
  assert.match(sql, /Old-cycle dispute won credit restore/);
  assert.match(sql, /coalesce\(v_o\.refunded_cents, 0\) >= v_basis/);
  // Reconciliation dead-letter + unknown-order alert, service_role only.
  assert.match(sql, /jevexa_polar_reconcile/);
  assert.match(sql, /reconciliation_dead_letter/);
  assert.match(sql, /reconciliation_unknown_order/);
  assert.match(sql, /dead_letter_at/);
  assert.match(sql, /20261228000200/);
  // No price/credit changes smuggled in.
  assert.doesNotMatch(sql, /monthly_credits\s*=\s*\d|update public\.jevexa_service_pricing/);
});

test("A-6 settle withholding and sweeper TTL stay locked in worker/SQL", () => {
  const worker = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  assert.doesNotMatch(worker, /payload\.reply = reply|payload\.content = stripContentMarkdown/);
  assert.match(worker, /RESERVATION_TTL_SECONDS = 900/);
  assert.match(worker, /polar_reconciliation/);
  const sql31 = fs.readFileSync(new URL(
    "../supabase/migrations/20261228000100_polar_money_edges.sql", import.meta.url), "utf8");
  assert.match(sql31, /release_reason = 'expired_timeout'/);
  assert.doesNotMatch(sql31, /created_at <= pg_catalog\.now\(\) - interval '5 minutes'/);
});
