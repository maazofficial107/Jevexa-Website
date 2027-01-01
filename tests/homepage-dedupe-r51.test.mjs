import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const flagship = readFileSync(new URL("../flagship-anim.css", import.meta.url), "utf8");

test("hero panel is a credit wallet visual, not duplicate tool-name pills", () => {
  assert.match(index, /class="flagship-preview glass jv-wallet"/);
  assert.match(index, /jv-wallet-ring-num">1</); // r71: 100-credit claim only in hero CTA
  assert.ok(!index.includes("jv-wallet-plans"), "plan boxes removed from hero (detail lives in Pricing)");
  assert.match(index, /Paid plans go up to <strong>15,000 credits\/month<\/strong>/);
  assert.ok(!index.includes("flagship-preview-links"), "tool-name pills removed");
  assert.ok(!index.includes("jv-tool-marquee"), "tool-name marquee removed");
  assert.match(flagship, /@keyframes jvWalletSpin/);
  assert.match(flagship, /prefers-reduced-motion:reduce\)\{\.jv-wallet-ring::before\{animation:none\}\}/);
});

test("repeated hero claims appear once in their best place", () => {
  const hero = index.slice(index.indexOf('id="home"'), index.indexOf('id="features"'));
  assert.equal((hero.match(/10 AI Tools/g) || []).length, 1, "10 AI Tools once in hero (badge)");
  assert.ok(!hero.includes("100 Free Credits"), "telemetry no longer repeats credits claim");
  assert.ok(!index.includes("10 AI TOOLS • 6 GUEST OPEN"), "launcher pill deduped");
  assert.ok(index.includes("r165-20270101"));
});
