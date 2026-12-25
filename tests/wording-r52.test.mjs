import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
test("hero wallet has no duplicate plan boxes, one clear summary line", () => {
  const index = read("index.html");
  assert.ok(!index.includes("jv-wallet-plans"));
  assert.match(index, /Paid plans go up to <strong>15,000 credits\/month<\/strong>/);
  assert.match(index, /jv-wallet-ring-num">1</); // r71 dedupe: 100-credit claim lives in hero CTA
});
test("marketing surfaces carry JEVEXA branding, no Polar promotion (pricing disclosure only)", () => {
  for (const f of ["index.html","about.html","contact.html","blog/understanding-jevexa-credits.html"]) {
    const html = read(f).replace(/paymentProviders\?\.polar/g, "");
    assert.doesNotMatch(html, /Polar/, `${f} still promotes Polar`);
  }
  assert.match(read("index.html"), /JEVEXA AI Studio[\s\S]*Live Tools[\s\S]*Secure Checkout/);
  // r53: honest point-of-sale disclosure on pricing (not promotion)
  assert.match(read("pricing.html"), /redirected to Polar, our payment provider, to pay — your receipt may show Polar/);
});
test("processor disclosure kept where legally necessary", () => {
  for (const f of ["checkout.html","terms.html","refund-policy.html","privacy-policy.html","service-delivery-policy.html"])
    assert.match(read(f), /Polar/, `${f} must disclose payment processor`);
});
