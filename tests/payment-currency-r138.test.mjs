// r138 charge-aware frontend (audit M2) + L2/L5/L6.
// Core proof: with a mocked non-USD (PKR) Polar catalog price, the
// server declaration and the checkout UI show the EXACT catalog amount
// (not an FX estimate), no USD acknowledgement is required, and a
// session whose charge differs from the declaration never redirects.
// USD path is unchanged. Prices/credits truth is untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import * as cur from "../currency.mjs";
import { PLANS_TRUTH, BOOST_PACKS, JEVEXA_TRUTH, BILLING_COPY } from "../studio-truth.mjs";
import { buildChargeQuotes, matchProducts, handlePolar } from "../polar.mjs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");

// Mock catalog: every plan/cycle carries USD (exact truth) + a PKR
// catalog price. PKR amounts are deliberately NOT the FX estimate
// (Lite monthly estimate would be ~PKR 1,382; catalog says 1,400).
const PKR_CATALOG = {
  lite_monthly: 140000, lite_annual: 1344000,
  pro_monthly: 420000, pro_annual: 4032000,
  max_monthly: 812000, max_annual: 7784000,
  ultra_monthly: 1372000, ultra_annual: 13160000
};
function mockCatalog({ withPkr = true } = {}) {
  const pins = {}, products = [];
  for (const plan of ["lite", "pro", "max", "ultra"]) for (const cycle of ["monthly", "annual"]) {
    const cents = Math.round(PLANS_TRUTH[plan][cycle + "Price"] * 100), id = randomUUID();
    pins[plan + "_" + cycle] = id;
    const prices = [{ amount_type: "fixed", price_currency: "usd", price_amount: cents }];
    if (withPkr) prices.push({ amount_type: "fixed", price_currency: "pkr",
      price_amount: PKR_CATALOG[plan + "_" + cycle] });
    products.push({ id, is_archived: false, is_recurring: true,
      recurring_interval: cycle === "annual" ? "year" : "month", recurring_interval_count: 1,
      prices });
  }
  return { pins, products };
}

test("M2 declaration: mocked PKR catalog declares exact catalog amount, not FX estimate", () => {
  const { pins, products } = mockCatalog();
  const offers = matchProducts(products, pins);
  assert.equal(Object.keys(offers).length, 8);
  const charges = buildChargeQuotes(offers, "PKR");
  for (const [key, minor] of Object.entries(PKR_CATALOG)) {
    assert.equal(charges[key].chargeCurrency, "PKR", key);
    assert.equal(charges[key].chargeAmountMinor, minor, key);
    assert.equal(charges[key].estimateOnly, false, key);
  }
  // Boost without a catalog offer falls back to USD truth + ack (r142).
  for (const pack of ["mini", "standard", "power"]) {
    assert.equal(charges["boost_" + pack].chargeCurrency, "USD", pack);
    assert.equal(charges["boost_" + pack].chargeAmountMinor, BOOST_PACKS[pack].cents, pack);
    assert.equal(charges["boost_" + pack].estimateOnly, true, pack);
  }
});

test("M2 declaration: USD-only catalog (live truth) declares USD + estimate; KWD display-only", () => {
  const { pins, products } = mockCatalog({ withPkr: false });
  const offers = matchProducts(products, pins);
  const pkr = buildChargeQuotes(offers, "PKR");
  assert.deepEqual(
    [pkr.lite_monthly.chargeCurrency, pkr.lite_monthly.chargeAmountMinor, pkr.lite_monthly.estimateOnly],
    ["USD", 500, true]);
  assert.deepEqual(
    [pkr.ultra_annual.chargeCurrency, pkr.ultra_annual.chargeAmountMinor],
    ["USD", 47000]);
  const kwd = buildChargeQuotes(offers, "KWD");
  assert.equal(kwd.lite_monthly.chargeCurrency, "USD");
  assert.equal(kwd.lite_monthly.estimateOnly, true);
  const usd = buildChargeQuotes(offers, "USD");
  assert.equal(usd.lite_monthly.estimateOnly, false);
  assert.equal(usd.boost_mini.estimateOnly, false);
  // Missing catalog offer declares nothing (UI falls back + ack).
  assert.equal(buildChargeQuotes({}, "PKR").lite_monthly, null);
});

function polarEnv(pins) {
  return {
    JEVEXA_ENVIRONMENT: "production", POLAR_ENABLED: "true",
    POLAR_PRODUCTS: pins, POLAR_ACCESS_TOKEN: "test-token",
    POLAR_WEBHOOK_SECRET: "test-secret", SUPABASE_SERVICE_ROLE_KEY: "test-service"
  };
}
const jsonStub = (body, status = 200) => ({ body, status,
  headers: new Headers(), ok: status < 300,
  clone() { return this; }, async json() { return body; } });

