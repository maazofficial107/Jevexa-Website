import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const credits = read("credits.js"), script = read("script.js");
const chatCss = read("chat-flagship.css"), i18n = read("i18n.js");
const build = read("scripts/build-assets.mjs");

// r135-1: reopening chat Settings kept the nav scrolled to the bottom
// while General was selected off-screen (short viewport, reproduced 2x).
test("r135: settings reopen resets nav/body scroll, selected tab kept visible", () => {
  assert.match(credits, /settingsNav\.scrollTop = 0; settingsNav\.scrollLeft = 0;/);
  assert.match(credits, /settingsBody\.scrollTop = 0;/);
  assert.match(credits, /nav\.scrollHeight > nav\.clientHeight/);
  assert.match(credits, /nav\.scrollWidth > nav\.clientWidth/);
});

// r135-2: panel text half-clipped at the bottom edge on short viewports.
test("r135: settings body scroll-end padding + short-height compaction", () => {
  assert.match(chatCss, /\.chat-custom-body\{padding-bottom:32px;scroll-padding-bottom:24px\}/);
  assert.match(chatCss, /@media \(max-height:560px\)/);
});

// r135-3: search labels sliced mid-word ("histo") + dangling separator.
test("r135: search labels truncate at word boundary, two-span result rows", () => {
  assert.doesNotMatch(credits, /\.slice\(0, 90\)/);
  assert.match(credits, /replace\(\/\\s\+\\S\*\$\/, ''\) \+ '…'/);
  assert.match(credits, /chat-settings-search-main/);
  assert.match(credits, /chat-settings-search-where/);
  assert.match(chatCss, /\.chat-settings-search-main\{[^}]*text-overflow:ellipsis/);
});

// r135-4: Escape in search cleared nothing (only closed results).
test("r135: first Escape clears search query, empty query closes Settings", () => {
  const guest = credits.slice(credits.indexOf("r135: first Escape clears"));
  assert.match(guest.slice(0, 400), /input\.value = ''; closeResults\(\); input\.focus/);
  const signed = script.slice(script.indexOf("r135: match chat Settings"));
  assert.match(signed.slice(0, 500), /searchInput\.value = '';/);
  assert.match(signed.slice(0, 500), /searchInput\.focus\(\{ preventScroll: true \}\)/);
});

// r135-5: Urdu/Roman Urdu English leftovers.
test("r135: i18n leftovers translated, textarea own attrs translated", () => {
  assert.match(i18n, /el === node && \(el\.tagName === "TEXTAREA"/);
  assert.match(i18n, /el\.closest\(HARD_SKIP_SELECTOR\)/);
  const roman = read("i18n-roman-urdu.js"), urdu = read("i18n-urdu.js");
  assert.match(roman, /"Instant": "Fori"/);
  assert.match(roman, /"Research": "Tehqeeq"/);
  assert.match(roman, /"Search settings": "Tarteebaat search karen"/);
  for (const key of ["View all conversations", "Open Settings", "Open Chat Settings",
    "Message Jevexa AI", "Ask JEVEXA", "Reasoning · Instant", "Research Hub"]) {
    assert.ok(roman.includes(`"${key}":`), `roman missing ${key}`);
    assert.ok(urdu.includes(`"${key}":`), `urdu missing ${key}`);
  }
  // Thinking Effort exact English subtitles untouched in source HTML.
  const html = read("index.html");
  for (const sub of ["Ultra-Fast Responses", "Efficient Reasoning", "Balanced Performance",
    "Advanced Reasoning", "Longest Reasoning"]) assert.ok(html.includes(sub), sub);
});

test("r135 signed-in: username hint under input, not label column", () => {
  assert.match(script, /\.jvp-edit-form label>small\{grid-column:2/);
  assert.match(script, /\.jvp-edit-form label>small\{grid-column:1\}/);
});

test("r135: asset version bumped", () => {
  assert.match(build, /ASSET_VERSION = "r175-20270102"/);
});

test("r135 signed-in audit: Light inputs readable, search hidden-safe, failure guards", () => {
  assert.match(script, /data-jevexa-theme="light"\] #settingsPanel\.flagship-settings input:not\(\[type=checkbox\]\)[^}]*background:#FFFFFF!important/);
  assert.match(script, /jv-wallet-card p strong[^}]*color:#171717/);
  assert.match(script, /searchResults\.innerHTML = ''; \}/);
  assert.match(script, /event\.key === 'Enter' && !searchResults\.hidden/);
  assert.match(script, /Promise\.resolve\(\)\.then\(\(\) => supabaseClient\?\.auth\?\.getSession/);
  assert.match(script, /catch \(err\) \{ error = err; \}/);
  assert.match(script, /placeholder="Choose a username"/);
  assert.doesNotMatch(script, /e\.g\. maaz_07/);
});
