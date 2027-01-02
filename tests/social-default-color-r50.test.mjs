import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const flagship = readFileSync(new URL("../flagship.css", import.meta.url), "utf8");
test("social icons are brand-coloured by default, hover animates", () => {
  for (const [brand, color] of [["youtube","#CC0000"],["facebook","#0F5FCC"],["instagram","#D62976"],["tiktok","#25F4EE"],["x","#000"]]) {
    // default (non-hover) rule carries the brand colour
    assert.match(flagship, new RegExp(`\\.footer-bottom \\.social-profile\\[data-brand="${brand}"\\]\\{[^}]*${color}`));
  }
  assert.match(flagship, /@keyframes jvSocialPop/);
  assert.match(flagship, /@keyframes jvSocialShine/);
  assert.match(flagship, /\.social-profile:hover[^{]*\{animation:jvSocialPop/);
  assert.match(flagship, /\.social-profile:hover::before[^{]*\{animation:jvSocialShine/);
  assert.match(flagship, /prefers-reduced-motion:reduce\)\{\s*\.footer-bottom \.social-profile:hover/);
  assert.match(flagship, /r181-20270102|r50:/);
});