test("M2 endpoint: GET /api/billing/charge-quote declares from catalog; validation honest", async t => {
  const { pins, products } = mockCatalog();
  t.mock.method(globalThis, "fetch", async url => {
    assert.match(String(url), /api\.polar\.sh\/v1\/products/);
    return Response.json({ items: products, pagination: { max_page: 1 } });
  });
  const deps = { config: () => ({}), auth: async () => null,
    authorizeAdmin: async () => ({ ok: false }), rpc: async () => { throw new Error("no rpc"); },
    read: async () => ({ body: {} }), json: jsonStub, verifyGuest: async () => ({ ok: true }) };
  const env = polarEnv(pins);
  const quote = qs => handlePolar(
    new Request("https://jevexaai.com/api/billing/charge-quote?" + qs), env, deps);

  const lite = await quote("currency=PKR&plan=lite&cycle=monthly");
  assert.equal(lite.status, 200);
  assert.equal(lite.body.ok, true);
  assert.equal(lite.body.charge.chargeCurrency, "PKR");
  assert.equal(lite.body.charge.chargeAmountMinor, 140000);
  assert.equal(lite.body.charge.estimateOnly, false);
  assert.equal(lite.body.charges.ultra_annual.chargeAmountMinor, 13160000);
  assert.equal(lite.body.charges.boost_power.chargeCurrency, "USD");
  assert.ok(!JSON.stringify(lite.body).includes(pins.lite_monthly), "no product IDs leaked");

  const boost = await quote("currency=PKR&pack=mini");
  assert.equal(boost.body.charge.chargeCurrency, "USD");
  assert.equal(boost.body.charge.estimateOnly, true);

  const kwd = await quote("currency=KWD&plan=lite&cycle=monthly");
  assert.equal(kwd.body.paymentSupported, false);
  assert.equal(kwd.body.charge.chargeCurrency, "USD");

  assert.equal((await quote("currency=XXX&plan=lite&cycle=monthly")).status, 400);
  assert.equal((await quote("currency=PKR&plan=nope&cycle=monthly")).status, 400);
  assert.equal((await quote("currency=PKR&pack=nope")).status, 400);
  const post = await handlePolar(new Request(
    "https://jevexaai.com/api/billing/charge-quote?currency=PKR",
    { method: "POST" }), env, deps);
  assert.equal(post.status, 405);
});

