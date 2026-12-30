// r136 payment/currency tests (SPEC-r136). Prices/credits unchanged.
// NOTE (discovery): spec says "48 = existing 24 + 24" but its named
// addition list has 25 codes, so the named set is 49 display / 48
// payment-supported (all but KWD). Tests assert the NAMED set exactly;
// ordered pair matrix is therefore 49x48=2352 (superset of 48x47=2256).
// Tests prefixed PENDING-LAND fail until backend/frontend parts land in
// parallel; they are kept failing on purpose so landing is provable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import * as cur from "../currency.mjs";
import { PLANS_TRUTH, BOOST_PACKS } from "../studio-truth.mjs";
import { validatePaidOrderAmounts, matchProducts, verifyBoostProduct } from "../polar.mjs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const EXPECTED = ["USD", "PKR", "EUR", "GBP", "INR", "AED", "SAR", "QAR", "KWD", "BDT", "LKR", "NPR", "CNY", "JPY", "AUD", "CAD", "CHF", "SGD", "MYR", "TRY", "ZAR", "NGN", "KES", "EGP", "BRL", "MXN", "PLN", "SEK", "NOK", "DKK", "NZD", "HKD", "TWD", "KRW", "IDR", "THB", "PHP", "VND", "ILS", "CZK", "HUF", "RON", "UAH", "KZT", "ARS", "CLP", "COP", "PEN", "UYU"];
// Fixture rates: exchangerate-api daily, 30 Dec 2026 00:02 UTC (rates-live).
const RATES = {"USD": 1, "PKR": 276.48071, "EUR": 0.938888, "GBP": 0.783694, "INR": 93.630979, "AED": 3.6725, "SAR": 3.75, "QAR": 3.64, "KWD": 0.312332, "BDT": 125.265392, "LKR": 333.893378, "NPR": 149.809243, "CNY": 6.682196, "JPY": 162.679489, "AUD": 1.537701, "CAD": 1.43864, "CHF": 0.86703, "SGD": 1.300448, "MYR": 4.159127, "TRY": 51.726013, "ZAR": 17.88155, "NGN": 1393.185855, "KES": 130.090166, "EGP": 53.819963, "BRL": 5.679702, "MXN": 19.899273, "PLN": 4.166723, "SEK": 10.54959, "NOK": 9.992421, "DKK": 7.010234, "NZD": 1.863566, "HKD": 7.838552, "TWD": 33.052409, "KRW": 1331.341749, "IDR": 18470.511902, "THB": 33.98541, "PHP": 64.329263, "VND": 25954.158186, "ILS": 3.317536, "CZK": 23.037588, "HUF": 342.976625, "RON": 5.017116, "UAH": 45.091215, "KZT": 452.86823, "ARS": 1629.9718, "CLP": 1017.320872, "COP": 3417.823909, "PEN": 3.501881, "UYU": 41.364158};
const PRODUCTS = [
  ["Lite monthly", 500], ["Lite annual", 4800], ["Pro monthly", 1500],
  ["Pro annual", 14400], ["Max monthly", 2900], ["Max annual", 27800],
  ["Ultra monthly", 4900], ["Ultra annual", 47000],
  ["Mini Boost", 500], ["Standard Boost", 1000], ["Power Boost", 2500]
];
const ceilMinor = (usd, code) => {
  const d = cur.MINOR_UNITS[code], f = 10 ** d;
  return Math.ceil(usd * RATES[code] * f - 1e-9) / f;
};

test("currency set: exact named 49, payment-supported = all but KWD (48)", () => {
  assert.deepEqual([...cur.CURRENCY_CODES], EXPECTED);
  assert.equal(cur.CURRENCY_CODES.length, 49);
  assert.equal(cur.PAYMENT_SUPPORTED.length, 48);
  assert.ok(!cur.PAYMENT_SUPPORTED.includes("KWD"));
  assert.deepEqual([...cur.PAYMENT_SUPPORTED], EXPECTED.filter(c => c !== "KWD"));
  for (const c of EXPECTED) {
    assert.equal(cur.isSupportedCurrency(c), true, c);
    assert.equal(cur.isSupportedCurrency(c.toLowerCase()), true, c);
    assert.equal(cur.isPaymentSupportedCurrency(c), c !== "KWD", c);
  }
});

