import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { handlePolar } from "../polar.mjs";

// r117: a paid-plan user with NO Polar customer/subscription behind the
// account (manual/test plan, orders still 0) clicked "Switch to Pro in
// billing portal" and got "Checkout unavailable" — checkout was never
// attempted and the upgrade path was stranded. Fixtures only: no real
// Polar account, checkout session, payment or card is involved.
const user = { id: randomUUID(), email: "buyer@example.test" };
const PRICES = { lite: [500, 4800], pro: [1500, 14400], max: [2900, 27800], ultra: [4900, 47000] };
const OFFERS = ["lite", "pro", "max", "ultra"].flatMap((plan) =>
  ["monthly", "annual"].map((cycle, i) => {
    const productId = randomUUID();
    return { plan, cycle, productId, product: {
      id: productId, name: "Jevexa " + plan + " " + cycle, is_archived: false, is_recurring: true,
      recurring_interval: i ? "year" : "month", recurring_interval_count: 1,
      prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: PRICES[plan][i] }]
    } };
  }));

function makeEnv(extra = {}) {
  return {
    JEVEXA_ENVIRONMENT: "production", POLAR_ENABLED: "true",
    POLAR_ACCESS_TOKEN: "test-token", POLAR_WEBHOOK_SECRET: "test-secret",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
    POLAR_PRODUCTS: Object.fromEntries(OFFERS.map(o => [o.plan + "_" + o.cycle, o.productId])),
    ...extra
  };
}

