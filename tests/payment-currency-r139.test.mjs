// r139 display=charge: homepage/pricing plan cards, CTAs, notes and
// renewal wording show the EXACT Polar catalog charge for catalog
// currencies (PKR Lite monthly 1,430 — not the ~1,382 FX estimate);
// estimate wording only for KWD / Boost / non-catalog. Backend
// declaration covers all 48 payment currencies; checkout session
// currency matching + webhook non-USD validation stay fail-closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import { PLANS_TRUTH, BOOST_PACKS } from "../studio-truth.mjs";
import { buildChargeQuotes, matchProducts, handlePolar } from "../polar.mjs";
import { PAYMENT_SUPPORTED_CURRENCIES } from "../currency.mjs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");

// Live catalog truth (2026-12-30, report table) for spot currencies.
const CATALOG_MINOR = {
  PKR: { lite_monthly: 143000, lite_annual: 1370000, pro_monthly: 428000,
    max_monthly: 826000, ultra_monthly: 1400000 },
  EUR: { lite_monthly: 484 }, GBP: { lite_monthly: 404 },
  INR: { lite_monthly: 48300 }, JPY: { lite_monthly: 838 },
  AED: { lite_monthly: 1892 }
};

function mockCatalogAllCurrencies() {
  const pins = {}, products = [];
  for (const plan of ["lite", "pro", "max", "ultra"])
    for (const cycle of ["monthly", "annual"]) {
      const key = plan + "_" + cycle;
      const cents = Math.round(PLANS_TRUTH[plan][cycle + "Price"] * 100);
      const id = randomUUID();
      pins[key] = id;
      const prices = PAYMENT_SUPPORTED_CURRENCIES.map((code, i) => ({
        amount_type: "fixed",
        price_currency: code.toLowerCase(),
        price_amount: code === "USD" ? cents
          : (CATALOG_MINOR[code]?.[key] ?? cents * (i + 2) + 7)
      }));
      products.push({ id, is_archived: false, is_recurring: true,
        recurring_interval: cycle === "annual" ? "year" : "month",
        recurring_interval_count: 1, prices });
    }
  return { pins, products };
}

test("r139 declaration: all 48 payment currencies exact, KWD estimate, Boost USD", () => {
  assert.equal(PAYMENT_SUPPORTED_CURRENCIES.length, 48);
  const { pins, products } = mockCatalogAllCurrencies();
  const offers = matchProducts(products, pins);
  assert.equal(Object.keys(offers).length, 8);
  for (const code of PAYMENT_SUPPORTED_CURRENCIES) {
    const charges = buildChargeQuotes(offers, code);
    for (const plan of ["lite", "pro", "max", "ultra"])
      for (const cycle of ["monthly", "annual"]) {
        const c = charges[plan + "_" + cycle];
        assert.equal(c.chargeCurrency, code, code + " " + plan + cycle);
        assert.equal(c.estimateOnly, false, code + " " + plan + cycle);
        assert.ok(Number.isInteger(c.chargeAmountMinor) && c.chargeAmountMinor > 0);
      }
    for (const pack of ["mini", "standard", "power"]) {
      assert.equal(charges["boost_" + pack].chargeCurrency, "USD");
      assert.equal(charges["boost_" + pack].estimateOnly, code !== "USD");
    }
    assert.ok(!JSON.stringify(charges).includes(pins.lite_monthly), "no product IDs");
  }
  // Live catalog spot values, exact minor units.
  for (const [code, table] of Object.entries(CATALOG_MINOR)) {
    const charges = buildChargeQuotes(offers, code);
    for (const [key, minor] of Object.entries(table))
      assert.equal(charges[key].chargeAmountMinor, minor, code + " " + key);
  }
  const kwd = buildChargeQuotes(offers, "KWD");
  assert.equal(kwd.lite_monthly.chargeCurrency, "USD");
  assert.equal(kwd.lite_monthly.chargeAmountMinor, 500);
  assert.equal(kwd.lite_monthly.estimateOnly, true);
});

test("r139 markup: every plan card/CTA/note tagged for exact charge", () => {
  for (const file of ["index.html", "pricing.html"]) {
    const html = read(file);
    for (const plan of ["lite", "pro", "max", "ultra"])
      assert.ok((html.match(new RegExp('data-charge-plan="' + plan + '"', "g")) || []).length >= 3,
        file + " " + plan);
    assert.match(html, /r145-20261231/);
    assert.match(html, /Yazman, Punjab, Pakistan/);
  }
  assert.ok((read("pricing.html").match(/data-renew-note data-charge-plan=/g) || []).length === 4);
  const js = read("currency.js");
  assert.match(js, /\/api\/billing\/charge-quote\?currency=/);
  assert.match(js, /Exact charge · renews at/);
  assert.match(js, /exact fixed charges/);
  // Checkout plan labels never flash an estimate while loading.
  assert.match(read("checkout.js"), /r139\/r142 display=charge/);
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r145-20261231"/);
});