// --- Frontend harness: real checkout.js in a vm, mocked currency API
// + mocked charge-quote/session fetch. ---
function checkoutHarness({ search = "?plan=lite&cycle=monthly", selected = "PKR",
  quoteCharge, sessionCharge, quotePending = false }) {
  const script = read("checkout.js");
  let url = new URL("https://jevexaai.com/checkout" + search);
  const nodes = {};
  const makeEl = id => {
    const listeners = {}, attrs = {}, classes = new Set();
    return {
      id, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "",
      style: {}, dataset: {}, focused: false, checked: false,
      options: id === "summaryPlanSelect"
        ? ["free", "lite", "pro", "max", "ultra"].map(v => ({ value: v, textContent: v }))
        : id === "summaryCycleSelect"
          ? ["monthly", "annual"].map(v => ({ value: v, textContent: v })) : [],
      classList: { toggle(n, f) { if (f === undefined) f = !classes.has(n);
          if (f) classes.add(n); else classes.delete(n); return f; },
        contains: n => classes.has(n) },
      setAttribute(n, v) { attrs[n] = String(v); },
      getAttribute(n) { return attrs[n] ?? null; },
      removeAttribute(n) { delete attrs[n]; },
      addEventListener(n, fn) { (listeners[n] ??= []).push(fn); },
      async dispatch(n, ev = {}) { for (const fn of listeners[n] || []) await fn(ev); },
      focus() { this.focused = true; },
      querySelector() { return this._span ??= { textContent: "" }; },
      closest(sel) { return sel === ".checkout-charge-ack" && id === "checkoutChargeAck"
        ? (nodes._ackRow ??= makeEl("_ackRow")) : null; }
    };
  };
  const byId = id => (nodes[id] ??= makeEl(id));
  const selectorMap = { ".page-title": makeEl("pageTitle"), ".page-subtitle": makeEl("pageSubtitle"),
    ".checkout-plan-tabs": makeEl("planTabs"), "aside.checkout-panel": byId("checkoutSummaryPanel") };
  const tabs = ["free", "lite", "pro", "max", "ultra"].map(plan => {
    const el = makeEl("tab-" + plan); el.dataset.checkoutPlan = plan; return el; });
  const cycles = ["monthly", "annual"].map(cycle => {
    const el = makeEl("cycle-" + cycle); el.dataset.checkoutCycle = cycle; return el; });
  const minorUnits = Object.fromEntries(cur.CURRENCY_CODES.map(c => [c, cur.MINOR_UNITS[c]]));
  const currencyApi = {
    getSelected: () => selected, hasRate: () => true, minorUnits,
    formatUSDPrice: usd => selected === "PKR" ? "PKR " + Math.round(usd * 276.48071).toLocaleString("en-US")
      : "$" + usd.toFixed(2),
    formatAmount: (v, code) => code + " " + Math.round(v).toLocaleString("en-US"),
    formatMinor: (minor, code) => code === "USD" ? "USD $" + (minor / 100).toFixed(2)
      : code + " " + (minor / 10 ** minorUnits[code]).toLocaleString("en-US",
          { minimumFractionDigits: minorUnits[code] === 0 ? 0 : 2,
            maximumFractionDigits: minorUnits[code] === 0 ? 0 : 2 }).replace(/\.00$/, ""),
    convertFromUSD: (usd, code) => ({ code, value: usd * 276.48071 }),
    refreshRates: async () => {}, setAmount: () => {}
  };
  const fetches = [];
  const context = {
    window: {
      JEVEXA_TRUTH: { ...JEVEXA_TRUTH, plans: PLANS_TRUTH, packs: BOOST_PACKS, billingCopy: BILLING_COPY },
      JEVEXA_SUPABASE_CONFIG: { url: "", anonKey: "", paymentsPaused: false,
        paymentProviders: { polar: true } },
      JEVEXA_CURRENCY: currencyApi, JEVEXA_CURRENCY_CONVERTER: currencyApi,
      addEventListener() {}
    },
    URL, URLSearchParams, AbortSignal, setTimeout, clearTimeout, console,
    document: {
      getElementById: byId,
      querySelector: sel => selectorMap[sel] || null,
      querySelectorAll: sel => sel.includes("data-checkout-plan") ? [...tabs, ...cycles] : [],
      addEventListener() {}
    },
    history: { replaceState: (_, __, next) => { url = new URL(next, url); } },
    location: { get search() { return url.search; }, origin: "https://jevexaai.com",
      assign(next) { url = new URL(next); } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: async (u, opts) => {
      fetches.push(String(u));
      if (String(u).includes("/api/billing/charge-quote")) {
        if (quotePending) return new Promise(() => {});
        return Response.json({ ok: true, selectedCurrency: selected,
          charges: { lite_monthly: quoteCharge, boost_mini: quoteCharge }, charge: quoteCharge });
      }
      if (String(u).includes("/api/billing/guest-checkout"))
        return Response.json({ provider: "polar", checkoutUrl: "https://polar.sh/checkout/test",
          ...sessionCharge });
      return Response.json({});
    }
  };
  vm.runInNewContext(script, context);
  return { nodes, byId, fetches, getUrl: () => url,
    settle: () => new Promise(r => setTimeout(r, 30)) };
}

test("M2 frontend: PKR catalog charge drives banner/button/summary, no USD ack, redirects on match", async () => {
  const charge = { chargeCurrency: "PKR", chargeAmountMinor: 140000,
    selectedCurrency: "PKR", estimateOnly: false };
  const h = checkoutHarness({ quoteCharge: charge, sessionCharge: charge });
  await h.settle();
  assert.match(h.nodes.checkoutChargeBannerText.textContent, /charged PKR 1,400 exactly \(catalog price\)/);
  assert.equal(h.nodes._ackRow.hidden, true, "no USD acknowledgement for exact PKR charge");
  assert.equal(h.nodes.checkoutProceedBtn.disabled, false);
  assert.match(h.nodes.checkoutProceedBtn.textContent, /PKR 1,400$/);
  assert.match(h.nodes.summaryTotalPrice.textContent, /^PKR 1,400\/mo$/);
  assert.match(h.nodes.summaryRenewalNote.textContent, /Due today: PKR 1,400/);
  h.byId("guestCheckoutEmail").value = "buyer@example.com";
  await h.nodes.checkoutProceedBtn.dispatch("click");
  await h.settle();
  assert.equal(h.getUrl().hostname, "polar.sh", "matching session redirects; status=" + h.nodes.checkoutActionStatus.textContent + " fetches=" + h.fetches.join(","));
});

test("M2 frontend: session charge mismatch vs declaration stops, never redirects", async () => {
  const declared = { chargeCurrency: "PKR", chargeAmountMinor: 140000,
    selectedCurrency: "PKR", estimateOnly: false };
  const h = checkoutHarness({ quoteCharge: declared,
    sessionCharge: { chargeCurrency: "USD", chargeAmountMinor: 500 } });
  await h.settle();
  h.byId("guestCheckoutEmail").value = "buyer@example.com";
  await h.nodes.checkoutProceedBtn.dispatch("click");
  await h.settle();
  assert.notEqual(h.getUrl().hostname, "polar.sh", "mismatch must not redirect");
  assert.match(h.nodes.checkoutActionStatus.textContent, /charge amount changed/i);
  assert.match(h.nodes.checkoutActionStatus.textContent, /Nothing was charged/);
});

test("M2 frontend: USD-only catalog keeps USD banner + ack gate (live truth unchanged)", async () => {
  const charge = { chargeCurrency: "USD", chargeAmountMinor: 500,
    selectedCurrency: "PKR", estimateOnly: true };
  const h = checkoutHarness({ quoteCharge: charge, sessionCharge: charge });
  await h.settle();
  assert.match(h.nodes.checkoutChargeBannerText.textContent, /charged USD \$5\.00/);
  assert.match(h.nodes.checkoutChargeBannerText.textContent, /estimate only/);
  assert.equal(h.nodes._ackRow.hidden, false, "ack required when charge != selected");
  assert.equal(h.nodes.checkoutProceedBtn.disabled, true, "ack gates Pay");
  assert.match(h.nodes.checkoutProceedBtn.textContent, /USD \$5\.00$/);
  h.nodes.checkoutChargeAck.checked = true;
  await h.nodes.checkoutChargeAck.dispatch("change");
  assert.equal(h.nodes.checkoutProceedBtn.disabled, false);
  h.byId("guestCheckoutEmail").value = "buyer@example.com";
  await h.nodes.checkoutProceedBtn.dispatch("click");
  await h.settle();
  assert.equal(h.getUrl().hostname, "polar.sh");
});

test("M2 frontend: USD selection unchanged (no wait, USD button, no banner)", async () => {
  const charge = { chargeCurrency: "USD", chargeAmountMinor: 500,
    selectedCurrency: "USD", estimateOnly: false };
  const h = checkoutHarness({ selected: "USD", quoteCharge: charge, sessionCharge: charge });
  assert.equal(h.nodes.checkoutProceedBtn.disabled, false);
  assert.equal(h.nodes.checkoutProceedBtn.textContent,
    "Continue as guest to Polar — USD $5.00");
  await h.settle();
  assert.equal(h.nodes.checkoutChargeBanner.hidden, true);
  h.byId("guestCheckoutEmail").value = "buyer@example.com";
  await h.nodes.checkoutProceedBtn.dispatch("click");
  await h.settle();
  assert.equal(h.getUrl().hostname, "polar.sh");
});

test("currency audit: all 49 formatMinor exact decimals + labels unambiguous", () => {
  // Load the real currency.js with a minimal DOM stub.
  const sandbox = { console, setTimeout, clearTimeout, CustomEvent: class { constructor(n, o) { this.type = n; this.detail = o?.detail; } } };
  sandbox.window = { localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {} };
  sandbox.document = { readyState: "complete",
    documentElement: { classList: { add() {}, remove() {} } },
    querySelectorAll: () => [], querySelector: () => null,
    addEventListener() {}, dispatchEvent() {} };
  sandbox.fetch = async () => { throw new Error("offline"); };
  vm.runInNewContext(read("currency.js"), sandbox);
  const api = sandbox.window.JEVEXA_CURRENCY;
  assert.equal(api.codes.length, 49);
  for (const code of cur.CURRENCY_CODES) {
    const digits = cur.MINOR_UNITS[code];
    const minor = 123456 * 10 ** digits / 100; // 1,234.56 major where 2dp
    const label = api.formatMinor(Math.round(1234.56 * 10 ** digits), code);
    assert.ok(label && !/NaN|undefined/.test(label), code + " " + label);
    if (digits === 0) assert.ok(!/\.\d/.test(label), code + " 0dp: " + label);
    if (digits === 3) assert.match(label, /\.\d{3}$/, code + " 3dp: " + label);
    if (digits === 2 && code !== "USD") assert.match(label, /\.56$/, code + " 2dp: " + label);
    // Label carries the code or a distinct symbol — never a bare $.
    assert.ok(label.includes(code) || /[€£₹¥₩₫₱₪]|A\$|CA\$|NZ\$|HK\$|NT\$|R\$|MX\$|CN¥/.test(label),
      code + " unambiguous: " + label);
    void minor;
  }
  assert.equal(api.formatMinor(500, "USD"), "USD $5.00");
  assert.equal(api.formatMinor(140000, "PKR"), "PKR 1,400");
  assert.equal(api.formatMinor(140050, "PKR"), "PKR 1,400.50");
  assert.equal(api.formatMinor(814, "JPY"), "¥814");
  assert.equal(api.formatMinor(1562, "KWD").replace(/\u00a0/g, " "), "KWD 1.562");
});

test("L2: CTA labels currency-aware, intro amount-free, protected labels never overwritten", () => {
  for (const f of ["index.html", "pricing.html"]) {
    const s = read(f);
    for (const [key, m, a] of [["lite", 5, 48], ["pro", 15, 144], ["max", 29, 278], ["ultra", 49, 470]]) {
      assert.ok(s.includes(`data-checkout-plan-link="${key}"`), f + " " + key);
      assert.ok(s.includes(`data-price-usd-monthly="${m}" data-price-usd-annual="${a}"`), f + " " + key + " bases");
      assert.ok(s.includes("data-price-template-monthly="), f + " templates");
    }
    assert.ok(s.includes("Boost is charged at the exact fixed price in your selected currency"), f + " Boost exact-charge clarity");
  }
  const pricing = read("pricing.html");
  const intro = pricing.match(/id="pricingIntro"[^>]*>([^<]*)</)[1];
  assert.ok(!/\$\d/.test(intro), "intro carries no static USD amounts");
  assert.match(read("currency.js"), /protectedLabel === 'true'\) return/);
  assert.match(read("script.js"), /priceTemplateMonthly/);
});