function harness(env, rpcResult = () => ({ ok: true })) {
  const deps = {
    config: () => ({}),
    auth: async () => user,
    authorizeAdmin: async () => ({ ok: false, status: 403 }),
    rpc: async (_cfg, name, { p }) => Response.json(rpcResult(name, p)),
    read: async (request) => ({ body: await request.json() }),
    json: (body, status = 200) => Response.json(body, { status })
  };
  const post = (path, body = {}) => handlePolar(new Request(
    "https://jevexaai.com" + path,
    { method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" } }), env, deps);
  return { post };
}

// Mock Polar API by path fragment; records calls. Restores fetch after.
async function withPolarApi(routes, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    calls.push({ path, method: init.method || "GET" });
    for (const [fragment, reply] of routes) {
      if (path.includes(fragment)) {
        const { status = 200, body = {} } = typeof reply === "function" ? reply() : reply;
        return Response.json(body, { status });
      }
    }
    return Response.json({ error: "unmocked" }, { status: 500 });
  };
  try { return await run(calls); } finally { globalThis.fetch = original; }
}

test("r117 portal success: existing Polar customer gets portal URL", async () => {
  const h = harness(makeEnv());
  await withPolarApi([
    ["customer-sessions", { body: { customer_portal_url: "https://polar.sh/portal/session-1" } }]
  ], async () => {
    const res = await h.post("/api/billing/polar/portal");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.match(body.portalUrl, /^https:\/\/polar\.sh\//);
  });
});

test("r117 portal no Polar customer: specific code, never 'Checkout unavailable'", async () => {
  const h = harness(makeEnv());
  await withPolarApi([
    ["customer-sessions", { status: 404, body: { error: "Customer not found" } }],
    ["subscriptions/", { body: { items: [] } }]
  ], async () => {
    const res = await h.post("/api/billing/polar/portal");
    const body = await res.json();
    assert.equal(body.code, "no_polar_subscription");
    assert.doesNotMatch(body.error, /Checkout unavailable/);
    assert.equal(body.error, "You don't have an active paid subscription yet.");
    assert.doesNotMatch(body.error, /Polar/);
  });
});

test("r117 portal session fails but live subscription exists: honest portal error, no checkout offer code", async () => {
  const pro = OFFERS.find(o => o.plan === "pro" && o.cycle === "monthly");
  const h = harness(makeEnv());
  await withPolarApi([
    ["customer-sessions", { status: 404, body: { error: "Customer not found" } }],
    ["subscriptions/", { body: { items: [{ id: randomUUID(), product_id: pro.productId, status: "active" }] } }]
  ], async () => {
    const res = await h.post("/api/billing/polar/portal");
    const body = await res.json();
    assert.equal(body.code, "portal_unavailable");
    assert.doesNotMatch(body.error, /Checkout unavailable/);
  });
});

test("r117 portal token/env missing: honest portal_unavailable, not checkout", async () => {
  for (const env of [makeEnv({ POLAR_ACCESS_TOKEN: "" }), makeEnv({ JEVEXA_ENVIRONMENT: "staging" })]) {
    const h = harness(env);
    const res = await h.post("/api/billing/polar/portal");
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.code, "portal_unavailable");
    assert.doesNotMatch(body.error, /Checkout unavailable/);
    assert.match(body.error, /Billing portal is unavailable/);
  }
});

test("r117 portal Polar 5xx: honest portal_unavailable", async () => {
  const h = harness(makeEnv());
  await withPolarApi([
    ["customer-sessions", { status: 500, body: { error: "boom" } }]
  ], async () => {
    const res = await h.post("/api/billing/polar/portal");
    const body = await res.json();
    assert.equal(body.code, "portal_unavailable");
    assert.doesNotMatch(body.error, /Checkout unavailable/);
  });
});

test("r117 checkout guard: active Polar subscription still 409 plan_change_via_portal (no duplicate)", async () => {
  const lite = OFFERS.find(o => o.plan === "lite" && o.cycle === "monthly");
  const h = harness(makeEnv(), (name, p) =>
    p.kind === "prepare" ? { ok: false, reason: "active_subscription" } : { ok: true });
  await withPolarApi([
    ["subscriptions/", { body: { items: [{ id: randomUUID(), product_id: lite.productId, status: "active" }] } }],
    ["products", { body: { items: OFFERS.map(o => o.product) } }]
  ], async (calls) => {
    const res = await h.post("/api/billing/polar/checkout", { plan: "pro", cycle: "monthly" });
    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.code, "plan_change_via_portal");
    assert.ok(!calls.some(c => c.path.includes("checkouts/") && c.method === "POST"),
      "no Polar checkout may be created for an existing subscriber");
  });
});

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

test("r117 frontend: homepage + pricing fall back to checkout only on no_polar_subscription, direction-gated", async () => {
  const script = await read("script.js");
  assert.match(script, /async function openPolarBillingPortal\(options = \{\}\)/);
  assert.match(script, /no_polar_subscription/);
  assert.match(script, /openPolarBillingPortal\(\{ fallbackPlan: normalizedPlan, cycle, currentPlan: currentHomepagePlan \}\)/);
  // switch buttons must not hover-show a checkout href
  const applyStart = script.indexOf("function applyHomepagePlanCtas()");
  const applyBody = script.slice(applyStart, script.indexOf("window.JEVEXA_APPLY_HOMEPAGE_PLAN_CTAS", applyStart));
  assert.match(applyBody, /dataset\.currentPlanCta = 'switch'/);
  assert.match(applyBody, /button\.setAttribute\('href', '#'\)/);

  const nav = await read("nav-auth.js");
  assert.match(nav, /no_polar_subscription/);
  assert.match(nav, /code === 'no_polar_subscription'/);
});

test("r117 i18n: honest portal messages translated in every locale, parity kept", async () => {
  const files = {
    roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
    es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
  };
  const keys = [
    "Billing portal is unavailable right now. Please try again later or contact support@jevexaai.com.",
    "You don't have an active paid subscription yet.",
    "Your current plan is higher than the selected plan. To move to a lower plan, contact support@jevexaai.com so your credits are handled safely."
  ];
  const dicts = {};
  for (const [code, file] of Object.entries(files)) {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(await read(file), sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES?.[code];
  }
  const base = Object.keys(dicts.roman_urdu).sort();
  for (const [code, dict] of Object.entries(dicts)) {
    assert.deepEqual(Object.keys(dict).sort(), base, `${code} parity`);
    for (const key of keys) {
      assert.equal(typeof dict[key], "string", `${code} missing portal message`);
      assert.notEqual(dict[key], key, `${code} portal message untranslated`);
      if (key.includes('support@jevexaai.com')) assert.match(dict[key], /support@jevexaai\.com/);
    }
  }
});
