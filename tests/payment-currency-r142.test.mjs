import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildChargeQuotes, matchBoostOffers, boostListMinor, verifyBoostProduct } from "../polar.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = f => fs.readFileSync(path.join(repoRoot, f), "utf8");
const UUIDS = {
  mini: "11111111-1111-4111-8111-111111111111",
  standard: "22222222-2222-4222-8222-222222222222",
  power: "33333333-3333-4333-8333-333333333333"
};
const NAMES = { mini: "Mini Boost", standard: "Standard Boost", power: "Power Boost" };
const USD = { mini: 500, standard: 1000, power: 2500 };
const PKR = { mini: 143000, standard: 285000, power: 712000 };
const EUR = { mini: 484, standard: 968, power: 2418 };
function boostProduct(pack, extra = {}) {
  const prices = [{ price_currency: "usd", price_amount: USD[pack], amount_type: "fixed", is_archived: false }];
  for (const [cur, minor] of Object.entries(extra))
    prices.push({ price_currency: cur, price_amount: minor, amount_type: "fixed", is_archived: false });
  return { id: UUIDS[pack], name: NAMES[pack], is_recurring: false, is_archived: false, prices };
}
function catalog() {
  return Object.keys(USD).map(pack => boostProduct(pack, { pkr: PKR[pack], eur: EUR[pack] }));
}

test("r142 Boost declaration: PKR/EUR exact catalog, KWD USD estimate + ack truth", () => {
  const boost = matchBoostOffers(catalog(), {});
  assert.deepEqual(Object.keys(boost).sort(), ["mini", "power", "standard"]);
  const pkr = buildChargeQuotes({}, "PKR", boost);
  for (const pack of Object.keys(USD)) {
    assert.equal(pkr["boost_" + pack].chargeCurrency, "PKR", pack);
    assert.equal(pkr["boost_" + pack].chargeAmountMinor, PKR[pack], pack);
    assert.equal(pkr["boost_" + pack].estimateOnly, false, pack);
    assert.equal(pkr["boost_" + pack].usdAmountMinor, USD[pack], pack);
  }
  const eur = buildChargeQuotes({}, "EUR", boost);
  assert.equal(eur.boost_mini.chargeAmountMinor, 484);
  assert.equal(eur.boost_standard.chargeAmountMinor, 968);
  assert.equal(eur.boost_power.chargeAmountMinor, 2418);
  const kwd = buildChargeQuotes({}, "KWD", boost);
  for (const pack of Object.keys(USD)) {
    assert.equal(kwd["boost_" + pack].chargeCurrency, "USD", pack);
    assert.equal(kwd["boost_" + pack].chargeAmountMinor, USD[pack], pack);
    assert.equal(kwd["boost_" + pack].estimateOnly, true, pack);
  }
  // Missing offer falls back to USD truth, never an invented charge.
  const none = buildChargeQuotes({}, "PKR", null);
  assert.equal(none.boost_mini.chargeCurrency, "USD");
  assert.equal(none.boost_mini.estimateOnly, true);
});

test("r142 Boost matching: duplicate currency / wrong USD / ambiguous disqualify", () => {
  const dup = boostProduct("mini", { pkr: 143000 });
  dup.prices.push({ price_currency: "pkr", price_amount: 140000, amount_type: "fixed", is_archived: false });
  assert.equal(verifyBoostProduct(dup, "mini"), false);
  assert.equal(matchBoostOffers([dup], {}).mini, undefined);
  const wrongUsd = boostProduct("mini", { pkr: 143000 });
  wrongUsd.prices[0].price_amount = 501;
  assert.equal(matchBoostOffers([wrongUsd], {}).mini, undefined);
  const a = boostProduct("mini", { pkr: 143000 });
  const b = { ...boostProduct("mini", { pkr: 143000 }), id: "44444444-4444-4444-8444-444444444444" };
  assert.equal(matchBoostOffers([a, b], {}).mini, undefined, "ambiguous catalog match");
});

test("r142 webhook list minor: USD pinned, non-USD catalog/subtotal, KWD rejected", () => {
  assert.equal(boostListMinor("mini", "usd", 500, null), 500);
  assert.equal(boostListMinor("mini", "usd", 999999, null), 500, "USD never trusts subtotal");
  assert.equal(boostListMinor("standard", "pkr", 285000, { pkr: 285000 }), 285000);
  assert.equal(boostListMinor("power", "eur", 2418, null), 2418, "subtotal + DB snapshot compare");
  assert.equal(boostListMinor("mini", "kwd", 1562, { kwd: 1562 }), null);
  assert.equal(boostListMinor("mini", "xxx", 500, null), null);
  assert.equal(boostListMinor("mini", "pkr", 0, null), null);
  assert.equal(boostListMinor("nope", "pkr", 143000, null), null);
});

