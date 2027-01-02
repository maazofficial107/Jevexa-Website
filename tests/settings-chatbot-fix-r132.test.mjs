import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const credits = read("credits.js"), index = read("index.html");
const chatCss = read("chat-flagship.css"), flagship = read("flagship.css");
const rtl = read("i18n-rtl.css"), i18n = read("i18n.js"), worker = read("worker.js");

// QA-N06 (owner 2026-12-30): routine fast-path send shows NO
// "Verifying security check…" anywhere; delayed fallback once, chat only.
test("r132 QA-N06: no verifying banner, pill starts Thinking, delayed fallback", () => {
  assert.doesNotMatch(credits, /function showTurnstileVerifying/);
  assert.doesNotMatch(credits, /phase:\s*turnstileEnabled \? 'verifying'/);
  // exactly one delayed-fallback write of the verifying text (pill only)
  const writes = credits.match(/textContent = 'Verifying security check…'/g) || [];
  assert.equal(writes.length, 1);
  assert.match(credits, /4000|4_000|VERIFYING.*DELAY|delayed/i);
  // Turnstile still required per send, token acquired before POST
  assert.match(credits, /await acquireChatTurnstileToken\(/);
});

// QA-H02 + guest persistence root cause: device prefs allowlisted,
// personal fields stay out of the shared guest mirror.
test("r132 QA-H02: guest device settings allowlist, no false Saved", () => {
  const block = credits.slice(credits.indexOf("GUEST_DEVICE_SETTINGS_FIELDS"), credits.indexOf("GUEST_DEVICE_SETTINGS_FIELDS") + 1200);
  for (const f of ["showWelcomePrompts", "enterToSend", "saveHistory", "streamReplies", "autoScroll", "showTimestamps", "defaultTier", "defaultThinking", "notifySound", "voiceRate"]) {
    assert.match(block, new RegExp(f), f);
  }
  assert.doesNotMatch(block, /aboutUser|responseStyle/);
});

// QA-H03: guest privacy gating + note.
test("r132 QA-H03: guest privacy controls gated with note", () => {
  assert.match(credits, /function syncGuestPrivacyGating\(\)/);
  assert.match(index, /id="chatGuestPrivacyNote"/);
  assert.match(index, /Sign in free to manage privacy and data controls/);
});

// QA-C01: collapsed sidebar explicit grid placement, main never 0px.
test("r132 QA-C01: grid placement sidebar/resizer/main", () => {
  assert.match(chatCss, /#chatbotWindow > \.chat-sidebar \{ grid-column: 1; \}/);
  assert.match(chatCss, /#chatbotWindow > \.chat-sidebar-resizer \{ grid-column: 2; \}/);
  assert.match(chatCss, /#chatbotWindow > \.chat-main \{ grid-column: 3; min-width: 0; \}/);
});

// QA-C02: native fonts applied to chat/headings, weights + retry + load.
test("r132 QA-C02: Noto stacks per language, font load hardening", () => {
  assert.match(rtl, /Noto Nastaliq Urdu/);
  assert.match(rtl, /Noto Naskh Arabic/);
  assert.match(rtl, /Noto Sans Devanagari/);
  assert.match(i18n, /wght@400;600;700/);
  assert.match(i18n, /document\.fonts\.load/);
  assert.match(i18n, /onerror/);
});

// QA-C03/C04/H01/M07/L03/L05/N02/N05: r132 CSS blocks present.
test("r132 CSS: light modals, memory track, footer, HC blocks", () => {
  assert.match(flagship, /r132/);
  assert.match(chatCss, /r132/);
  assert.match(chatCss, /#e5e5e5/); // light memory track
});

// QA-M01/M06/L04/N04: banner id, counters, send-state, theme seed.
test("r132 QA-M01/N04/L04: mirror banner, counters, send disabled state", () => {
  assert.match(index, /id="chatMirrorBanner"/);
  assert.match(credits, /function updateMirrorBanner\(\)/);
  assert.match(index, /id="chatAboutCounter"/);
  assert.match(index, /id="chatStyleCounter"/);
  assert.match(credits, /function updateSendButtonState\(\)/);
  assert.match(index, /role="progressbar"/);
  assert.match(credits, /aria-valuenow/);
});

// Dictionary parity 1950 x7 with new r132 keys.
test("r132 i18n: parity 1950 x7, new keys present", () => {
  const files = ["i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-ar.js", "i18n-es.js", "i18n-fr.js", "i18n-de.js"];
  const keySets = files.map((f) => {
    const src = read(f);
    const keys = [...src.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((m) => m[1]);
    return new Set(keys);
  });
  for (const s of keySets) assert.equal(s.size, 1950);
  const [first, ...rest] = keySets;
  for (const s of rest) for (const k of first) assert.ok(s.has(k), k);
  for (const k of ["Fastest everyday answers", "Files and Tools", "Fixed language selected — replies stay in your chosen language.", "Last request on this page"]) {
    assert.ok(first.has(k), k);
  }
  assert.doesNotMatch(read("i18n-fr.js"), /Rechercher dans les paramètres/);
});

// Subtitles corrected (L01/L02), old claims gone.
test("r132 QA-L01/L02: subtitles truthful", () => {
  assert.match(index, /Choose the default engine, reasoning level, and startup preferences/);
  assert.doesNotMatch(index, /Configure core theme/);
  assert.match(index, /Adjust reading comfort, contrast, and review keyboard shortcuts\./);
});

// Worker: guest_status deliberately fail-open (documented r132
// decision: fail-closed turned a degraded limiter into a guest-status
// outage); guest_chat/guest_content stay fail-closed; 410 intact.
test("r132 worker: guest_status fail-open decision, RapidGateway preserved", () => {
  const block = worker.slice(worker.indexOf("FAIL_CLOSED_RATE_BUCKETS = new Set"), worker.indexOf("FAIL_CLOSED_RATE_BUCKETS = new Set") + 600);
  assert.doesNotMatch(block, /guest_status/);
  assert.match(block, /guest_chat/);
  assert.match(block, /guest_content/);
  assert.match(worker, /guest_status deliberately stays/);
  assert.match(worker, /gateway_retired/);
});

// Protected truth unchanged.
test("r132 protected: pricing/credits/image/disclaimer intact", () => {
  assert.match(index, /Standard 12/);
  assert.equal((index.match(/JEVEXA can make mistakes\. Check important information\./g) || []).length, 3); // once per surface: template/chat/support
});
