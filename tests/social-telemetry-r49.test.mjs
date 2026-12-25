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
  assert.match(flagship, /\.hero-stage-telemetry\{[^}]*width:max-content[^}]*flex-wrap:wrap[^}]*white-space:normal[^}]*overflow:visible/);
  assert.match(flagship, /\.hero-stage-telemetry \.telemetry-item\{white-space:nowrap/);
  assert.match(index, /JEVEXA AI Studio[\s\S]*Live Tools[\s\S]*Secure Checkout/);
});
