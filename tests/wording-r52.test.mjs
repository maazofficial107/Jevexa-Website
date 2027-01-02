import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
test("V16 hero has no duplicate plan boxes, one clear price line", () => {
  const index = read("index.html");
  assert.ok(!index.includes("jv-wallet-plans"));
  // V16 lede carries the entry price once; plan detail lives on /pricing.
  assert.match(index, /upgrade from just <strong>[\s\S]*?data-charge-plan="lite"[\s\S]*?\$5<\/span>\/month<\/strong>/);
  assert.match(index, /id="jv16Wallet">100<\/b> credits/);
});
test("marketing surfaces carry JEVEXA branding, no Polar promotion (pricing disclosure only)", () => {
  for (const f of ["index.html","about.html","contact.html","blog/understanding-jevexa-credits.html"]) {
    const html = read(f).replace(/paymentProviders\?\.polar/g, "");
    assert.doesNotMatch(html, /Polar/, `${f} still promotes Polar`);
  }
  // V16 hero dropped the telemetry strip; trust strip carries the claims.
  assert.match(read("index.html"), /flagship-trust-strip[\s\S]*Transparent Credit Metering[\s\S]*Guest-Open Live Demos/);
  // r53: honest point-of-sale disclosure on pricing (not promotion)
  assert.match(read("pricing.html"), /redirected to Polar, our Merchant of Record, to pay — your receipt may show Polar/);
});
test("processor disclosure kept where legally necessary", () => {
  for (const f of ["checkout.html","terms.html","refund-policy.html","privacy-policy.html","service-delivery-policy.html"])
    assert.match(read(f), /Polar/, `${f} must disclose payment processor`);
});
