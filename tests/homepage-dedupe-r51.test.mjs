import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const flagship = readFileSync(new URL("../flagship-anim.css", import.meta.url), "utf8");

test("V16 hero panel is a live workspace demo, chips are the 10 services", () => {
  // V16 (owner approved) replaced the wallet visual: panel + wallet chip,
  // service chips are the demo selector (not duplicate tool-name pills).
  assert.match(index, /class="jv16-panel" id="jv16Panel"/);
  assert.match(index, /id="jv16Wallet">100<\/b> credits/);
  assert.equal((index.match(/data-jv16-svc=/g) || []).length, 10, "10 service chips");
  assert.ok(!index.includes("jv-wallet-plans"), "plan boxes removed from hero (detail lives in Pricing)");
  assert.ok(!index.includes("flagship-preview"), "old wallet preview gone");
  assert.ok(!index.includes("jv-tool-marquee"), "tool-name marquee removed");
  assert.match(flagship, /@keyframes jv16Wave/);
  assert.match(flagship, /prefers-reduced-motion:reduce\)\{\.jv16-chip[\s\S]*?animation:none!important\}/);
});

test("repeated hero claims appear once in their best place", () => {
  const hero = index.slice(index.indexOf('id="home"'), index.indexOf('id="features"'));
  // V16 hero says it once as the chip label, not the old badge.
  assert.equal((hero.match(/OUR 10 SERVICES/g) || []).length, 1, "10-services claim once in hero");
  assert.equal((hero.match(/data-jv16-svc=/g) || []).length, 10, "10 chips in hero");
  assert.ok(!hero.includes("100 Free Credits"), "telemetry no longer repeats credits claim");
  assert.ok(!index.includes("10 AI TOOLS • 6 GUEST OPEN"), "launcher pill deduped");
  assert.ok(index.includes("r183-20270102"));
});
