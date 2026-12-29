// Regression tests for the 2026-12-29 Settings + Chatbot repair round.
// Scope: Settings and Chatbot only. Search limits/caps/UI, pricing and
// credits must remain untouched (asserted at the end).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sanitizeSessionMessages } from "../worker.js";

const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const credits = fs.readFileSync(path.join(root, "credits.js"), "utf8");
const script = fs.readFileSync(path.join(root, "script.js"), "utf8");
const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
const worker = fs.readFileSync(path.join(root, "worker.js"), "utf8");

test("C1: edit/regenerate truncate only after send acceptance", () => {
  assert.match(credits, /async function handleSend\(options = \{\}\)/);
  assert.match(credits, /if \(typeof options\.onAccepted === 'function'\) options\.onAccepted\(\);/);
  // onAccepted fires after the synchronous guards (offline/guest gates)
  const guardIdx = credits.indexOf("You have used all 3 free guest chat tries");
  const acceptIdx = credits.indexOf("options.onAccepted()");
  assert.ok(guardIdx > 0 && acceptIdx > guardIdx, "acceptance after guards");
  // No splice-before-send remains in edit/regenerate paths
  assert.doesNotMatch(credits, /conversation\.splice\(index\);\s*\n\s*messages\?\.querySelectorAll[\s\S]{0,300}persistConversation\(historyUserId\);\s*\n\s*if \(input\) input\.value = editedText;/);
  assert.match(credits, /handleSend\(\{\s*\n\s*onAccepted: \(\) => \{\s*\n\s*conversation\.splice\(index\);/);
  assert.match(credits, /handleSend\(\{\s*\n\s*onAccepted: \(\) => \{\s*\n\s*conversation\.splice\(userIndex\);/);
});

test("C3: session PUT cannot forge Verified sources/search state", () => {
  const out = sanitizeSessionMessages([
    { role: "user", text: "hi" },
    { role: "assistant", text: "answer", meta: {
      sources: [{ title: "Fake", url: "https://example.com" }],
      searchStatus: { state: "grounded" },
      webSearch: true, webSearchSurcharge: 6, creditsUsed: 1.5
    } }
  ], "user-1");
  assert.equal(out[1].meta.sources, undefined);
  assert.equal(out[1].meta.searchStatus, undefined);
  assert.equal(out[1].meta.webSearch, undefined);
  assert.equal(out[1].meta.webSearchSurcharge, undefined);
  assert.equal(out[1].meta.creditsUsed, 1.5);
});

test("C4: share payload contains no title/prompt and honest toast", () => {
  assert.doesNotMatch(credits, /userPrompt\.slice\(0, 150\)/);
  assert.doesNotMatch(credits, /Chat link copied/);
  assert.match(credits, /Chatbot link copied to clipboard/);
});

test("C5: markdown placeholders use a per-render nonce", () => {
  assert.match(credits, /const phNonce = Math\.random\(\)\.toString\(36\)\.slice\(2, 10\);/);
  assert.match(credits, /@@JEVEXA_CODE_BLOCK_\$\{phNonce\}_\$\{index\}@@/);
  assert.match(credits, /@@JEVEXA_MATH_\$\{phNonce\}_\$\{idx\}@@/);
});

test("C7: composer capped at the server 12,000-char limit with client guard", () => {
  assert.match(index, /id="chatInput" rows="1" maxlength="12000"/);
  assert.match(credits, /if \(text\.length > 12000\)/);
});

test("C9: rename input maxLength matches server title slice(0, 48)", () => {
  assert.match(credits, /input\.maxLength = 48;/);
  assert.doesNotMatch(credits, /input\.maxLength = 60;/);
});

test("S4: Settings thinking select carries exact Thinking Effort subtitles", () => {
  for (const s of [
    "Instant — Ultra-Fast Responses", "Low — Efficient Reasoning",
    "Medium — Balanced Performance", "High — Advanced Reasoning",
    "Maximum — Extended Reasoning"
  ]) assert.ok(index.includes(s), s);
});

test("S6: memory add rejects over-cap text instead of silent truncation", () => {
  assert.match(credits, /if \(text\.length > limits\.maxMemoryChars\)/);
  assert.match(index, /id="chatNewMemoryInput"[^>]*maxlength="1200"/);
});

test("S7: profile language save updates personalization copy + timestamp", () => {
  assert.match(script, /personalization: \{ \.\.\.\(freshMeta\.personalization/);
  assert.match(script, /personalization_updated_at: profileSavedAt/);
});

test("S8: notification prefs — account copy wins over stale local", () => {
  assert.match(script, /const on = typeof accountPrefs\[key\] === 'boolean' \? accountPrefs\[key\]/);
  assert.match(script, /prefs\[key\] = typeof accountPrefs\[key\] === 'boolean' \? accountPrefs\[key\]/);
});

test("S12: imported settings enum fields are validated", () => {
  assert.match(credits, /const ENUM_SETTINGS = \{/);
  assert.match(credits, /if \(ENUM_SETTINGS\[k\] && !ENUM_SETTINGS\[k\]\.includes\(parsed\.settings\[k\]\)\) return;/);
});

test("Scope guard: pricing/credits/search charge unchanged in worker", () => {
  // Search surcharge logic untouched by this round (owner: do not change)
  assert.match(worker, /webSearchSurcharge/);
  for (const s of ["1,000", "3,500", "7,500", "15,000"]) assert.ok(index.includes(s) || script.includes(s), s);
});

test("S1: Account Settings strings present in all 7 dictionaries (parity)", () => {
  const files = ["i18n-roman-urdu.js","i18n-urdu.js","i18n-hindi.js","i18n-es.js","i18n-fr.js","i18n-de.js","i18n-ar.js"];
  const counts = files.map(f => {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    for (const s of ["Discard unsaved changes?", "Upgrade to Lite — $5/mo", "{plan} plan"])
      assert.ok(src.includes(JSON.stringify(s)), `${f} missing ${s}`);
    return (src.match(/^\s*"/gm) || []).length;
  });
  assert.ok(counts.every(c => c === counts[0]), `dictionary key counts differ: ${counts}`);
  assert.ok(counts[0] >= 1165, `expected >=1165 keys, got ${counts[0]}`);
});
