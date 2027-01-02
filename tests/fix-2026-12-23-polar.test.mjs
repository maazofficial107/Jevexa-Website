import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  handlePolar, matchBoostPacks, normalizeEvent, validatePaidOrderAmounts
} from "../polar.mjs";

// Fixtures only: no real Polar account, payment or card is involved. Prices
// and credits mirror the live truth (Lite 1,000/$5 ... Ultra 15,000/$49,
// annual $48/$144/$278/$470, Boost 750/$5, 2,000/$10, 5,500/$25).
const user = { id: randomUUID(), email: "buyer@example.test" };
const secret = randomBytes(32);
const OFFERS = [
  ["lite", 500, 4800], ["pro", 1500, 14400], ["max", 2900, 27800], ["ultra", 4900, 47000]
].flatMap(([plan, monthly, annual]) => ["monthly", "annual"].map((cycle, i) => ({
  plan, cycle, cents: i ? annual : monthly,
  product: {
    id: randomUUID(), name: "Jevexa " + plan + " " + cycle, is_archived: false, is_recurring: true,
    recurring_interval: i ? "year" : "month", recurring_interval_count: 1,
    prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: i ? annual : monthly }]
  }
})));
const offerOf = (plan, cycle) => OFFERS.find(o => o.plan === plan && o.cycle === cycle);

function makeEnv(extra = {}) {
  return {
    JEVEXA_ENVIRONMENT: "production", POLAR_ENABLED: "true",
    POLAR_ACCESS_TOKEN: "fixture-token", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    POLAR_WEBHOOK_SECRET: "whsec_" + secret.toString("base64"),
    POLAR_PRODUCTS: Object.fromEntries(OFFERS.map(o => [o.plan + "_" + o.cycle, o.product.id])),
    ...extra
  };
}

