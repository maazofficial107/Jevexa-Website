import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const flagship = readFileSync(new URL("../flagship.css", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
test("every social icon has explicit brand hover fill, glow and tooltip", () => {
  for (const [brand, color] of [["youtube","#FF0033"],["facebook","#1877F2"],["instagram","#D62976"],["tiktok","#25F4EE"],["x","#000"]]) {
    assert.match(flagship, new RegExp(`\\.footer-bottom \\.social-profile\\[data-brand="${brand}"\\]:hover[^}]*${color}`));
    assert.match(index, new RegExp(`data-brand="${brand}"`));
  }
  assert.match(flagship, /\.social-profile\[data-tooltip\]:hover::after/);
  assert.match(flagship, /@media\(hover:hover\) and \(pointer:fine\)\{\.footer-bottom \.social-profile:hover\{transform:translateY\(-5px\) scale\(1\.1\)\}\}/);
});
test("trust strip wraps instead of clipping and keeps all items", () => {
  // V16 hero dropped the telemetry strip; the flagship trust strip below
  // the hero is the wrapping strip now and must keep every item.
  const anim = readFileSync(new URL("../flagship-anim.css", import.meta.url), "utf8");
  assert.match(anim, /\.jv16-micro\{display:flex;gap:18px;flex-wrap:wrap/);
  assert.match(index, /flagship-trust-strip-list[\s\S]*Transparent Credit Metering[\s\S]*Built-In Guardrails[\s\S]*No Auto-Send Without Review[\s\S]*Guest-Open Live Demos[\s\S]*Failed runs cost 0 credits[\s\S]*7-day refund/);
});
