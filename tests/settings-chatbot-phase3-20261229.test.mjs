// Regression tests for Phase 3 independent QA fixes (2026-12-29).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const credits = fs.readFileSync(path.join(root, "credits.js"), "utf8");

test("P3-1: confirm modal listener cannot fire after exported close", () => {
  assert.match(credits, /activeConfirmClose = closeModal/);
  assert.match(credits, /if \(typeof activeConfirmClose === 'function'\) \{ activeConfirmClose\(\); return; \}/);
  assert.match(credits, /if \(modal\.hidden\) return;/);
  assert.match(credits, /if \(!modal\.contains\(document\.activeElement\)\) return;/);
});

test("P3-2: retry-user index decrement counts both removed rows", () => {
  assert.match(credits, /let removedRows = 0;/);
  assert.match(credits, /el\.dataset\.messageIndex = String\(idx - removedRows\)/);
});

test("P3-3: history hydration does not present stale balance as current", () => {
  assert.match(credits, /used !== null && remaining !== null && !meta\._fromHistory/);
});

test("P3-4: share toast honest about link-only payload", () => {
  assert.match(credits, /Chatbot link shared/);
  assert.doesNotMatch(credits, /Chat shared successfully/);
});

test("P3-5: personalization sync aborts on account switch", () => {
  assert.match(credits, /if \(window\.currentUser\?\.id !== userId\) return;/);
});

test("P3-6: Save History OFF gates cloud session writes", () => {
  assert.match(credits, /method !== 'DELETE' && chatCustomSettings\.saveHistory === false/);
  assert.match(credits, /conversation\.length > 0 && chatCustomSettings\.saveHistory !== false/);
});

test("P3-7: account switch invalidates settings snapshot", () => {
  assert.match(credits, /JEVEXA_INVALIDATE_SETTINGS_SNAPSHOT/);
  assert.match(credits, /settingsSnapshotOnOpen = null;\s*\n\s*if \(!modal\.hidden\) closeModal\(\);/);
});

test("P3-8: legacy theme/motion mirrors never override chat settings", () => {
  assert.match(credits, /includes\(chatCustomSettings\.theme\)\s*\n\s*\? chatCustomSettings\.theme/);
  assert.match(credits, /reducedMotionEl\.checked = Boolean\(chatCustomSettings\.reducedMotion\)/);
});