test("L5: per-email cap keyed email+IP; guest conflict never confirms registration", () => {
  const worker = read("worker.js"), polar = read("polar.mjs"), checkout = read("checkout.js");
  assert.match(worker, /emailIpKey = emailKey \+ "\|"/);
  assert.match(worker, /"guest_checkout_email", emailIpKey/);
  assert.ok(!polar.includes("account_exists"), "no enumeration code");
  assert.ok(!checkout.includes("account_exists"), "frontend updated");
  assert.match(polar, /guest_checkout_unavailable/);
  assert.ok(!/account with this email already exists/i.test(polar), "no registration confirmation");
});

test("L6: currency/guest inputs explicit theme contrast (dark + light tokens)", () => {
  const css = read("flagship.css");
  assert.match(css, /body \.currency-selector select,body \.currency-converter-fields input/);
  assert.match(css, /#guestCheckoutEmail,#guestCheckoutName,\s*#guestClaimEmail\{background:var\(--jv-surface\);color:var\(--jv-text\)/);
  const lum = hex => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  // Dark: --jv-text #ECECEC on --jv-surface #212121; muted #A3A3A3 placeholder.
  assert.ok(ratio("#ECECEC", "#212121") >= 7, "dark input text contrast");
  assert.ok(ratio("#A3A3A3", "#212121") >= 4.5, "dark placeholder contrast");
  // Light: --jv-text #171717 on --jv-surface #FFFFFF; muted #4A4A4A.
  assert.ok(ratio("#171717", "#FFFFFF") >= 7, "light input text contrast");
  assert.ok(ratio("#4A4A4A", "#FFFFFF") >= 4.5, "light placeholder contrast");
});

test("r138: worker route + rate-limit wiring; truth unchanged", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes('"/api/billing/charge-quote": "GET, OPTIONS"'));
  assert.ok(worker.includes('"billing_charge_quote"'));
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r183-20270102"/);
  assert.deepEqual(["lite", "pro", "max", "ultra"].map(k =>
    [PLANS_TRUTH[k].monthlyPrice, PLANS_TRUTH[k].annualPrice, PLANS_TRUTH[k].monthlyCredits]),
    [[5, 48, 1000], [15, 144, 3500], [29, 278, 7500], [49, 470, 15000]]);
  assert.deepEqual(Object.values(BOOST_PACKS).map(b => [b.cents, b.credits]),
    [[500, 750], [1000, 2000], [2500, 5500]]);
});

