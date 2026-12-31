import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const credits = read("credits.js");
const html = read("index.html");
const css = read("chat-flagship.css");
const r125 = css.slice(css.indexOf("r125 screenshot fix"));

test("r125/r132 send phase: pill starts Thinking, verifying only after 4s, generating only after ack", () => {
  // QA-N06 (owner-strengthened): fast path shows NO verifying text and
  // no composer banner; only a token wait past ~4s switches the single
  // chat pill to Verifying once.
  assert.match(credits, /showTyping\(\{ skipScroll: true, phase: 'thinking' \}\)/);
  assert.doesNotMatch(credits, /phase: window\.JEVEXA_SUPABASE_CONFIG\?\.turnstileEnabled === true \? 'verifying'/);
  assert.doesNotMatch(credits, /function showTurnstileVerifying/);
  assert.match(credits, /TURNSTILE_VERIFYING_PILL_DELAY_MS = 4000/);
  assert.equal((credits.match(/textContent = 'Verifying security check…'/g) || []).length, 1,
    "exactly one delayed pill write of the verifying text");
  assert.match(credits, /typingEl\.dataset\.phase = 'verifying'/);
  // No 1200ms timer flipping to Generating regardless of progress.
  assert.doesNotMatch(credits, /setTimeout\(\(\) => \{\s*setPhase\(1\)/);
  // Dispatch ends verifying everywhere; ack is the only Generating claim.
  assert.match(credits, /typingEl\.dataset\.phase = 'thinking'/);
  assert.match(credits, /typingEl\.dataset\.phase = 'generating'/);
  assert.match(credits, /setLiveStatusText\('Generating response\.\.\.', 'fa-wand-magic-sparkles'\)/);
});

test("r125 model label carries multiplier", () => {
  assert.match(credits, /ENGINE_MULTIPLIERS = \{ lite: '1\.0x', pro: '2\.5x', max: '5\.0x', ultra: '8\.0x' \}/);
  assert.match(credits, /route\.textContent = \[getEngineLabelWithMultiplier\(meta\.tier\)/);
});

test("r125 send/stop are inline SVG, no invisible icon-font glyph", () => {
  assert.match(credits, /STOP_ICON_SVG/);
  assert.match(credits, /sendButton\.innerHTML = STOP_ICON_SVG/);
  assert.match(credits, /sendButton\.innerHTML = SEND_ICON_SVG/);
  assert.doesNotMatch(credits, /sendButton\.innerHTML = '<i class="fas fa-square"/);
  assert.doesNotMatch(credits, /sendButton\.innerHTML = '<i class="fas fa-paper-plane"/);
  assert.match(r125, /\.chat-send\.chat-stop-btn\{background:#ffffff!important;color:#171717!important\}/);
  assert.match(r125, /\[data-chat-theme="light"\] \.chat-send\.chat-stop-btn\{background:#171717!important;color:#ffffff!important\}/);
});

test("r125 footer: no draft estimate, stable disclaimer exactly once", () => {
  assert.doesNotMatch(html, /id="chatCreditEstimate"/);
  assert.doesNotMatch(credits, /Draft estimate/);
  assert.doesNotMatch(credits, /full reply est\./);
  const matches = html.match(/class="chat-disclaimer"/g) || [];
  assert.equal(matches.length, 1);
  assert.ok(html.includes('<p class="chat-disclaimer">JEVEXA can make mistakes. Check important information.</p>'));
});

test("r125 generating pill is calm neutral, no glow", () => {
  assert.match(r125, /\.live-status-bubble\{background:rgba\(255,255,255,\.05\)!important;background-image:none!important/);
  assert.match(r125, /box-shadow:none!important/);
});

test("r125 + menu Design 2: consistent tinted rows, single status pill", () => {
  assert.ok(r125.length > 0);
  assert.match(r125, /\.chat-plus-menu\{width:min\(380px,calc\(100vw - 24px\)\)!important/);
  assert.match(r125, /\.chat-plus-tile\{flex:0 0 42px;width:42px;height:42px;border-radius:13px/);
  for (const tint of ["is-violet", "is-blue", "is-teal", "is-amber"]) {
    assert.ok(r125.includes(".chat-plus-tile." + tint), tint + " tile tint");
  }
  assert.match(credits, /buildPlusRow\(attachButton, \{ tile: 'is-blue', title: 'Attach file', subtitle: 'Add a document to your message' \}\)/);
  assert.match(credits, /buildPlusRow\(toolBtn, \{ tile: 'is-amber', title: 'Tools', subtitle: 'Open all 10 AI tools'/);
  assert.ok(html.includes('chat-plus-tile is-violet'));
  assert.ok(html.includes('Standard 12 credits · Lite+ | Quality 45 · Pro+'));
  assert.ok(html.includes('<span class="chat-create-image-pill" aria-hidden="true">Coming soon</span>'));
  // Web search: +2 disclosure + quotas + Pro+ pill, no duplicate lock text
  assert.match(credits, /Current info from the web · \+2 credits per search query<small class="chat-plus-sub-line">Pro 15\/day · Max 50\/day · Ultra 150\/day<\/small>/);
  assert.match(credits, /<\/svg>Pro\+/);
  // No centred icon-over-text label span remains
  assert.doesNotMatch(credits, /chat-plus-label/);
});

test("r125 i18n parity: new strings in all 7 dictionaries", () => {
  const files = ["i18n-roman-urdu.js","i18n-urdu.js","i18n-hindi.js","i18n-es.js","i18n-fr.js","i18n-de.js","i18n-ar.js"];
  const keys = [
    "JEVEXA can make mistakes. Check important information.",
    "Standard 12 credits · Lite+ | Quality 45 · Pro+",
    "Coming soon", "Attach file", "Add a document to your message",
    "Current info from the web · +2 credits per search query",
    "Pro 15/day · Max 50/day · Ultra 150/day", "Open all 10 AI tools"
  ];
  for (const f of files) {
    const dict = read(f);
    for (const k of keys) assert.ok(dict.includes(JSON.stringify(k)), `${f} missing ${k}`);
  }
});

test("r125 asset version propagated", () => {
  assert.ok(html.includes("r152-20261231"));
  assert.doesNotMatch(html, /r123-20261230/);
});

test("r125 v3 credits: header remaining once minimal, used metadata exact, footer deduped", () => {
  const script = read("script.js");
  assert.ok(html.includes('id="chatWorkspaceCredits"'));
  assert.doesNotMatch(html.slice(html.indexOf('id="chatWorkspaceCredits"'), html.indexOf('id="chatWorkspaceCredits"')+600), /Credits Remaining/);
  assert.match(credits, /syncHeaderCredits/);
  assert.match(credits, /badge\.hidden = !signedIn/);
  assert.match(script, /credits remaining/);
  assert.match(credits, /chat-used-credits/);
  assert.match(credits, /exactUsed/); assert.doesNotMatch(credits, /Math\.max\(1, roundedUsed\)/);
  assert.match(credits, /credits used/);
  // Footer status no longer duplicates used/remaining
  assert.doesNotMatch(credits, /Used credit: \$\{effectiveUsed\}/);
  assert.match(r125, /\.workspace-credits-badge\{background:transparent!important;border:0!important/);
});
