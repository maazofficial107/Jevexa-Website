import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const credits = read("credits.js"), chatCss = read("chat-flagship.css");
const build = read("scripts/build-assets.mjs");

// r133-1: collapsed rail expand button (x66-102 @1280) overlapped the
// model pill (x76) in both themes. Pill shifts right only while
// minimized on desktop; expanded/mobile positions untouched.
test("r133: collapsed model pill clears expand button", () => {
  assert.match(chatCss, /@media \(min-width: 768px\) \{\s*#chatbotWindow\[data-sidebar-minimized="true"\] \.chat-model-top-btn \{ left: 56px; \}/);
});

// r133-2: Language banner title is written pre-translated via t(); a
// Roman Urdu -> Urdu switch left it Roman Urdu because nothing re-ran
// updateMirrorBanner on language change (r127 sidebar pattern).
test("r133: mirror banner re-renders on language change", () => {
  assert.match(credits, /__jevexaMirrorBannerBound/);
  const block = credits.slice(credits.indexOf("__jevexaMirrorBannerBound"), credits.indexOf("__jevexaMirrorBannerBound") + 400);
  assert.match(block, /jevexa-language-changed/);
  assert.match(block, /updateMirrorBanner\(\)/);
  // fixed/auto decision reads the live i18n preference, not stale settings
  assert.match(credits, /getPreference\(\)/);
  // dictionary values already correct in all 7 (parity stays 1315x7)
  assert.match(read("i18n-urdu.js"), /مقررہ زبان منتخب ہے/);
  assert.match(read("i18n-ar.js"), /تم اختيار لغة ثابتة/);
  assert.match(read("i18n-hindi.js"), /निश्चित भाषा चुनी गई है/);
});

// r133-3: plus-menu badges (Coming soon / Pro+) were vertically centred
// against the subtitle block and read as second-line. Rows top-align so
// tile, title and badge share the title line; badge never wraps.
test("r133: plus-menu badges align with title line, never wrap", () => {
  assert.match(chatCss, /\.chat-plus-menu :is\(\.chat-plus-row, #chatAttachButton, #chatWebSearchBtn, #chatToolButton\) \{\s*align-items: flex-start !important;/);
  assert.match(chatCss, /:is\(\.chat-create-image-pill, \.chat-web-search-pill\) \{\s*flex: 0 0 auto; white-space: nowrap; margin-top: 0;/);
});

// r133-4 (verify only): desktop Settings dialog is the approved centred
// modal (max 920px); mobile is full-screen. No change made.
test("r133: settings dialog desktop modal + mobile full-screen intact", () => {
  assert.match(chatCss, /max-width:min\(920px,calc\(100vw - 32px\)\)/);
  assert.match(chatCss, /width:100vw!important;max-width:100vw!important;/);
});

test("r133: asset version bumped", () => {
  assert.match(build, /ASSET_VERSION = "r168-20270101"/);
});