// handlePolar with injected deps; rpcCalls records every billing RPC payload.
function harness(env, rpcResult = () => ({ ok: true })) {
  const rpcCalls = [];
  const deps = {
    config: () => ({}),
    auth: async () => user,
    authorizeAdmin: async () => ({ ok: false, status: 403 }),
    rpc: async (_cfg, name, { p }) => {
      rpcCalls.push({ name, p });
      return Response.json(rpcResult(name, p));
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
  const lite = offerOf("lite", "monthly");
  const sub = {
    id: randomUUID(), product_id: lite.product.id, checkout_id: randomUUID(),
    customer: { external_id: user.id }, status: "active", amount: 500, currency: "usd",
    recurring_interval: "month", recurring_interval_count: 1,
    current_period_start: "2026-12-23T00:00:00Z", current_period_end: "2027-01-23T00:00:00Z",
    metadata: { user_id: user.id, jevexa_attempt: randomUUID() }
  };
  return {
    id: randomUUID(), subscription: sub, subscription_id: sub.id, product_id: lite.product.id,
    paid: true, billing_reason: "subscription_create", currency: "usd",
    subtotal_amount: 500, discount_amount: 0, net_amount: 500, tax_amount: 0, total_amount: 500,
    ...overrides
  };
}

test("validatePaidOrderAmounts accepts consistent discounts and rejects invalid amounts", () => {
  assert.deepEqual(
    validatePaidOrderAmounts({ subtotal_amount: 500, discount_amount: 100, net_amount: 400, tax_amount: 20, total_amount: 420 }, 500),
    { listCents: 500, discountCents: 100, paidCents: 400, taxCents: 20, totalCents: 420, zeroNet: false });
  // Legacy payloads without net/total fields still validate.
  assert.equal(validatePaidOrderAmounts({ subtotal_amount: 500 }, 500).paidCents, 500);
  for (const bad of [
    { subtotal_amount: 600, discount_amount: 0, net_amount: 600 },          // above list
    { subtotal_amount: 500, discount_amount: 500, net_amount: 0 },          // paid nothing
    { subtotal_amount: 500, discount_amount: 100, net_amount: 300 },        // inconsistent net
    { subtotal_amount: 500, discount_amount: 100, net_amount: 400, tax_amount: 10, total_amount: 999 },
    { subtotal_amount: 500, discount_amount: -50, net_amount: 550 },        // negative discount
    { subtotal_amount: 500.5, discount_amount: 0, net_amount: 500 }         // non-integer cents
  ]) assert.equal(validatePaidOrderAmounts(bad, 500), null, JSON.stringify(bad));
});

test("discounted subscription order.paid grants with list cents and paid/discount fields", async () => {
  const h = harness(makeEnv());
  const order = subscriptionOrder({ discount_amount: 100, net_amount: 400, total_amount: 400 });
  const res = await webhook(h, "order.paid", order);
  assert.equal(res.status, 200);
  const grant = h.rpcCalls.find(c => c.name === "jevexa_polar");
  assert.equal(grant.p.kind, "order.paid");
  assert.equal(grant.p.cents, 500);          // list price: existing RPC snapshot check
  assert.equal(grant.p.paid_cents, 400);
  assert.equal(grant.p.discount_cents, 100);
  assert.equal(grant.p.plan_id, "lite");
  assert.equal(grant.p.monthly_credits, 1000);
  const alert = h.rpcCalls.find(c => c.name === "jevexa_polar_adjust");
  assert.equal(alert.p.category, "discounted_order_granted");

  // Same when Polar reports the subscription amount as the discounted amount.
  const discountedSub = subscriptionOrder({ discount_amount: 100, net_amount: 400, total_amount: 400 });
  discountedSub.subscription.amount = 400;
  assert.equal((await webhook(h, "order.paid", discountedSub)).status, 200);
});

test("invalid subscription orders are rejected without a grant", async () => {
  const h = harness(makeEnv());
  const annual = offerOf("lite", "annual");
  const cases = [
    subscriptionOrder({ discount_amount: 100, net_amount: 300, total_amount: 300 }), // inconsistent
    subscriptionOrder({ discount_amount: 500, net_amount: 0, total_amount: 0 }),     // paid <= 0
    subscriptionOrder({ subtotal_amount: 600, net_amount: 600, total_amount: 600 }), // above list
    subscriptionOrder({ currency: "eur" }),
    subscriptionOrder({ product_id: randomUUID() }),                                 // unpinned product
    // Pinned annual product but monthly interval/amounts.
    subscriptionOrder({ product_id: annual.product.id,
      subscription: { ...subscriptionOrder().subscription, product_id: annual.product.id } })
  ];
  for (const data of cases) {
    const before = h.rpcCalls.filter(c => c.name === "jevexa_polar").length;
    assert.equal((await webhook(h, "order.paid", data)).status, 422);
    assert.equal(h.rpcCalls.filter(c => c.name === "jevexa_polar").length, before);
  }
});

test("discounted Boost order grants; invalid Boost amounts reject", async () => {
  const packProductId = randomUUID();
  const h = harness(makeEnv({ POLAR_PRODUCT_PACK_MINI: packProductId }));
  const data = {
    id: randomUUID(), checkout_id: randomUUID(), product_id: packProductId,
    customer: { external_id: user.id }, metadata: { user_id: user.id, jevexa_pack: "mini" },
    currency: "usd", paid: true, billing_reason: "purchase",
    subtotal_amount: 500, discount_amount: 50, net_amount: 450, tax_amount: 0, total_amount: 450
  };
  assert.equal((await webhook(h, "order.paid", data)).status, 200);
  const grant = h.rpcCalls.find(c => c.name === "jevexa_boost");
  assert.equal(grant.p.pack, "mini");
  assert.equal(grant.p.cents, 500);
  assert.equal(grant.p.paid_cents, 450);
  assert.equal(grant.p.discount_cents, 50);
  assert.equal(h.rpcCalls.find(c => c.name === "jevexa_polar_adjust").p.category,
    "discounted_pack_granted");

  for (const bad of [
    { ...data, id: randomUUID(), net_amount: 400, total_amount: 400 },  // inconsistent
    { ...data, id: randomUUID(), discount_amount: 500, net_amount: 0, total_amount: 0 },
    { ...data, id: randomUUID(), currency: "kwd" } // KWD display-only, never a charge currency (r142)
  ]) assert.equal((await webhook(h, "order.paid", bad)).status, 422);
});

test("checkout with an existing subscription returns structured plan-change / already-active codes", async t => {
  const lite = offerOf("lite", "monthly");
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("/products/?")) return Response.json({ items: OFFERS.map(o => o.product) });
    if (url.includes("/subscriptions/?")) return Response.json({ items: [{
      id: randomUUID(), product_id: lite.product.id, status: "active",
      recurring_interval: "month", cancel_at_period_end: false }] });
    throw new Error("unexpected fetch " + url);
  });
  // prepare claim fails: an active subscription already exists in the ledger.
  const h = harness(makeEnv(), (name, p) =>
    p.kind === "prepare" ? { ok: false } : { ok: true });

  const change = await h.post("/api/billing/polar/checkout", { plan: "pro", cycle: "monthly" });
  assert.equal(change.status, 409);
  const changeBody = await change.json();
  assert.equal(changeBody.code, "plan_change_via_portal");
  assert.equal(changeBody.currentPlan, "lite");
  assert.equal(changeBody.currentCycle, "monthly");
  assert.equal(changeBody.requestedPlan, "pro");
  assert.equal(changeBody.requestedCycle, "monthly");
  assert.equal(changeBody.portalEndpoint, "/api/billing/polar/portal");
  assert.match(changeBody.message, /customer portal/);

  // Same plan, different cycle is still a (portal) plan change.
  const cycleChange = await (await h.post("/api/billing/polar/checkout",
    { plan: "lite", cycle: "annual" })).json();
  assert.equal(cycleChange.code, "plan_change_via_portal");

  const same = await h.post("/api/billing/polar/checkout", { plan: "lite", cycle: "monthly" });
  assert.equal(same.status, 409);
  assert.equal((await same.json()).code, "subscription_already_active");
});

