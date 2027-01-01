// r137 live-check defect regressions (21:35 PKT browser check):
// 1. /pricing Annual toggle must switch (mouse + keyboard) and annual
//    headline prices must convert from the USD annual base.
// 2. Guest checkout heading icon must exist in the icon subset.
// 3. Long-code prices (UYU/PKR annual/JPY) must not clip: length tiers.
// Prices/credits unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const currencyJs = read("currency.js");
const flagship = read("flagship.css");
const pricing = read("pricing.html");
const checkout = read("checkout.html");
const icons = read("icons.css");

test("r137: delegated billing toggle is authoritative (mouse + keyboard)", () => {
  assert.match(currencyJs, /function applyBillingCycle\(cycle\)/);
  assert.match(currencyJs, /closest\('\.billing-btn\[data-billing\]'\)/);
  assert.match(currencyJs, /b\.setAttribute\('aria-pressed', String\(isActive\)\)/);
  assert.match(currencyJs, /addEventListener\('keydown'/);
  assert.match(currencyJs, /event\.key !== 'Enter'/);
  // Re-render after the page inline handler may rewrite USD text.
  assert.match(currencyJs, /setTimeout\(refreshPrices, 0\)/);
  assert.match(currencyJs, /protectedLabel === 'true'\) return;/);
  // Annual headline bases present for conversion.
  for (const [m, a] of [[5, 48], [15, 144], [29, 278], [49, 470]]) {
    assert.ok(pricing.includes(`data-price-usd-monthly="${m}" data-price-usd-annual="${a}"`), `${m}/${a}`);
  }
  assert.match(pricing, /data-billing="annual" aria-pressed="false"/);
});

test("r137: guest checkout icon exists in icon subset; no missing fa glyphs", () => {
  assert.match(checkout, /fa-circle-check[^>]*><\/i> Guest Checkout/);
  const defined = new Set([...icons.matchAll(/\.(fa-[a-z0-9-]+)/g)].map(m => m[1]));
  const root = new URL("../", import.meta.url);
  const files = readdirSync(root, { recursive: true })
    .filter(f => typeof f === "string" && !f.startsWith("dist") && !f.startsWith("node_modules"));
  for (const f of files) {
    if (!f.endsWith(".html") && !f.endsWith(".js")) continue;
    if (f.endsWith(".min.js")) continue;
    const src = read(f);
    for (const m of src.matchAll(/\bfa[srb]?\s+(fa-[a-z0-9-]+)/g)) {
      assert.ok(defined.has(m[1]), `${f} uses missing icon ${m[1]}`);
    }
  }
});

test("r137: long converted prices get length tiers and wrap, never clip", () => {
  assert.match(currencyJs, /setAttribute\('data-price-length', String\(price\.length\)\)/);
  for (const len of [10, 12, 14, 18]) {
    assert.ok(flagship.includes(`data-price-length="${len}"`), `tier ${len}`);
  }
  assert.match(flagship, /\.pricing-price,body \.price-amount\{flex-wrap:wrap/);
  // PKR always shows its code explicitly.
  assert.match(currencyJs, /code === 'PKR'[\s\S]{0,120}'PKR '/);
  // Honest loading state while rates load.
  assert.match(currencyJs, /currency-loading/);
  assert.match(flagship, /html\.currency-loading/);
});

test("r137: asset version bumped, prices unchanged", () => {
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r169-20270101"/);
  for (const p of ["$5", "$15", "$29", "$49", "$48", "$144", "$278", "$470"]) {
    assert.ok(pricing.includes(p), p);
  }
});