// --- r138 audit fix round (part 5/5) ---
// Medium: homepage protected labels were overwritten because
// applyHomepagePlanCtas() never set dataset.protectedLabel, so the
// currency refresh scheduled after jevexa-plan-resolved rewrote
// "Current plan" / "Switch to X in billing portal" / "Included in
// your plan" / "Checkout unavailable" back to "Choose X — {price}".
// This harness runs the REAL script.js CTA code (initial [data-plan]
// branch + applyHomepagePlanCtas extracted verbatim) and the REAL
// currency.js against a homepage-shaped DOM, in page load order.
function homepageHarness({ cardCheckoutAvailable = true } = {}) {
  const script = read("script.js");
  const makeEl = (attrs = {}, dataset = {}, textContent = "") => {
    const store = { ...attrs }, classes = new Set();
    return {
      dataset: { ...dataset }, textContent, hidden: false, style: {},
      classList: { add: (...n) => n.forEach(x => classes.add(x)),
        remove: (...n) => n.forEach(x => classes.delete(x)),
        contains: n => classes.has(n) },
      setAttribute(n, v) { store[n] = String(v); },
      getAttribute(n) { return n in store ? store[n] : null; },
      hasAttribute(n) { return n in store; },
      removeAttribute(n) { delete store[n]; },
      querySelector: () => null, closest: () => null,
      addEventListener() {}
    };
  };
  // Mirrors index.html homepage pricing CTAs (price templates + aria).
  const planCta = (plan, key, name, monthly, annual) => makeEl({
    href: `/checkout?plan=${key}&cycle=monthly`,
    "data-price-usd-monthly": String(monthly),
    "data-price-usd-annual": String(annual),
    "data-price-template-monthly": `Choose ${name} — {price}/mo`,
    "data-price-template-annual": `Choose ${name} — {price}/yr billed yearly`,
    "data-price-aria-template-monthly": `Choose ${name} — {price}/mo, monthly billing`,
    "data-price-aria-template-annual": `Choose ${name} — {price}/yr billed yearly, annual billing`,
    "aria-label": `Choose ${name} plan, $${monthly}/mo monthly, or annual billing at checkout`
  }, { plan, checkoutPlanLink: key }, `Choose ${name} — $${monthly}/mo`);
  const buttons = {
    lite: planCta("starter", "lite", "Lite", 5, 48),
    pro: planCta("pro", "pro", "Pro", 15, 144),
    max: planCta("business", "max", "Max", 29, 278),
    ultra: planCta("ultra", "ultra", "Ultra", 49, 470)
  };
  const planButtons = Object.values(buttons);
  const freeCta = makeEl({ href: "/signup" }, {}, "Get Started Free");
  const honesty = makeEl();
  const toggle = { id: "billingToggle", checked: false };
  const docListeners = {}, winListeners = {}, storage = new Map();
  const state = { cachedPlan: null };
  const sandbox = {
    console, setTimeout, clearTimeout,
    CustomEvent: class { constructor(n, o) { this.type = n; this.detail = o?.detail; } },
    currentUser: null,
    cardCheckoutAvailable,
    JEVEXA_PLANS: { starter: { name: "Lite" }, pro: { name: "Pro" },
      business: { name: "Max" }, ultra: { name: "Ultra" } },
    fetch: async () => Response.json({ ok: true,
      rates: { PKR: 276.48071, GBP: 0.79 }, source: "test",
      updatedAt: "2026-12-30", stale: false, detectedCurrency: null })
  };
  sandbox.window = {
    localStorage: { getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k) },
    addEventListener: (n, fn) => (winListeners[n] ??= []).push(fn),
    JEVEXA_CACHED_PLAN_FOR: () => state.cachedPlan
  };
  sandbox.document = {
    readyState: "complete",
    documentElement: { classList: { add() {}, remove() {} } },
    getElementById: id => id === "billingToggle" ? toggle : null,
    querySelector: sel => sel.includes("data-price-usd") ? buttons.lite : null,
    querySelectorAll: sel =>
      sel === "[data-home-free-cta]" ? [freeCta]
      : sel === "[data-plan]" ? planButtons
      : sel === "[data-checkout-plan-link]" ? planButtons
      : sel.startsWith("[data-price-usd]") ? planButtons
      : sel === "[data-currency-honesty]" ? [honesty]
      : [],
    addEventListener: (n, fn) => (docListeners[n] ??= []).push(fn),
    dispatchEvent: () => true
  };
  // script.js runs first on the homepage: initial [data-plan] branch,
  // then applyHomepagePlanCtas registered for jevexa-plan-resolved.
  const initialBranch = script.slice(
    script.indexOf("document.querySelectorAll('[data-plan]').forEach(button => {"),
    script.indexOf("// r107: homepage CTAs"));
  vm.runInNewContext(initialBranch, sandbox);
  const applyFn = script.slice(
    script.indexOf("function applyHomepagePlanCtas()"),
    script.indexOf("window.JEVEXA_APPLY_HOMEPAGE_PLAN_CTAS"));
  vm.runInNewContext(applyFn + "\nwindow.addEventListener('jevexa-plan-resolved', applyHomepagePlanCtas);", sandbox);
  // currency.js second: registers its own plan-resolved refresh.
  vm.runInNewContext(read("currency.js"), sandbox);
  const sleep = () => new Promise(r => setTimeout(r, 20));
  return { sandbox, buttons, freeCta, toggle, state, sleep,
    currency: sandbox.window.JEVEXA_CURRENCY,
    async planResolved() {
      for (const fn of winListeners["jevexa-plan-resolved"] || []) fn();
      await sleep(); // currency refresh is setTimeout(…, 0) after apply
    },
    async cycleToggle(annual) {
      toggle.checked = annual;
      for (const fn of docListeners.change || []) fn({ target: toggle });
      await sleep();
    } };
}