test("checkout conflict falls back to a generic code when the subscription lookup is unavailable", async t => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("/products/?")) return Response.json({ items: OFFERS.map(o => o.product) });
    return new Response("forbidden", { status: 403 }); // token without subscriptions:read
  });
  const h = harness(makeEnv(), (_name, p) => p.kind === "prepare" ? { ok: false } : { ok: true });
  const res = await h.post("/api/billing/polar/checkout", { plan: "pro", cycle: "monthly" });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "subscription_or_checkout_exists");
});

test("subscription.updated carries the NEW plan credits and a stable dedupe identity", async () => {
  const env = makeEnv();
  const pro = offerOf("pro", "monthly");
  const sub = {
    id: randomUUID(), product_id: pro.product.id, checkout_id: randomUUID(),
    customer: { external_id: user.id }, status: "active", amount: 1500, currency: "usd",
    recurring_interval: "month", recurring_interval_count: 1, cancel_at_period_end: false,
    current_period_start: "2026-12-23T00:00:00Z", current_period_end: "2027-01-23T00:00:00Z",
    // Metadata still describes the original Lite checkout attempt.
    metadata: { user_id: user.id, jevexa_attempt: randomUUID(), plan_id: "lite" }
  };
  const payload = normalizeEvent(
    { type: "subscription.updated", timestamp: new Date().toISOString(), data: sub }, "evt-1", env);
  assert.equal(payload.plan_id, "pro");
  assert.equal(payload.billing_interval, "monthly");
  assert.equal(payload.monthly_credits, 3500);
  assert.equal(payload.list_cents, 1500);
  assert.match(payload.dedupe_key, /subscription\.updated/);

  // Duplicate delivery (same webhook-id) forwards the identical event/dedupe
  // identity, so the RPC can no-op it instead of granting twice.
  const h = harness(env);
  const eventId = randomUUID();
  assert.equal((await webhook(h, "subscription.updated", sub, eventId)).status, 200);
  assert.equal((await webhook(h, "subscription.updated", sub, eventId)).status, 200);
  const forwarded = h.rpcCalls.filter(c => c.name === "jevexa_polar").map(c => c.p);
  assert.equal(forwarded.length, 2);
  assert.equal(forwarded[0].event_id, forwarded[1].event_id);
  assert.equal(forwarded[0].dedupe_key, forwarded[1].dedupe_key);
  assert.equal(forwarded[0].monthly_credits, 3500);
});

const boostProduct = (name, cents, extra = {}) => ({
  id: randomUUID(), name, is_archived: false, is_recurring: false,
  prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: cents }], ...extra
});

