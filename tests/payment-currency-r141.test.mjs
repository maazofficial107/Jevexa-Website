// r141 selected-currency annual presentation (owner screenshot defect:
// annual KWD selected but cards showed strikethrough "$5/mo" and
// "≈ $4/mo equivalent billed yearly" USD leakage). Annual
// strikethrough = SELECTED currency monthly amount (fixed catalog
// monthly for the 48 payment currencies, KWD monthly estimate),
// per-month equivalent = annual/12 in the selected currency, and
// discount/static/renewal notes follow the same declaration on
// homepage + pricing; checkout summary equivalent + Boost compare
// follow too. No USD strikethrough/equivalent/list price when the
// selected currency is not USD, except the honest Boost/KWD
// USD-charge disclosure at checkout. USD selected keeps USD.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const flush = () => new Promise(r => setTimeout(r, 30));

// Live catalog truth (2026-12-30 report table).
const CATALOG = {
  PKR: { lite_monthly: 143000, lite_annual: 1370000 },
  EUR: { lite_monthly: 484, lite_annual: 4642 }
};
const exactCharges = code => Object.fromEntries(
  ["lite", "pro", "max", "ultra"].flatMap(plan => ["monthly", "annual"].map(cycle =>
    [plan + "_" + cycle, { chargeCurrency: code,
      chargeAmountMinor: CATALOG[code]?.[plan + "_" + cycle] ?? 143000,
      selectedCurrency: code, estimateOnly: false }])));
const usdCharges = code => Object.fromEntries(
  ["lite", "pro", "max", "ultra"].flatMap(plan => ["monthly", "annual"].map(cycle =>
    [plan + "_" + cycle, { chargeCurrency: "USD",
      chargeAmountMinor: cycle === "annual" ? 4800 : 500,
      selectedCurrency: code, estimateOnly: true }])));

