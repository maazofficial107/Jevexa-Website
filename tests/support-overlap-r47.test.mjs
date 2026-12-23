import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const flagship = readFileSync(new URL("../flagship.css", import.meta.url), "utf8");
const build = readFileSync(new URL("../scripts/build-assets.mjs", import.meta.url), "utf8");

test("hero telemetry strip reserves room for the fixed Support pill", () => {
  assert.match(flagship, /\.hero-stage-telemetry \{\s*transform: translateX\(calc\(-50% - 86px\)\);\s*max-width: calc\(100% - 184px\);/);
  assert.match(flagship, /@media \(max-width: 768px\) \{\s*\.hero-stage-telemetry \{\s*left: 12px;/);
  assert.match(flagship, /@media \(max-width: 480px\) \{[^}]*\.hero-stage-telemetry \{ max-width: calc\(100% - 76px\); \}/s);
});

test("asset version bumped to r48", () => {
  assert.match(build, /ASSET_VERSION = "r48-20261223"/);
});

test("pricing popular card has no rotating sweep over text", () => {
  const anim = readFileSync(new URL("../flagship-anim.css", import.meta.url), "utf8");
  const rule = anim.match(/\.price-card\.popular::before\{[^}]*\}/)[0];
  assert.doesNotMatch(rule, /conic-gradient|jvBeam|width:170%/);
  assert.match(rule, /inset:0/);
  assert.match(rule, /mask-composite:exclude/);
  assert.match(anim, /\.price-card\{[^}]*overflow:hidden/);
  assert.match(anim, /\.tool-launcher-card\{[^}]*overflow:hidden/);
});

test("social pill brand hover flagship, touch and reduced-motion safe", () => {
  assert.match(flagship, /data-brand="instagram"\]:hover \{[^}]*#D62976/);
  assert.match(flagship, /data-brand="tiktok"\]:hover \{[^}]*#25F4EE[^}]*#FE2C55/);
  assert.match(flagship, /jvSocialDotPulse/);
  assert.match(flagship, /jvSocialBorderSheen/);
  assert.match(flagship, /@media \(hover: none\)/);
  assert.match(flagship, /prefers-reduced-motion: reduce\) \{\s*\.social-handle-dot/);
});