test("r138 fix Medium: homepage protected labels survive plan-resolved refresh, currency change and cycle toggle", async () => {
  const h = homepageHarness();
  await h.sleep(); // rates load + refresh (guest, USD)
  assert.equal(h.buttons.lite.textContent, "Choose Lite — $5/mo");

  // Signed-in Lite user: plan resolves, THEN currency refresh runs.
  h.sandbox.currentUser = { id: "u1" };
  h.state.cachedPlan = "starter";
  await h.planResolved();
  assert.equal(h.buttons.lite.textContent, "Current plan");
  assert.equal(h.buttons.lite.getAttribute("aria-label"),
    "This is your current plan. Manage or change it in the billing portal.");
  assert.equal(h.buttons.lite.getAttribute("href"), "#");
  assert.equal(h.buttons.lite.getAttribute("aria-disabled"), "true");
  assert.equal(h.buttons.lite.dataset.protectedLabel, "true");
  assert.equal(h.buttons.pro.textContent, "Switch to Pro in billing portal");
  assert.equal(h.buttons.pro.getAttribute("aria-label"), "Switch to Pro in billing portal");
  assert.equal(h.buttons.pro.getAttribute("href"), "#");
  assert.equal(h.buttons.pro.dataset.protectedLabel, "true");
  assert.equal(h.buttons.ultra.textContent, "Switch to Ultra in billing portal");
  assert.equal(h.freeCta.textContent, "Included in your plan");
  assert.equal(h.freeCta.dataset.protectedLabel, "true");

  // Currency change must not relabel protected CTAs.
  h.currency.setSelected("PKR");
  await h.sleep();
  assert.equal(h.buttons.lite.textContent, "Current plan");
  assert.equal(h.buttons.pro.textContent, "Switch to Pro in billing portal");
  assert.equal(h.freeCta.textContent, "Included in your plan");

  // Annual cycle toggle must not relabel them either.
  await h.cycleToggle(true);
  assert.equal(h.buttons.lite.textContent, "Current plan");
  assert.match(h.buttons.lite.getAttribute("aria-label"), /current plan/);
  assert.equal(h.buttons.max.textContent, "Switch to Max in billing portal");
  assert.equal(h.buttons.max.getAttribute("href"), "#");

  // Back to guest: protection clears and the CTA converts again
  // (annual PKR), then a currency + cycle change converts it too.
  h.sandbox.currentUser = null;
  h.state.cachedPlan = null;
  await h.planResolved();
  assert.equal(h.buttons.lite.dataset.protectedLabel, undefined);
  assert.equal(h.buttons.lite.textContent, "Choose Lite — PKR 13,271/yr billed yearly");
  assert.equal(h.buttons.lite.getAttribute("aria-label"),
    "Choose Lite — PKR 13,271/yr billed yearly, annual billing");
  assert.equal(h.freeCta.textContent, "Get Started Free");
  assert.equal(h.freeCta.dataset.protectedLabel, undefined);
  await h.cycleToggle(false);
  h.currency.setSelected("GBP");
  await h.sleep();
  assert.equal(h.buttons.lite.textContent, "Choose Lite — £3.95/mo");
  assert.equal(h.buttons.pro.textContent, "Choose Pro — £11.85/mo");
});