// --- Frontend harness: real currency.js in a vm, mocked rates +
// charge-quote fetch, minimal fake DOM. ---
function currencyHarness({ selected = "PKR", quoteCharges }) {
  const elements = [];
  const makeEl = (attrs = {}) => {
    const el = {
      attrs: { ...attrs }, dataset: {}, textContent: "", hidden: false,
      value: "", options: [], style: {},
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      hasAttribute(k) { return k in this.attrs; },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener() {}, querySelector() { return null; },
      closest() { return null; },
      classList: { toggle() {}, add() {}, remove() {} }
    };
    elements.push(el);
    return el;
  };
  const amount = makeEl({ "data-charge-plan": "lite",
    "data-price-usd-monthly": "5", "data-price-usd-annual": "48" });
  const cta = makeEl({ "data-charge-plan": "lite", "data-checkout-plan-link": "lite",
    "data-price-usd-monthly": "5", "data-price-usd-annual": "48",
    "data-price-template-monthly": "Choose Lite — {price}/mo",
    "data-price-template-annual": "Choose Lite — {price}/yr billed yearly" });
  const note = makeEl({ "data-charge-plan": "lite", "data-price-usd-base": "",
    "data-price-usd-monthly": "5", "data-price-usd-annual": "48",
    "data-usd-base-suffix-monthly": "/mo", "data-usd-base-suffix-annual": "/yr" });
  const renew = makeEl({ "data-charge-plan": "lite", "data-renew-note": "",
    "data-usd-monthly": "5", "data-usd-annual": "48", "data-credits-monthly": "1000",
    "data-monthly": "Renews monthly", "data-annual": "Renews annually ($48/yr)" });
  const boost = makeEl({ "data-boost": "mini", "data-price-usd": "5",
    "data-price-template": "{price} · Buy once" });
  const honesty = makeEl({ "data-currency-honesty": "" });

  const matches = (el, sel) => sel.split(",").some(part => {
    part = part.trim();
    const attrs = [...part.matchAll(/\[([a-z-]+)\]/g)].map(m => m[1]);
    if (!attrs.length) return false;
    return attrs.every(a => el.hasAttribute(a));
  });
  const store = { jevexaCurrency: selected, jevexaCurrencyManual: "1" };
  const sandbox = {
    console, setTimeout, clearTimeout, Intl, Date, Promise, CustomEvent: class {},
    AbortController, AbortSignal,
    fetch: async url => {
      const u = String(url);
      if (u.includes("/api/currency/rates"))
        return { ok: true, json: async () => ({ ok: true, source: "ExchangeRate-API",
          updatedAt: "2026-12-30", stale: false, detectedCurrency: "PKR",
          rates: { USD: 1, PKR: 276.48071, EUR: 0.938888, KWD: 0.312332 } }) };
      if (u.includes("/api/billing/charge-quote")) {
        const code = new URLSearchParams(u.split("?")[1]).get("currency");
        return { ok: true, json: async () => ({ ok: true, selectedCurrency: code,
          paymentSupported: code !== "KWD", charges: quoteCharges(code), charge: null }) };
      }
      throw new Error("unexpected fetch " + u);
    }
  };
  sandbox.window = sandbox;
  sandbox.document = {
    readyState: "complete",
    documentElement: { classList: { add() {}, remove() {} } },
    querySelectorAll: sel => elements.filter(el => matches(el, sel)),
    querySelector: sel => elements.find(el => matches(el, sel)) || null,
    getElementById: () => null,
    addEventListener() {}, dispatchEvent() { return true; },
    createElement: () => makeEl()
  };
  sandbox.localStorage = {
    getItem: k => store[k] ?? null,
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  sandbox.addEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(read("currency.js"), sandbox);
  return { api: sandbox.window.JEVEXA_CURRENCY, amount, cta, note, renew, boost, honesty };
}
const flush = () => new Promise(r => setTimeout(r, 30));
const exactCharges = code => Object.fromEntries([
  ...["lite", "pro", "max", "ultra"].flatMap(plan => ["monthly", "annual"].map(cycle =>
    [plan + "_" + cycle, { chargeCurrency: code,
      chargeAmountMinor: CATALOG_MINOR[code]?.[plan + "_" + cycle] ?? 143000,
      selectedCurrency: code, estimateOnly: false }])),
  // r142: Boost declares exact catalog charges like plans.
  ["boost_mini", { chargeCurrency: code, chargeAmountMinor: 143000,
    selectedCurrency: code, estimateOnly: false }],
  ["boost_standard", { chargeCurrency: code, chargeAmountMinor: 285000,
    selectedCurrency: code, estimateOnly: false }],
  ["boost_power", { chargeCurrency: code, chargeAmountMinor: 712000,
    selectedCurrency: code, estimateOnly: false }]
]);
const usdCharges = code => Object.fromEntries(
  ["lite", "pro", "max", "ultra"].flatMap(plan => ["monthly", "annual"].map(cycle =>
    [plan + "_" + cycle, { chargeCurrency: "USD", chargeAmountMinor: 500,
      selectedCurrency: code, estimateOnly: true }])));

test("r139 frontend PKR: card/CTA/note/renew show exact 1,430, Boost exact (r142)", async () => {
  const h = currencyHarness({ selected: "PKR", quoteCharges: exactCharges });
  await flush();
  assert.equal(h.amount.textContent, "PKR 1,430");
  assert.equal(h.cta.textContent, "Choose Lite — PKR 1,430/mo");
  assert.match(h.note.textContent, /^Exact charge · renews at PKR 1,430\/mo/);
  assert.equal(h.renew.textContent, "Renews monthly at PKR 1,430");
  assert.equal(h.boost.textContent, "PKR 1,430 · Buy once");
  assert.match(h.honesty.textContent, /exact fixed charges/);
  assert.doesNotMatch(h.honesty.textContent, /estimate/); // r142 selector line
});

test("r139 frontend EUR: exact €4.84 headline", async () => {
  const h = currencyHarness({ selected: "EUR", quoteCharges: exactCharges });
  await flush();
  assert.equal(h.amount.textContent, "€4.84");
  assert.match(h.note.textContent, /^Exact charge · renews at €4\.84\/mo/);
});

test("r139 frontend KWD: estimate display, charged USD wording", async () => {
  const h = currencyHarness({ selected: "KWD", quoteCharges: usdCharges });
  await flush();
  assert.match(h.amount.textContent, /KWD|د\.ك/);
  assert.match(h.note.textContent, /^Daily-rate estimate/);
  assert.match(h.note.textContent, /charged in USD/);
  assert.match(h.honesty.textContent, /KWD is display-only — you are charged in USD/);
  assert.match(h.renew.textContent, /Renews monthly at ≈ KWD\s.* est\. \(charged in USD\)/); // r141
});

test("r139 webhook: PKR order validates exact catalog minor; KWD/mismatch rejected; dedupe stable", async () => {
  const { normalizeEvent } = await import("../polar.mjs");
  const { pins } = mockCatalogAllCurrencies();
  const env = { POLAR_PRODUCTS: pins };
  const user = randomUUID(), subId = randomUUID();
  const sub = { id: subId, product_id: pins.lite_monthly, checkout_id: randomUUID(),
    status: "active", amount: 143000, currency: "pkr",
    recurring_interval: "month", recurring_interval_count: 1,
    cancel_at_period_end: false,
    current_period_start: "2026-12-30T00:00:00Z",
    current_period_end: "2027-01-30T00:00:00Z",
    metadata: { user_id: user, jevexa_attempt: randomUUID() } };
  const order = { id: randomUUID(), paid: true, product_id: pins.lite_monthly,
    subscription_id: subId, subscription: sub, checkout_id: sub.checkout_id,
    customer: { external_id: user }, currency: "pkr",
    subtotal_amount: 143000, net_amount: 143000, discount_amount: 0,
    tax_amount: 0, total_amount: 143000, refunded_amount: 0,
    metadata: { user_id: user } };
  const evt = { type: "order.paid", timestamp: "2026-12-30T00:00:00Z", data: order };
  const p1 = normalizeEvent(evt, "evt-pkr-1", env);
  assert.equal(p1.currency, "pkr");
  assert.equal(p1.cents, 143000);
  assert.equal(p1.plan_id, "lite");
  assert.equal(p1.monthly_credits, 1000);
  // Duplicate delivery: identical event identity -> RPC no-op.
  const p2 = normalizeEvent(evt, "evt-pkr-1", env);
  assert.equal(p2.event_id, p1.event_id);
  assert.equal(p2.order_id, p1.order_id);
  // Currency mismatch order vs subscription, and KWD, never grant.
  assert.equal(normalizeEvent({ ...evt, data: { ...order, currency: "eur" } }, "e2", env), null);
  assert.equal(normalizeEvent({ ...evt, data: { ...order, currency: "kwd",
    subscription: { ...sub, currency: "kwd" } } }, "e3", env), null);
  // Amount inconsistency rejected.
  assert.equal(normalizeEvent({ ...evt, data: { ...order, total_amount: 1 } }, "e4", env), null);
});

test("r139 no-flash: neutral skeleton until declaration, cached declaration persisted", async () => {
  const h = currencyHarness({ selected: "PKR", quoteCharges: exactCharges });
  // Before the declaration resolves the headline is neutral — never a
  // USD/estimate figure differing from the fixed catalog charge.
  assert.equal(h.amount.textContent, "…");
  await flush();
  assert.equal(h.amount.textContent, "PKR 1,430");
  assert.match(read("currency.js"), /jevexaChargeQuote_/);
  assert.match(read("checkout.js"), /Neutral skeleton only while declaring/);
});
