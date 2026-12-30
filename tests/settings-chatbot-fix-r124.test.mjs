import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const index = read("index.html");
const worker = read("worker.js");
const credits = read("credits.js");
const platformConfig = read("platform-config.mjs");

// r124 root cause: the only i18n engine <script> sat inside the pricing
// section, which worker tool-route slimming strips — so on
// /tools/ai-chatbot window.JEVEXA_I18N never existed, every language
// guard no-opped, stored Roman Urdu rendered site-wide while chat
// Settings displayed Auto, and explicit Auto/English never cleared it.
test("r124: i18n engine script is outside the pricing section tool routes strip", () => {
  const pricingStart = index.indexOf('id="pricing"');
  const i18nTag = index.indexOf("/assets/js/i18n.min.js");
  assert.ok(pricingStart > -1 && i18nTag > -1);
  // The pricing section ends at its first closing </section> after the
  // boost packs; the i18n tag must not live between start and that close.
  const pricingEnd = index.indexOf("</section>", pricingStart);
  assert.ok(i18nTag < pricingStart || i18nTag > pricingEnd,
    "i18n script must not be inside the pricing section");
  // Exactly one i18n engine tag, versioned with the current asset.
  assert.equal(index.split("/assets/js/i18n.min.js").length - 1, 1);
  assert.match(index, /i18n\.min\.js\?v=r135-20261230/);
});

test("r124: worker re-injects i18n engine on tool routes if slimming stripped it", () => {
  assert.match(worker, /includes\("\/assets\/js\/i18n\.min\.js"\)/);
  assert.match(worker, /i18n\.min\.js\?v=r135-20261230/);
});

test("r124: chat language truth does not depend on i18n engine loading", () => {
  // Direct device-key read/write helpers exist and are used on select,
  // cancel-restore, load adoption and settings-open adoption.
  assert.match(credits, /function storedLanguageChoice\(\)/);
  assert.match(credits, /function persistLanguageChoice\(code\)/);
  assert.match(credits, /localStorage\.setItem\('jevexa_language', value\)/);
  assert.match(credits, /localStorage\.setItem\('jevexa_language_guest', value\)/);
  assert.match(credits, /localStorage\.setItem\('jevexa_language_updated_at'/);
  assert.match(credits, /persistLanguageChoice\(chatCustomSettings\.language\)/);
  assert.match(credits, /persistLanguageChoice\(chatCustomSettings\.language \|\| 'auto'\)/);
  assert.equal(credits.split("adoptStoredLanguage();").length - 1, 2);
  // Explicit Auto/English go through the same persist path (clearing).
  assert.match(credits, /LANGUAGE_CODES = \['auto','en','roman_urdu','urdu'/);
});

// Thinking Effort: owner exact spec, no per-level credit multipliers.
// Live r122 read showed alternate labels/multipliers that exist nowhere
// in this tree — lock them out so stale/diverged assets are caught.
test("r124: thinking exact subtitles, no alternate labels or multipliers", () => {
  for (const s of ["Instant — Ultra-Fast Responses", "Low — Efficient Reasoning",
    "Medium — Balanced Performance", "High — Advanced Reasoning",
    "Maximum — Extended Reasoning"]) {
    assert.ok(index.includes(s), `settings select missing ${s}`);
  }
  const thinkingBlock = index.slice(index.indexOf('id="chatThinkingOptions"'),
    index.indexOf('id="chatThinkingOptions"') + 4000);
  assert.doesNotMatch(thinkingBlock, /Extra High|extra_high|Fast answers|Light reasoning|1\.2x|1\.5x|2x|3x/);
  assert.doesNotMatch(platformConfig, /Extra High|extra_high|Fast answers/);
  assert.match(platformConfig, /reasoningMultiplier: null/);
});

test("r124: dist parity — built index carries i18n tag + exact thinking subtitles", () => {
  const dist = read("dist/index.html");
  assert.match(dist, /i18n\.min\.js\?v=r135-20261230/);
  for (const s of ["Ultra-Fast Responses", "Efficient Reasoning",
    "Balanced Performance", "Advanced Reasoning", "Extended Reasoning"]) {
    assert.ok(dist.includes(s), `dist missing ${s}`);
  }
  assert.doesNotMatch(dist, /Extra High/);
});