test("unsupported currency rejected everywhere", () => {
  for (const bad of ["XXX", "BTC", "", "US", "USDD", null, undefined, 42, "PKR "]) {
    // trailing-space code: engine uppercases but does not trim -> unsupported
    assert.equal(cur.isSupportedCurrency(bad), false, String(bad));
    assert.equal(cur.isPaymentSupportedCurrency(bad), false, String(bad));
  }
  assert.equal(cur.convertAmount(5, "XXX", "PKR", RATES), null);
  assert.equal(cur.convertAmount(5, "USD", "XXX", RATES), null);
});

test("pair matrix: all 49x48=2352 ordered conversions vs engine", () => {
  let n = 0;
  for (const from of EXPECTED) for (const to of EXPECTED) {
    if (from === to) continue;
    n++;
    const r = cur.convertAmount(100, from, to, RATES);
    assert.ok(r, `${from}->${to}`);
    const wantRate = RATES[to] / RATES[from];
    assert.ok(Math.abs(r.rate - wantRate) / wantRate < 1e-12, `${from}->${to} rate`);
    assert.ok(Math.abs(r.converted - 100 * wantRate) / (100 * wantRate) < 1e-12, `${from}->${to} amount`);
    const back = cur.convertAmount(r.converted, to, from, RATES);
    assert.ok(Math.abs(back.converted - 100) / 100 < 1e-9, `${from}->${to} round-trip`);
  }
  assert.equal(n, 2352);
  for (const c of EXPECTED) { // identity
    const r = cur.convertAmount(7.5, c, c, RATES);
    assert.equal(r.rate, 1); assert.equal(r.converted, 7.5);
  }
});

test("conversion manipulation/invalid input rejected", () => {
  for (const amt of [-1, NaN, Infinity, -Infinity, 1e13, "abc"]) // note: null coerces to 0 in engine
    assert.equal(cur.convertAmount(amt, "USD", "PKR", RATES), null, String(amt));
  assert.equal(cur.convertAmount(5, "USD", "PKR", {}), null);
  assert.equal(cur.convertAmount(5, "USD", "PKR", { PKR: 0 }), null);
  assert.equal(cur.convertAmount(5, "USD", "PKR", { PKR: -276 }), null);
  assert.equal(cur.convertAmount(5, "USD", "PKR", { PKR: NaN }), null);
  assert.equal(cur.convertAmount(5, "USD", "PKR", null), null);
  assert.equal(cur.convertAmount(0, "USD", "PKR", RATES).converted, 0);
});

test("country -> currency: full spec mapping + Eurozone + fallback", () => {
  const map = { PK:"PKR",US:"USD",GB:"GBP",AE:"AED",SA:"SAR",QA:"QAR",KW:"KWD",
    IN:"INR",BD:"BDT",LK:"LKR",NP:"NPR",CN:"CNY",JP:"JPY",AU:"AUD",CA:"CAD",
    CH:"CHF",SG:"SGD",MY:"MYR",TR:"TRY",ZA:"ZAR",NG:"NGN",KE:"KES",EG:"EGP",
    BR:"BRL",MX:"MXN",PL:"PLN",SE:"SEK",NO:"NOK",DK:"DKK",NZ:"NZD",HK:"HKD",
    TW:"TWD",KR:"KRW",ID:"IDR",TH:"THB",PH:"PHP",VN:"VND",IL:"ILS",CZ:"CZK",
    HU:"HUF",RO:"RON",UA:"UAH",KZ:"KZT",AR:"ARS",CL:"CLP",CO:"COP",PE:"PEN",UY:"UYU" };
  for (const [cc, curCode] of Object.entries(map))
    assert.equal(cur.currencyForCountry(cc), curCode, cc);
  for (const cc of "AT BE HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES AD MC SM VA ME XK".split(" "))
    assert.equal(cur.currencyForCountry(cc), "EUR", cc);
  for (const bad of ["XX", "T1", "A1", "A2", "", null, undefined, "USA", "P1", "ZZ", "  "])
    assert.equal(cur.currencyForCountry(bad), "USD", String(bad));
  assert.equal(cur.currencyForCountry("pk"), "PKR"); // case-insensitive
  assert.equal(cur.normalizeCountryCode("XX"), null);
  assert.equal(cur.normalizeCountryCode("de"), "DE");
  // every mapped currency is display-supported; only KW->KWD is not payment-supported
  for (const v of Object.values(cur.COUNTRY_CURRENCY)) assert.ok(EXPECTED.includes(v), v);
});