test("r138 fix Medium: checkout-unavailable homepage label is protected from currency refresh", async () => {
  const h = homepageHarness({ cardCheckoutAvailable: false });
  await h.sleep();
  for (const btn of Object.values(h.buttons)) {
    assert.equal(btn.textContent, "Checkout unavailable");
    assert.equal(btn.getAttribute("aria-label"), "Checkout unavailable");
    assert.equal(btn.getAttribute("aria-disabled"), "true");
    assert.equal(btn.dataset.protectedLabel, "true");
  }
  h.currency.setSelected("PKR");
  await h.cycleToggle(true);
  for (const btn of Object.values(h.buttons)) {
    assert.equal(btn.textContent, "Checkout unavailable");
    assert.equal(btn.getAttribute("aria-label"), "Checkout unavailable");
  }
  // Defence in depth: refreshPrices also skips aria-disabled CTAs
  // even without the protected marker.
  delete h.buttons.lite.dataset.protectedLabel;
  h.currency.refreshPrices();
  assert.equal(h.buttons.lite.textContent, "Checkout unavailable");
});

test("r138 fix Low: long rate-limit keys hashed whole — email+IP uniqueness preserved", async () => {
  const worker = read("worker.js");
  const start = worker.indexOf("async function allowEdgeRateLimit");
  const code = worker.slice(start, worker.indexOf("async function allowNewsletterRequest"));
  assert.ok(!code.includes(".slice(0, 100)"), "no 100-char truncation of the raw key");
  const sandbox = { console, crypto, TextEncoder,
    getSupabaseConfig: () => null, rateBucketFailsClosed: () => false,
    callCreditRpc: async () => { throw new Error("unused"); },
    readJsonResponse: async () => null };
  const allow = vm.runInNewContext(code + "\nallowEdgeRateLimit;", sandbox);
  const store = new Map();
  const longEmail = "a".repeat(110) + "@example.com"; // >100 chars alone
  const keyIp1 = longEmail + "|1.1.1.1", keyIp2 = longEmail + "|2.2.2.2";
  assert.equal(await allow({}, "guest_checkout_email", keyIp1, 600_000, 1, store), true);
  assert.equal(await allow({}, "guest_checkout_email", keyIp1, 600_000, 1, store), false,
    "same email+IP still capped");
  assert.equal(await allow({}, "guest_checkout_email", keyIp2, 600_000, 1, store), true,
    "different IP must not share the truncated bucket");
  const otherEmail = "a".repeat(105) + "b" + "a".repeat(4) + "@example.com|1.1.1.1";
  assert.equal(await allow({}, "guest_checkout_email", otherEmail, 600_000, 1, store), true,
    "emails differing past char 100 must not collide");
  for (const k of store.keys()) {
    assert.ok(!k.includes(longEmail), "raw long email never stored as a key");
    assert.ok(k.length <= 100, k);
  }
  // Short keys keep their existing bucket form (no window reset).
  assert.equal(await allow({}, "guest_checkout", "1.1.1.1", 60_000, 5, store), true);
  assert.ok(store.has("guest_checkout:1.1.1.1"));
});