test("matchBoostPacks requires exact name, exact price and one-time product, uniquely", () => {
  const mini = boostProduct("Mini Boost", 500);
  const decoys = [
    boostProduct("Mini Boost", 500, { is_recurring: true }),
    boostProduct("Mini Boost", 600),
    boostProduct("mini boost", 500),
    boostProduct("Mini Boost", 500, { is_archived: true }),
    boostProduct("Standard Boost", 1000),
    boostProduct("Power Boost", 2500)
  ];
  const matched = matchBoostPacks([mini, ...decoys], makeEnv());
  assert.equal(matched.mini, mini.id);
  assert.equal(matched.standard, decoys[4].id);
  assert.equal(matched.power, decoys[5].id);
  // Ambiguous exact matches resolve to nothing.
  assert.equal(matchBoostPacks([mini, boostProduct("Mini Boost", 500)], makeEnv()).mini, undefined);
});

test("Boost checkout falls back to the catalog (paginated) when the env pin is missing", async t => {
  const mini = boostProduct("Mini Boost", 500);
  let claim;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.includes("/products/?")) {
      const page = new URL(url).searchParams.get("page");
      return Response.json(page === "1"
        ? { items: [boostProduct("Mini Boost", 500, { is_recurring: true })],
            pagination: { max_page: 2 } }
        : { items: [mini], pagination: { max_page: 2 } });
    }
    assert.equal(url, "https://api.polar.sh/v1/checkouts/");
    const order = JSON.parse(init.body);
    assert.deepEqual(order.products, [mini.id]);
    return Response.json({ id: randomUUID(), url: "https://polar.sh/checkout/fixture",
      currency: "usd", amount: 500, product_id: mini.id });
  });
  const h = harness(makeEnv(), (_name, p) => {
    if (p.kind === "prepare") claim = p;
    return { ok: true };
  });
  const res = await h.post("/api/billing/polar/checkout", { pack: "mini" });
  assert.equal(res.status, 200);
  assert.equal(claim.product_id, mini.id);
  assert.equal(claim.cents, 500);
  assert.equal(claim.credits, 750);
});

test("Boost checkout returns a clear pack_unavailable error when missing or ambiguous", async t => {
  let items = [];
  t.mock.method(globalThis, "fetch", async () => Response.json({ items }));
  const h = harness(makeEnv());
  const missing = await h.post("/api/billing/polar/checkout", { pack: "mini" });
  assert.equal(missing.status, 409);
  const missingBody = await missing.json();
  assert.equal(missingBody.code, "pack_unavailable");
  assert.match(missingBody.error, /unavailable/i);

  items = [boostProduct("Mini Boost", 500), boostProduct("Mini Boost", 500)];
  // Fresh env so the 60s catalog cache from the missing case cannot leak in.
  const h2 = harness(makeEnv());
  const ambiguous = await h2.post("/api/billing/polar/checkout", { pack: "mini" });
  assert.equal(ambiguous.status, 409);
  assert.equal((await ambiguous.json()).code, "pack_unavailable");
});

test("env pin wins over catalog fallback for Boost checkout", async t => {
  const pinned = boostProduct("Mini Boost", 500);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/products/" + pinned.id)) return Response.json(pinned);
    if (url.includes("/products/?")) throw new Error("catalog must not be read when pinned");
    const order = JSON.parse(init.body);
    return Response.json({ id: randomUUID(), url: "https://polar.sh/checkout/fixture",
      currency: "usd", amount: 500, product_id: order.products[0] });
  });
  const h = harness(makeEnv({ POLAR_PRODUCT_PACK_MINI: pinned.id }));
  assert.equal((await h.post("/api/billing/polar/checkout", { pack: "mini" })).status, 200);
});

test("Boost webhook resolves a catalog-fallback pack order without an env pin", async t => {
  const mini = boostProduct("Mini Boost", 500);
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok(url.includes("/products/?"), url);
    return Response.json({ items: [mini] });
  });
  const h = harness(makeEnv());
  const data = {
    id: randomUUID(), checkout_id: randomUUID(), product_id: mini.id,
    customer: { external_id: user.id }, metadata: { user_id: user.id, jevexa_pack: "mini" },
    currency: "usd", paid: true, billing_reason: "purchase",
    subtotal_amount: 500, discount_amount: 100, net_amount: 400, tax_amount: 0, total_amount: 400
  };
  assert.equal((await webhook(h, "order.paid", data)).status, 200);
  const grant = h.rpcCalls.find(c => c.name === "jevexa_boost");
  assert.equal(grant.p.pack, "mini");
  assert.equal(grant.p.paid_cents, 400);
});
