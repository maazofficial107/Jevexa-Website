// r110 batch D: Settings controls audit B3/B4/B5/B6/B8/B9/B10/B13/B14.
// Behavioural vm harnesses for the pure/storage functions; structural
// assertions for DOM wiring (same style as existing settings tests).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const script = read("script.js");
const navAuth = read("nav-auth.js");

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}
function extract(startMarker, endMarker) {
  const start = script.indexOf(startMarker);
  const end = script.indexOf(endMarker, start);
  assert.ok(start !== -1 && end !== -1, `extract ${startMarker}`);
  return script.slice(start, end);
}

test("B3 profile save spreads fresh currentUser metadata, not stale captured user", () => {
  assert.match(script, /const freshMeta = \(currentUser && currentUser\.id === user\.id\)/);
  assert.match(script, /const meta = \{ \.\.\.freshMeta, full_name: cleanName/);
  assert.doesNotMatch(script, /const meta = \{ \.\.\.\(user\.user_metadata \|\| \{\}\), full_name/);
});

test("B4 clear saved preferences clears theme + notify local keys like reset", () => {
  const region = script.slice(script.indexOf("actionName === 'clear-local-data'"));
  const block = region.slice(0, region.indexOf("render('privacy')"));
  assert.match(block, /notify_product_updates/);
  assert.match(block, /notify_weekly_summary/);
  assert.match(block, /localStorage\.removeItem\('jevexa_appearance_global'\); localStorage\.removeItem\('jevexaTheme'\)/);
  assert.match(block, /applyJevexaTheme\('dark'\)/);
  assert.match(block, /jevexaSyncChatAppearance\(user, \{ \.\.\.state, theme: 'dark' \}\)/);
});

test("B5 appearance controls initialise from applied engine state (mirror fallback)", () => {
  // Behaviour: engine falls back to the global mirror when per-user keys absent.
  const code = extract("const JEVEXA_FONT_SCALES", "function applyJevexaDisplayPrefs");
  const sandbox = {
    window: { matchMedia: () => ({ matches: false }) },
    localStorage: fakeStorage({
      jevexa_appearance_global: JSON.stringify({
        theme: "light", fontSize: "large", highContrast: true,
        compact: true, reduceMotion: true, confirmations: false,
      }),
    }),
  };
  vm.createContext(sandbox);
  vm.runInContext(code + "\nthis.state = jevexaAppearanceState({ id: 'u1' });", sandbox);
  assert.equal(sandbox.state.theme, "light");
  assert.equal(sandbox.state.fontSize, "large");
  assert.equal(sandbox.state.compact, true);
  assert.equal(sandbox.state.confirmations, false);
  assert.equal(sandbox.state.highContrast, true);
  // Render uses that same state for every control, not per-user stored().
  const appearance = script.slice(script.indexOf("section === 'appearance'"));
  const block = appearance.slice(0, appearance.indexOf("section === 'credits'"));
  assert.match(block, /const appearanceState = window\.JEVEXA_APPEARANCE_STATE\(user\);/);
  for (const field of ["theme", "reduceMotion", "compact", "confirmations", "fontSize", "highContrast"]) {
    assert.match(block, new RegExp(`appearanceState\\.${field}`), field);
  }
  assert.doesNotMatch(block, /stored\('compact'|stored\('confirmations'|stored\('font_size'|stored\('high_contrast'/);
});

test("B6 unsaved edits confirm before section switch, close, search jump and Esc", () => {
  assert.match(script, /const confirmDiscardSettingsEdits = async \(\) =>/);
  assert.match(script, /backdrop\._confirmDiscardSettingsEdits = confirmDiscardSettingsEdits;/);
  assert.match(script, /button\.matches\('\[data-settings-section\]'\)\) \{\s*\n\s*if \(!\(await confirmDiscardSettingsEdits\(\)\)\) return;/);
  assert.match(script, /button\.id === 'settingsClose'\) \{\s*\n\s*if \(!\(await confirmDiscardSettingsEdits\(\)\)\) return;/);
  assert.match(script, /const jumpToSetting = async \(section, label, cardHeading\) => \{\s*\n\s*if \(!\(await confirmDiscardSettingsEdits\(\)\)\) return;/);
  // Single Esc/backdrop handler in ensureAccountOverlay honours the guard;
  // profile-view edit installs the same guard for close/cancel.
  assert.match(script, /typeof backdrop\._confirmDiscardSettingsEdits === 'function'\s*\n\s*&& !\(await backdrop\._confirmDiscardSettingsEdits\(\)\)/);
  assert.match(script, /backdrop\._confirmDiscardSettingsEdits = confirmDiscardEdit;/);
  assert.match(script, /onCancel: async \(\) => \{ if \(await confirmDiscardEdit\(\)\) openProfileView\(user\); \}/);
  assert.doesNotMatch(script, /_escBound/);
  // Pending DP counts as dirty; successful saves re-capture (no false nag).
  assert.match(script, /form\.dataset\.dpDirty = 'true';/);
  assert.match(script, /delete form\.dataset\.dpDirty;/);
  assert.ok((script.match(/captureSettingsSnapshot\(\);/g) || []).length >= 4);
});

test("B8 settings search maps every label to an existing exact card heading", () => {
  const start = script.indexOf("const SETTINGS_SEARCH_INDEX = [");
  const end = script.indexOf("];", start);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(script.slice(start, end + 2) + "\nthis.index = SETTINGS_SEARCH_INDEX;", sandbox);
  const cardTitles = new Set([...script.matchAll(/card\('([^']+)'/g)].map((m) => m[1]));
  assert.ok(sandbox.index.length >= 20);
  for (const [label, section, , cardHeading] of sandbox.index) {
    assert.ok(cardHeading, `${label} has a card heading`);
    assert.ok(cardTitles.has(cardHeading), `${label} -> "${cardHeading}" exists (${section})`);
  }
  const byLabel = Object.fromEntries(sandbox.index.map(([l, s, , c]) => [l, [s, c]]));
  assert.deepEqual(byLabel["Theme"], ["appearance", "Color theme"]);
  assert.deepEqual(byLabel["Font size and high contrast"], ["appearance", "Accessibility"]);
  assert.deepEqual(byLabel["Reduce motion, compact layout and confirmations"], ["appearance", "Display"]);
  assert.deepEqual(byLabel["Delete account"], ["privacy", "Delete account"]);
  // Jump matches the exact heading, not a first-word guess.
  // S5: jump targets the card by data attribute, not translated heading text.
  assert.match(script, /data-settings-card=/);
  assert.doesNotMatch(script, /label\.toLowerCase\(\)\.includes\(h\.textContent/);
  assert.match(script, /data-search-card="\$\{escape\(cardHeading\)\}"/);
});

test("B9 marketing account menu and drawer gain Profile + Settings deep links", () => {
  assert.match(navAuth, /<a href="\/profile" role="menuitem" class="jevexa-account-menu-item">👤 Profile<\/a>/);
  assert.match(navAuth, /<a href="\/settings" role="menuitem" class="jevexa-account-menu-item">⚙️ Settings<\/a>/);
  assert.match(navAuth, /liProfile\.innerHTML = '<a href="\/profile"/);
  assert.match(navAuth, /liSettings\.innerHTML = '<a href="\/settings"/);
  assert.match(navAuth, /navLinks\.append\(liAccount, liProfile, liSettings, liLogout\)/);
});

test("B10 logout clears global timezone/appearance/theme mirrors; guest load keeps them", () => {
  const code = extract("function clearAllPersistedAuthCaches", "\nfunction resetPostLogoutUi");
  const load = () => {
    const localStorage = fakeStorage({
      jevexa_timezone_global: "Asia/Karachi",
      jevexa_appearance_global: '{"theme":"light"}',
      jevexaTheme: "light",
      jevexa_persisted_session: "{}",
    });
    const sandbox = {
      localStorage,
      sessionStorage: fakeStorage(),
      document: { documentElement: { classList: { remove() {} } } },
    };
    vm.createContext(sandbox);
    vm.runInContext(code + "\nthis.clear = clearAllPersistedAuthCaches;", sandbox);
    return { sandbox, localStorage };
  };
  // Real logout: mirrors gone, next account cannot inherit.
  let h = load();
  h.sandbox.clear(false, true);
  assert.equal(h.localStorage.getItem("jevexa_timezone_global"), null);
  assert.equal(h.localStorage.getItem("jevexa_appearance_global"), null);
  assert.equal(h.localStorage.getItem("jevexaTheme"), null);
  // Guest page load path (no flag): guest's own choices survive.
  h = load();
  h.sandbox.clear();
  assert.equal(h.localStorage.getItem("jevexaTheme"), "light");
  assert.equal(h.localStorage.getItem("jevexa_timezone_global"), "Asia/Karachi");
  // Auth-unavailable preserve path: mirrors survive for session restore.
  h = load();
  h.sandbox.clear(true, true);
  assert.equal(h.localStorage.getItem("jevexaTheme"), "light");
  // All real sign-out paths pass the flag; applyAuthState guest path does not.
  assert.ok((script.match(/clearAllPersistedAuthCaches\(false, true\);/g) || []).length >= 5);
  assert.match(script, /clearAllPersistedAuthCaches\(options\.preserveStoredSession === true\);/);
  // Marketing-page logout clears the same mirrors.
  const navClear = navAuth.slice(navAuth.indexOf("function clearAuthStorage()"));
  const navBlock = navClear.slice(0, navClear.indexOf("function closeAccountDropdown"));
  for (const key of ["jevexa_timezone_global", "jevexa_appearance_global", "jevexaTheme"]) {
    assert.match(navBlock, new RegExp(`localStorage\\.removeItem\\('${key}'\\)`));
  }
});

test("B13 account deletion via API + support mailto copyable fallback, never fake sent", () => {
  assert.match(script, /const showMailFallback = \(form, subjectText, bodyText\) =>/);
  assert.match(script, /copy this text and send it to <strong>support@jevexaai\.com<\/strong>/);
  assert.match(script, /navigator\.clipboard\.writeText\(area\.value\)/);
  assert.match(script, /showMailFallback\(event\.target, subjectText, bodyText\);/);
  // Deletion is self-serve API now (B-03), not a mailto request.
  assert.match(script, /fetch\('\/api\/account\/delete'/);
  assert.match(script, /DELETE MY ACCOUNT/);
  assert.doesNotMatch(script, /prepared in your email app/);
});

test("B14 sign-out-all fallback success is confirmed, only error is unconfirmed", () => {
  assert.match(script, /confirmed = !error;/);
  assert.doesNotMatch(script, /confirmed = !error && scope !== 'global'/);
});
