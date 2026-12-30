// r112 minor-fix round: settings-audit B7 (focus/Esc) + B12 (billing /
// memory staleness), CI header truth, "Search settings" i18n key.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
const script = read("script.js");
const credits = read("credits.js");

// ------------------------------------------------------------------ B7 --
test("r112 B7: Esc closing the DP menu does not close all of Settings", () => {
  // Form-level handler stops propagation before the document handler.
  assert.match(script,
    /event\.key === 'Escape' && dpMenu && !dpMenu\.hidden\) \{\s*\n(?:.*\n)*?\s*event\.stopPropagation\(\);/);
  // Document handler is layered too: open DP menu consumes Esc first.
  assert.match(script, /const dpMenu = backdrop\.querySelector\('#profileDpMenu'\);/);
  assert.match(script, /if \(dpMenu && !dpMenu\.hidden\) \{\s*\n\s*dpMenu\.hidden = true;/);
});

test("r112 B7: aria-modal overlay traps Tab focus and returns focus to opener", () => {
  assert.match(script, /backdrop\.addEventListener\('keydown', event => \{\s*\n\s*if \(event\.key !== 'Tab'/);
  assert.match(script, /event\.shiftKey && active === first/);
  assert.match(script, /!event\.shiftKey && active === last/);
  // Opener captured on fresh open only (Profile->Settings keeps original).
  assert.match(script, /if \(backdrop\.style\.display !== 'flex'\) \{\s*\n\s*const active = document\.activeElement;\s*\n\s*backdrop\._returnFocusTo/);
  // Close returns focus, guarded for removed/hidden openers (logout).
  assert.match(script, /const opener = el\?\._returnFocusTo;/);
  assert.match(script, /opener\.isConnected && typeof opener\.focus === 'function'/);
});

// ----------------------------------------------------------------- B12 --
test("r112 B12: Invoices portal button and initial CTA follow the live plan", () => {
  assert.match(script, /id="settingsInvoiceActions"/);
  assert.match(script, /const invoiceActions = content\.querySelector\('#settingsInvoiceActions'\);/);
  assert.match(script,
    /invoiceActions\.innerHTML = \(canon === 'free' \? '' : action\('Open billing portal','manage-billing',true\)\)/);
  // Initial CTA in the same live-plan block (not cached-plan only).
  assert.match(script, /actionsNode\.innerHTML = action\('Refresh balance','refresh-credits',true\) \+ upgrade;/);
});

test("r112 B12: service-pricing card cannot append into the wrong section", () => {
  assert.match(credits,
    /if \(!content \|\| !content\.querySelector\('#settingsTransactions'\)\s*\n\s*\|\| content\.querySelector\('#creditServicePricing'\)\) return;/);
  // Async transaction render bails if the section switched meanwhile.
  assert.equal(
    (credits.match(/document\.getElementById\('settingsTransactions'\) !== list\) return;/g) || []).length,
    2);
});

test("r112 B12: memory count merges cloud memories, honest label until then", () => {
  assert.match(script, /id="settingsMemoryLabel">Saved memories \(this device\)</);
  assert.match(script, /id="settingsMemoryCount"/);
  assert.match(script, /fetch\('\/api\/memories', \{\s*\n\s*headers: \{ Authorization: `Bearer \$\{session\.access_token\}` \}/);
  assert.match(script, /session\.user\?\.id !== user\.id/);
  assert.match(script, /labelNode\.textContent = 'Saved memories';/);
});

// ------------------------------------------------------------- CI header --
test("r112: CI header is current and both copies identical", () => {
  const header = [
    "# JEVEXA CI workflow. docs/ci-workflow.yml is an identical fallback copy;",
    "# keep the two files in sync — tests/batch-d-ci-docs-telemetry.test.mjs",
    "# asserts they match.",
    "# This workflow only installs, builds assets, runs tests and dry-runs the",
    "# Worker build. It reads no credentials and publishes nothing.",
    "name: CI"
  ].join("\n");
  const ci = read(".github/workflows/ci.yml");
  const docs = read("docs/ci-workflow.yml");
  assert.equal(docs, ci, "docs copy identical");
  // The GitHub integration cannot push workflow files (403, confirmed
  // r112), so until the owner copies the new header into both files the
  // exact legacy header is the only other accepted state — no drift.
  const legacy = [
    "# Fallback copy of .github/workflows/ci.yml (identical body below).",
    "# The GitHub integration used by the assistant previously could not push",
    "# workflow files (403, r71); if the real workflow file is rejected on",
    "# push, the owner copies this file to .github/workflows/ci.yml in VS Code",
    "# or the GitHub web UI to enable CI. Keep the two bodies in sync —",
    "# tests/batch-d-ci-docs-telemetry.test.mjs asserts they match.",
    "# This workflow only installs, builds assets, runs tests and dry-runs the",
    "# Worker build. It reads no credentials and publishes nothing.",
    "name: CI"
  ].join("\n");
  assert.ok(ci.startsWith(header) || ci.startsWith(legacy),
    "ci.yml header is the r112 header or the exact legacy header pending owner copy");
});

// ----------------------------------------------------------------- i18n --
test("r112: 'Search settings' translated in all 7 locales, parity kept", () => {
  const files = {
    roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js",
    hindi: "i18n-hindi.js", es: "i18n-es.js", fr: "i18n-fr.js",
    de: "i18n-de.js", ar: "i18n-ar.js"
  };
  const dicts = {};
  for (const [code, file] of Object.entries(files)) {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(read(file), sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES?.[code];
    assert.ok(dicts[code], `${code} dictionary`);
    assert.ok("Search settings" in dicts[code], `${code} missing Search settings`);
    assert.notEqual(dicts[code]["Search settings"], "Search settings",
      `${code} left Search settings untranslated`);
  }
  const base = Object.keys(dicts.roman_urdu).sort();
  assert.equal(base.length, 1211, "887 r112 + 278 S1 + 16 Phase-2 + 1 Phase-3 + 9 net final-master + 3 r117 hero CTA + 3 r117 portal strings + 5 r119 search/empty-state/toast strings (2026-12-30) + 8 r125 menu/disclaimer strings");
  for (const code of Object.keys(files)) {
    assert.deepEqual(Object.keys(dicts[code]).sort(), base, `${code} parity`);
  }
});