test("ISO minor units + rounding: 0dp JPY/KRW/VND/CLP, 3dp KWD, else 2", () => {
  for (const c of EXPECTED) {
    const want = ["JPY","KRW","VND","CLP"].includes(c) ? 0 : c === "KWD" ? 3 : 2;
    assert.equal(cur.MINOR_UNITS[c], want, c);
  }
  assert.equal(cur.MINOR_UNITS.PKR, 2); assert.equal(cur.MINOR_UNITS.INR, 2);
  // ceil-to-minor never loses vs USD and overshoots by < 1 minor unit
  for (const [, cents] of PRODUCTS) for (const c of EXPECTED) {
    const usd = cents / 100, entry = ceilMinor(usd, c), minor = 10 ** -cur.MINOR_UNITS[c];
    assert.ok(entry / RATES[c] >= usd - 1e-9, `${usd} ${c} no-loss`);
    assert.ok(entry - usd * RATES[c] < minor + 1e-9, `${usd} ${c} overshoot`);
    assert.ok(Math.abs(entry / minor - Math.round(entry / minor)) < 1e-6, `${c} on-minor-grid`);
  }
});

test("pricing amounts: every plan/Boost x every currency from USD base", () => {
  for (const [name, cents] of PRODUCTS) for (const c of EXPECTED) {
    const r = cur.convertAmount(cents / 100, "USD", c, RATES);
    assert.ok(r && Math.abs(r.converted - cents / 100 * RATES[c]) < 1e-9, `${name} ${c}`);
  }
  // regression: USD prices/credits exactly unchanged
  const want = { lite:[5,48,1000], pro:[15,144,3500], max:[29,278,7500], ultra:[49,470,15000] };
  for (const [k,[m,a,cr]] of Object.entries(want)) {
    assert.equal(PLANS_TRUTH[k].monthlyPrice, m, k);
    assert.equal(PLANS_TRUTH[k].annualPrice, a, k);
    assert.equal(PLANS_TRUTH[k].monthlyCredits, cr, k);
  }
  assert.deepEqual([BOOST_PACKS.mini, BOOST_PACKS.standard, BOOST_PACKS.power]
    .map(b => [b.cents, b.credits]), [[500,750],[1000,2000],[2500,5500]]);
});

test("rate timestamp: stale/future/invalid rejected, boundaries exact", () => {
  const now = Date.parse("2026-12-30T12:00:00Z"), H = 3600e3;
  assert.equal(cur.validateRateTimestamp(now - H, now).ok, true);
  assert.equal(cur.validateRateTimestamp(now - 72 * H, now).ok, true);
  assert.equal(cur.validateRateTimestamp(now - 72 * H - 1, now).reason, "stale_timestamp");
  assert.equal(cur.validateRateTimestamp(now + H, now).ok, true);
  assert.equal(cur.validateRateTimestamp(now + H + 1, now).reason, "future_timestamp");
  for (const bad of ["", "not-a-date", null, undefined, NaN])
    assert.equal(cur.validateRateTimestamp(bad, now).ok, false, String(bad));
});

const jsonStub = (body, status = 200) => ({ body, status });
function mockRatesFetch(t, { stamp = new Date().toUTCString(), rates = RATES, fail = false, delayMs = 0, fallbackDate = null } = {}) {
  const calls = { primary: 0, fallback: 0 };
  t.mock.method(globalThis, "fetch", async url => {
    const u = String(url);
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
    if (fail) throw new Error("network down");
    if (u.includes("open.er-api.com")) { calls.primary++;
      return Response.json({ result: "success", time_last_update_utc: stamp, rates }); }
    calls.fallback++;
    const lower = Object.fromEntries(Object.entries(rates).map(([k,v]) => [k.toLowerCase(), v]));
    return Response.json({ date: fallbackDate || new Date().toISOString().slice(0,10), usd: lower });
  });
  return calls;
}
const ratesReq = (qs, country) => cur.handleCurrencyRates(
  new Request("https://jevexaai.com/api/currency/rates?" + qs), jsonStub, country);