test("r138 fix Low: script.js never creates a checkout session directly (declaration guard via /checkout)", () => {
  const script = read("script.js");
  assert.ok(!script.includes("fetch('/api/billing/checkout'"),
    "no direct session creation bypassing declaration/ack/host check");
  assert.ok(!script.includes("window.location.assign(result.checkoutUrl)"));
  assert.match(script, /openActivationModal\(planButton\.dataset\.plan, cycle\);/);
  // The guarded path remains in checkout.js.
  const checkout = read("checkout.js");
  assert.ok(checkout.includes("fetch('/api/billing/checkout'"));
  assert.match(checkout, /chargeMatchesDisplay\(data\)/);
  assert.match(checkout, /isAllowedCheckoutUrl\(data\.checkoutUrl\)/);
});

test("r138 fix Low: summary never claims charged-in-USD while the declaration loads", async () => {
  const charge = { chargeCurrency: "PKR", chargeAmountMinor: 140000,
    selectedCurrency: "PKR", estimateOnly: false };
  const h = checkoutHarness({ quoteCharge: charge, sessionCharge: charge,
    quotePending: true });
  await h.settle();
  assert.equal(h.nodes.summaryUsdBase.textContent, "Confirming exact charge…");
  assert.match(h.nodes.summaryRenewalNote.textContent,
    /^Due today: confirming exact charge…/);
  assert.ok(!/charged in USD|Due today: USD/.test(
    h.nodes.summaryUsdBase.textContent + h.nodes.summaryRenewalNote.textContent));
  assert.match(h.nodes.checkoutChargeBannerText.textContent,
    /Confirming the exact charge/);
  assert.equal(h.nodes.checkoutProceedBtn.disabled, true);
});