function harness({ selected = "PKR", cycle = "annual", quoteCharges = exactCharges, quotePending = false }) {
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
  const derived = { "data-charge-plan": "lite", "data-usd-monthly": "5",
    "data-usd-annual": "48", "data-credits-monthly": "1000" };
  const amount = makeEl({ "data-charge-plan": "lite",
    "data-price-usd-monthly": "5", "data-price-usd-annual": "48" });
  const strike = makeEl({ "data-original-monthly": "", ...derived });
  const equiv = makeEl({ "data-annual-price": "", ...derived });
  const discount = makeEl({ "data-annual-discount": "", ...derived });
  const annualNote = makeEl({ "data-annual-note": "", ...derived,
    "data-monthly": "1,000 credits/mo",
    "data-annual": "1,000 credits/mo, reset monthly · ≈ $4/mo equivalent" });
  const annualStatic = makeEl({ "data-annual-static": "", ...derived });
  const renew = makeEl({ "data-renew-note": "", ...derived,
    "data-monthly": "Renews monthly", "data-annual": "Renews annually ($48/yr)" });
  const note = makeEl({ "data-charge-plan": "lite", "data-price-usd-base": "",
    "data-price-usd-monthly": "5", "data-price-usd-annual": "48",
    "data-usd-base-suffix-monthly": "/mo", "data-usd-base-suffix-annual": "/yr" });
  const honesty = makeEl({ "data-currency-honesty": "" });
  if (cycle === "annual") makeEl({ "data-billing": "annual" });

  const matches = (el, sel) => sel.split(",").some(part => {
    const attrs = [...part.matchAll(/\[([a-z-]+)\]/g)].map(m => m[1]);
    return attrs.length > 0 && attrs.every(a => el.hasAttribute(a));
  });
  const store = { jevexaCurrency: selected, jevexaCurrencyManual: "1" };
  const sandbox = {
    console, setTimeout, clearTimeout, Intl, Date, Promise,
    CustomEvent: class {}, AbortController, AbortSignal,
    fetch: async url => {
      const u = String(url);
      if (u.includes("/api/currency/rates"))
        return { ok: true, json: async () => ({ ok: true, source: "ExchangeRate-API",
          updatedAt: "2026-12-30", stale: false, detectedCurrency: "PKR",
          rates: { USD: 1, PKR: 276.48071, EUR: 0.938888, KWD: 0.312332 } }) };
      if (u.includes("/api/billing/charge-quote")) {
        if (quotePending) return new Promise(() => {});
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
  sandbox.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  sandbox.addEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(read("currency.js"), sandbox);
  return { api: sandbox.window.JEVEXA_CURRENCY, amount, strike, equiv,
    discount, annualNote, annualStatic, renew, note, honesty };
}
const noUsdLeak = (...els) => {
  for (const el of els) {
    assert.doesNotMatch(el.textContent, /\$|USD list/, el.textContent);
  }
};

test("r141 PKR annual: strikethrough/equivalent/discount/static/renew in PKR, no USD leak", async () => {
  const h = harness({ selected: "PKR", cycle: "annual" });
  await flush();
  assert.equal(h.amount.textContent, "PKR 13,700");
  assert.equal(h.strike.hidden, false);
  assert.equal(h.strike.textContent, "PKR 1,430 / mo");
  assert.equal(h.equiv.textContent, "≈ PKR 1,142/mo equivalent billed yearly");
  assert.match(h.discount.textContent, /Save 20% with annual billing \(PKR 13,700\/yr · 1,000 credits\/month/);
  assert.equal(h.annualNote.textContent,
    "1,000 credits/mo, reset monthly · ≈ PKR 1,142/mo equivalent");
  assert.match(h.annualStatic.textContent, /^Annual: PKR 13,700\/yr billed yearly · 1,000 credits\/month/);
  assert.equal(h.renew.textContent, "Renews annually at PKR 13,700");
  assert.equal(h.note.textContent, "Exact charge · renews at PKR 13,700/yr");
  assert.match(h.honesty.textContent, /exact catalog charge/);
  assert.doesNotMatch(h.honesty.textContent, /estimate|Boost/);
  noUsdLeak(h.amount, h.strike, h.equiv, h.discount, h.annualNote,
    h.annualStatic, h.renew, h.note, h.honesty);
});

test("r141 PKR monthly: no strikethrough/equivalent, exact monthly renewal", async () => {
  const h = harness({ selected: "PKR", cycle: "monthly" });
  await flush();
  assert.equal(h.amount.textContent, "PKR 1,430");
  assert.equal(h.strike.hidden, true);
  assert.equal(h.equiv.hidden, true);
  assert.equal(h.annualNote.textContent, "1,000 credits/mo");
  assert.equal(h.renew.textContent, "Renews monthly at PKR 1,430");
  // Discount tag still quotes the annual amount in PKR.
  assert.match(h.discount.textContent, /\(PKR 13,700\/yr ·/);
  noUsdLeak(h.amount, h.discount, h.annualNote, h.annualStatic, h.renew, h.note);
});

test("r141 EUR annual: €4.84 strikethrough, €3.87 equivalent, no USD leak", async () => {
  const h = harness({ selected: "EUR", cycle: "annual" });
  await flush();
  assert.equal(h.strike.textContent, "€4.84 / mo");
  assert.equal(h.equiv.textContent, "≈ €3.87/mo equivalent billed yearly");
  assert.match(h.discount.textContent, /\(€46\.42\/yr ·/);
  assert.equal(h.renew.textContent, "Renews annually at €46.42");
  noUsdLeak(h.strike, h.equiv, h.discount, h.annualNote, h.annualStatic, h.renew, h.note);
});

test("r141 KWD annual: selected-currency estimate strikethrough/equivalent, charged-USD wording, no USD amount", async () => {
  const h = harness({ selected: "KWD", cycle: "annual", quoteCharges: usdCharges });
  await flush();
  assert.match(h.strike.textContent, /KWD\s1\.562 \/ mo est\./);
  assert.match(h.equiv.textContent, /≈ KWD\s1\.249\/mo equivalent billed yearly est\./);
  assert.match(h.discount.textContent, /KWD\s14\.992\/yr est\./);
  assert.match(h.annualNote.textContent, /≈ KWD\s1\.249\/mo equivalent est\./);
  assert.match(h.renew.textContent, /Renews annually at ≈ KWD\s14\.992 est\. \(charged in USD\)/);
  assert.match(h.note.textContent, /^Estimate at the daily rate · charged in USD/);
  noUsdLeak(h.strike, h.equiv, h.discount, h.annualNote, h.annualStatic, h.note);
});

test("r141 KWD monthly: estimate renewal in KWD, strikethrough hidden", async () => {
  const h = harness({ selected: "KWD", cycle: "monthly", quoteCharges: usdCharges });
  await flush();
  assert.equal(h.strike.hidden, true);
  assert.match(h.renew.textContent, /Renews monthly at ≈ KWD\s1\.562 est\. \(charged in USD\)/);
  noUsdLeak(h.annualNote, h.annualStatic, h.note);
});

test("r141 USD annual: USD presentation kept", async () => {
  const h = harness({ selected: "USD", cycle: "annual" });
  await flush();
  assert.equal(h.strike.textContent, "$5 / mo");
  assert.equal(h.equiv.textContent, "≈ $4/mo equivalent billed yearly");
  assert.match(h.discount.textContent, /\(\$48\/yr · 1,000 credits\/month/);
  assert.equal(h.annualNote.textContent,
    "1,000 credits/mo, reset monthly · ≈ $4/mo equivalent");
  assert.match(h.annualStatic.textContent, /^Annual: \$48\/yr billed yearly/);
  assert.equal(h.renew.textContent, "Renews annually ($48/yr)");
});

test("r141 pending declaration: derived amounts neutral/hidden, no USD/estimate flash", async () => {
  const h = harness({ selected: "PKR", cycle: "annual", quotePending: true });
  await flush();
  assert.equal(h.amount.textContent, "…");
  assert.equal(h.strike.hidden, true);
  assert.equal(h.equiv.hidden, true);
  assert.doesNotMatch(h.discount.textContent, /\$|PKR|USD/);
  assert.match(h.annualStatic.textContent, /^Annual billing · 1,000 credits\/month/);
  assert.equal(h.annualNote.textContent, "1,000 credits/mo, reset monthly");
  assert.equal(h.renew.textContent, "Renews annually");
});

test("r141 markup: derived elements tagged on homepage + pricing, checkout follows selected currency", () => {
  for (const file of ["index.html", "pricing.html"]) {
    const html = read(file);
    assert.equal((html.match(/data-original-monthly data-charge-plan=/g) || []).length, 4, file);
    assert.match(html, /r141-20261231/);
    assert.match(html, /Yazman, Punjab, Pakistan/);
  }
  assert.equal((read("index.html").match(/data-annual-price data-charge-plan=/g) || []).length, 4);
  assert.equal((read("index.html").match(/data-annual-discount data-charge-plan=/g) || []).length, 4);
  assert.equal((read("pricing.html").match(/data-annual-note data-charge-plan=/g) || []).length, 4);
  assert.equal((read("pricing.html").match(/data-annual-static data-charge-plan=/g) || []).length, 4);
  const currency = read("currency.js");
  assert.doesNotMatch(currency, /USD list/);
  assert.match(currency, /r141 derived annual presentation/);
  const checkout = read("checkout.js");
  assert.doesNotMatch(checkout, /Exact catalog charge \\u00b7 USD list/);
  assert.match(checkout, /annualEquivalentText/);
  assert.match(checkout, /syncBoostCompare/);
  assert.match(checkout, /estimateOnly === true/);
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r141-20261231"/);
});