test("rates API: contract fields, detection, unsupported -> 400, POST -> 405", async t => {
  cur.__resetCurrencyCache(); mockRatesFetch(t);
  const ok = await ratesReq("from=USD&to=PKR", "PK");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.currencies.length, 49);
  assert.equal(ok.body.paymentSupported.length, 48);
  assert.ok(!ok.body.paymentSupported.includes("KWD"));
  assert.equal(ok.body.detectedCountry, "PK");
  assert.equal(ok.body.detectedCurrency, "PKR");
  assert.equal(ok.body.minorUnits.JPY, 0); assert.equal(ok.body.minorUnits.KWD, 3);
  assert.ok(Math.abs(ok.body.rate - RATES.PKR) < 1e-9);
  const kw = await ratesReq("from=USD&to=KWD", "KW");
  assert.equal(kw.body.detectedCurrency, "KWD"); // display-only, still detected
  const bad = await ratesReq("from=USD&to=XXX", "PK");
  assert.equal(bad.status, 400); assert.equal(bad.body.code, "unsupported_currency");
  const post = await cur.handleCurrencyRates(
    new Request("https://jevexaai.com/api/currency/rates", { method: "POST" }), jsonStub, "PK");
  assert.equal(post.status, 405);
});

test("rates API race: concurrent misses share one upstream refresh", async t => {
  cur.__resetCurrencyCache();
  const calls = mockRatesFetch(t, { delayMs: 30 });
  const out = await Promise.all(Array.from({ length: 8 }, () => ratesReq("from=USD&to=EUR", "DE")));
  assert.ok(out.every(r => r.status === 200 && r.body.detectedCurrency === "EUR"));
  assert.equal(calls.primary, 1, "in-flight dedupe: one primary fetch");
});

test("rates API outage/expired/manipulated payload -> honest 503, never fake rate", async t => {
  cur.__resetCurrencyCache(); mockRatesFetch(t, { fail: true });
  assert.equal((await ratesReq("from=USD&to=PKR", "PK")).status, 503);
  const oldDate = new Date(Date.now() - 100 * 3600e3).toISOString().slice(0,10);
  cur.__resetCurrencyCache(); // BOTH sources expired (fallback alone would rescue)
  mockRatesFetch(t, { stamp: new Date(Date.now() - 100 * 3600e3).toUTCString(), fallbackDate: oldDate });
  assert.equal((await ratesReq("from=USD&to=PKR", "PK")).status, 503, "expired stamp");
  cur.__resetCurrencyCache();
  mockRatesFetch(t, { stamp: new Date(Date.now() + 5 * 3600e3).toUTCString(), fallbackDate: oldDate });
  assert.equal((await ratesReq("from=USD&to=PKR", "PK")).status, 503, "future stamp");
  cur.__resetCurrencyCache(); // manipulated: PKR unit-shifted x1000, implausible
  mockRatesFetch(t, { rates: { ...RATES, PKR: RATES.PKR * 1000 } });
  assert.equal((await ratesReq("from=USD&to=PKR", "PK")).status, 503, "implausible PKR dropped");
});

test("paid-order amounts: consistency + manipulation rejection (any currency minor)", () => {
  const ok = validatePaidOrderAmounts(
    { subtotal_amount: 138241, discount_amount: 0, tax_amount: 0, net_amount: 138241, total_amount: 138241 }, 138241);
  assert.ok(ok && ok.paidCents === 138241);
  for (const bad of [
    { subtotal_amount: 499, net_amount: 499, total_amount: 499 },          // underpaid vs list
    { subtotal_amount: 500, discount_amount: 500, net_amount: 0, total_amount: 0 },
    { subtotal_amount: 500, net_amount: 501, total_amount: 501 },          // over list
    { subtotal_amount: 500, net_amount: 400, total_amount: 400 },          // inconsistent discount
    { subtotal_amount: 500.5, net_amount: 500, total_amount: 500 },        // non-integer minor
    { subtotal_amount: -500, net_amount: -500, total_amount: -500 }
  ]) assert.equal(validatePaidOrderAmounts(bad, 500), null, JSON.stringify(bad));
});

test("PENDING-LAND backend: multi-currency catalog prices must not break matching", () => {
  // Adding a PKR price beside USD in Polar must keep the USD offer matched;
  // today matchProducts/verifyBoostProduct require prices.length===1.
  const pins = {}, products = [];
  for (const plan of ["lite","pro","max","ultra"]) for (const cycle of ["monthly","annual"]) {
    const cents = Math.round(PLANS_TRUTH[plan][cycle + "Price"] * 100), id = randomUUID();
    pins[plan + "_" + cycle] = id;
    products.push({ id, is_archived: false, is_recurring: true,
      recurring_interval: cycle === "annual" ? "year" : "month", recurring_interval_count: 1,
      prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: cents },
               { amount_type: "fixed", price_currency: "pkr", price_amount: Math.round(cents / 100 * RATES.PKR * 100) }] });
  }
  assert.equal(Object.keys(matchProducts(products, pins)).length, 8);
  const boost = { id: randomUUID(), name: "Mini Boost", is_archived: false, is_recurring: false,
    prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 500 },
             { amount_type: "fixed", price_currency: "pkr", price_amount: 138241 }] };
  assert.equal(verifyBoostProduct(boost, "mini"), true);
});