test("r142 converter clarity: reference-only subline x3, approx result, meta truth", () => {
  for (const file of ["index.html", "pricing.html", "checkout.html"]) {
    const html = read(file);
    assert.ok(html.includes("Reference only — converts at today's daily exchange rate. This is not a plan price"),
      file + " converter subline");
    assert.ok(html.includes("Currency Converter"), file + " heading kept for Rapid");
    assert.ok(html.includes("Yazman, Punjab, Pakistan"), file + " footer exact");
  }
  const js = read("currency.js");
  assert.ok(js.includes("Daily-rate reference estimate"), "meta reference wording");
  assert.ok(js.includes("not the plan price"), "meta not-plan-price");
  assert.ok(!js.includes("Estimate only — checkout confirms the exact charge."),
    "old always-estimate meta tail gone");
  assert.ok(js.includes("from === to ? ' = '"), "same-currency identity kept exact");
  assert.ok(js.includes("Exact ' + selected + ' charges could not be confirmed"),
    "fallback never labels fixed price an estimate");
  assert.ok(js.includes("KWD is display-only"), "KWD honest disclosure kept");
});

test("r142 Boost copy: exact fixed price, no USD-only claim, Free zero hook", () => {
  for (const file of ["index.html", "pricing.html"]) {
    const html = read(file);
    assert.ok(html.includes("Boost is charged at the exact fixed price in your selected currency"), file);
    assert.ok(!html.includes("Boost is charged in USD —"), file + " stale USD-only copy gone");
    assert.ok(!html.includes("charged in USD $5\""), file + " stale aria USD claim gone");
    assert.ok(html.includes("data-free-price"), file + " Free selected-currency zero");
    assert.ok(html.includes("r172-20270101"), file + " asset version");
  }
  const checkout = read("checkout.js");
  assert.ok(checkout.includes("boostCharge?.estimateOnly"), "compare line estimate only when declared");
  assert.ok(!checkout.includes("charged in USD $5) vs. Lite"), "compare line no hard USD claim");
});

test("r142 migration #41: currency columns, allowlist, KWD excluded, ledger", () => {
  const sql = read("supabase/migrations/20261231000100_boost_multi_currency.sql");
  assert.match(sql, /polar_boost_checkouts[\s\S]*add column if not exists currency/);
  assert.match(sql, /polar_orders[\s\S]*add column if not exists currency/);
  assert.match(sql, /polar_boost_checkouts_pack_check/);
  assert.ok(!/'kwd'/.test(sql.split("jevexa_polar(p jsonb)")[0]), "KWD not chargeable in DB allowlist");
  assert.match(sql, /20261231000100/);
  const readme = read("supabase/migrations/README.md");
  assert.match(readme, /\| 41 \| `20261231000100`/);
  assert.match(readme, /20261231000100_boost_multi_currency\.rollback\.sql/);
});

test("r142 i18n: converter keys present x7, dictionary parity 1904", () => {
  const files = ["i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-ar.js",
    "i18n-es.js", "i18n-fr.js", "i18n-de.js"];
  // Count actual unique dictionary keys (same method as the r132 parity
  // test): a raw /^ "/ line count also counts duplicate key lines that
  // later round blocks re-declare, so it is not the dictionary size.
  const keySets = files.map((file) => {
    const src = read(file);
    assert.ok(src.includes('"Currency Converter"'), file);
    assert.ok(src.includes('"Prices in {code} are exact fixed charges'), file);
    assert.ok(src.includes('"KWD is display-only'), file);
    const keys = [...src.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((m) => m[1]);
    return new Set(keys);
  });
  for (const [i, s] of keySets.entries()) assert.equal(s.size, 1904, files[i] + " parity");
  const [first, ...rest] = keySets;
  for (const s of rest) for (const k of first) assert.ok(s.has(k), k);
});

test("r142 audit fix: checkout fallback shows USD truth, never stuck skeleton", () => {
  const js = read("checkout.js");
  assert.match(js, /chargeQuote\.status === 'fallback'/);
  assert.match(js, /never a stuck skeleton/);
  const cur = read("currency.js");
  assert.ok(!cur.includes("state.paymentSupported.indexOf(selected)"),
    "honesty fallback not gated on rates payload");
});