test("PENDING-LAND backend: checkout charge-selection contract markers", () => {
  const polar = read("polar.mjs"), checkoutJs = read("checkout.js");
  for (const m of ["chargeCurrency", "chargeAmountMinor", "selectedCurrency",
                   "estimateOnly", "unsupported_currency", "customer_ip_address"])
    assert.ok(polar.includes(m), "polar.mjs missing " + m);
  assert.ok(checkoutJs.includes("currency"), "checkout.js sends selected currency");
});

test("selector persistence markers: manual choice never overridden", () => {
  const js = read("currency.js");
  assert.ok(js.includes("jevexaCurrency"), "storage key");
  assert.ok(js.includes("jevexaCurrencyManual"), "manual flag key");
  assert.ok(/localStorage/.test(js));
  assert.ok(/!manual/.test(js) && js.includes("detectedCurrency"),
    "detected currency applies only without manual choice");
  for (const c of EXPECTED) assert.ok(js.includes(c + ":"), "currency.js names " + c);
});

test("policy consistency: guest/USD disclosure, address, dates, Polar role, Boost", () => {
  for (const f of ["terms.html","refund-policy.html","service-delivery-policy.html","privacy-policy.html"]) {
    const s = read(f);
    assert.match(s, /<html[^>]*lang="en"/, f + " lang");
    assert.ok(s.includes("Yazman, Punjab, Pakistan"), f + " address exact");
    assert.ok(s.includes("December 30, 2026"), f + " date bumped");
    assert.ok(/guest/i.test(s) && s.includes("charged in USD"), f + " guest+USD disclosure");
    assert.ok(s.includes("payment provider"), f + " Polar role");
    assert.ok(!s.includes("merchant of record"), f + " no unverified MoR claim");
    assert.ok(s.includes("support@jevexaai.com"), f + " support email");
  }
  for (const f of ["terms.html","refund-policy.html","service-delivery-policy.html"])
    assert.ok(read(f).includes("non-refundable once delivered"), f + " Boost wording unified");
  // annual amounts exact wherever listed; no wrong annual figure
  for (const f of ["terms.html","refund-policy.html","pricing.html","index.html"]) {
    const s = read(f);
    for (const a of ["$48", "$144", "$278", "$470"]) assert.ok(s.includes(a), f + " " + a);
    for (const wrong of ["$47/", "$143/", "$277/", "$469/", "$278.40", "$470.40"])
      assert.ok(!s.includes(wrong), f + " wrong annual " + wrong);
  }
});

test("PENDING-LAND frontend: no ~280/pkrPerUsd, icons swapped+defined, a11y markers", () => {
  for (const f of ["index.html","pricing.html","checkout.html","checkout.js","script.js","studio-truth.mjs"]) {
    const s = read(f);
    assert.ok(!/~ ?280|280 PKR|pkrPerUsd|PKR_PER_USD/.test(s), f + " still has static 280 rate");
  }
  for (const f of ["index.html","pricing.html","checkout.html"]) {
    const s = read(f);
    assert.ok(!s.includes("fa-money-bill-transfer"), f + " old icon");
    assert.ok(!s.includes("fa-arrow-right-arrow-left"), f + " old swap icon");
    assert.match(s, /<html[^>]*lang="en"/, f + " lang");
  }
  const icons = read("icons.css");
  assert.ok(icons.includes("fa-coins") && icons.includes("fa-arrows-rotate"), "new icons defined");
  const checkout = read("checkout.html") + read("checkout.js");
  assert.ok(checkout.includes("aria-busy"), "aria-busy on pay/claim");
  assert.ok(/charged USD|You will be charged/.test(checkout), "prominent USD charge banner");
});

test("regression markers: RapidGateway 410 route, duplicate-webhook dedupe", () => {
  const worker = read("worker.js"), polar = read("polar.mjs");
  assert.ok(worker.includes("/api/rapidgateway/checkout"), "legacy route preserved");
  assert.ok(/410/.test(worker), "410 preserved");
  assert.ok(/dedupe|duplicate/i.test(polar), "webhook duplicate handling present");
});
