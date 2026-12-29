// Settings remediation r107 (2026-12-28): every advertised setting must
// produce its real effect. Locks the confirmed-defect fixes from the
// settings audit: timezone engine, appearance engine, personalization
// account sync, notification honesty, clear-preferences scope, toast
// guard, plan-cache user binding, homepage CTA plan awareness, import
// memories. Timezone logic is extracted and executed for real (vm).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const script = read("script.js");
const credits = read("credits.js");
const styles = read("nav-auth.js") + read("script.js"); // appearance CSS injected (bundle budget)
const index = read("index.html");

// Extract the timezone helper block and run it with stubbed globals.
function loadTimeHelpers(manualZone) {
  const start = script.indexOf("function jevexaAllTimezones()");
  const end = script.indexOf("window.JEVEXA_PERSIST_PLAN", start);
  assert.ok(start !== -1 && end !== -1, "timezone helper block exists");
  const code = script.slice(start, end);
  const store = new Map();
  if (manualZone) store.set("jevexa_timezone_global", manualZone);
  const sandbox = {
    window: {},
    currentUser: manualZone ? { user_metadata: { timezone: manualZone } } : null,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    Intl, Date, console
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.window.JEVEXA_TIME;
}

test("timezone: manual zone wins and formats with correct offset (Asia/Karachi)", () => {
  const time = loadTimeHelpers("Asia/Karachi");
  assert.equal(time.effectiveZone(), "Asia/Karachi");
  // 2026-01-15T00:00:00Z is 05:00 in Karachi (UTC+5, no DST).
  const out = time.formatTime("2026-01-15T00:00:00Z", { hour: "2-digit", minute: "2-digit", hour12: false });
  assert.match(out, /05:00/);
});

test("timezone: DST transition handled by Intl (America/New_York spring forward)", () => {
  const time = loadTimeHelpers("America/New_York");
  // 2026-03-08: clocks jump 02:00 -> 03:00 EDT. 07:30Z = 03:30 EDT.
  const out = time.formatTime("2026-03-08T07:30:00Z", { hour: "2-digit", minute: "2-digit", hour12: false });
  assert.match(out, /03:30/);
  // Winter: 12:00Z = 07:00 EST.
  const winter = time.formatTime("2026-01-15T12:00:00Z", { hour: "2-digit", minute: "2-digit", hour12: false });
  assert.match(winter, /07:00/);
});

test("timezone: date rollover differs by zone; invalid zone never throws", () => {
  const karachi = loadTimeHelpers("Asia/Karachi");
  const york = loadTimeHelpers("America/New_York");
  const instant = "2026-01-15T02:00:00Z"; // Jan 15 Karachi, Jan 14 New York
  assert.equal(karachi.dayKey(instant), "2026-01-15");
  assert.equal(york.dayKey(instant), "2026-01-14");
  const broken = loadTimeHelpers("Not/AZone");
  assert.notEqual(broken.effectiveZone(), "Not/AZone");
  assert.ok(broken.formatDate("2026-01-15T00:00:00Z").length > 0);
  assert.equal(broken.validZone("Asia/Karachi"), true);
  assert.equal(broken.validZone("Mars/Olympus"), false);
});

test("timezone: full IANA list, stored zone preserved, validated on save", () => {
  assert.match(script, /Intl\.supportedValuesOf\('timeZone'\)/);
  assert.match(script, /if \(timezone && !tzList\.includes\(timezone\)\) tzList\.unshift\(timezone\)/);
  assert.match(script, /jevexaValidTimezone\(timezone\)/);
  // Consumers use the shared formatter, not bare device-zone formatting.
  assert.match(script, /JEVEXA_TIME\.formatDate\(user\.created_at\)/);
  assert.match(script, /JEVEXA_TIME\.formatDateTime\(user\.last_sign_in_at\)/);
  assert.match(credits, /JEVEXA_TIME\?\.formatDateTime\(transaction\.created_at\)/);
  assert.match(credits, /time\.dayKey\(ms\)/);
});

test("appearance: centralized engine syncs settings, chat and marketing mirror", () => {
  assert.match(script, /jevexa_appearance_global/);
  assert.match(script, /JEVEXA_SYNC_APPEARANCE_FROM_CHAT/);
  assert.match(script, /jevexaSyncChatAppearance/);
  assert.match(credits, /JEVEXA_SYNC_APPEARANCE_FROM_CHAT\?\.\(trimmed\)/);
  // Reduce motion: explicit choice wins, unset follows OS.
  assert.match(script, /prefers-reduced-motion: reduce/);
  assert.match(script, /reduceMotionExplicit/);
  // Font sizes measurably scale px-fixed surfaces too.
  assert.match(styles, /data-jevexa-font-size="xlarge"/);
  assert.match(styles, /data-jevexa-font-size="small"/);
  // High contrast real rules in both themes (light regression fixed).
  assert.match(styles, /jevexa-high-contrast\[data-jevexa-theme="light"\]/);
  assert.ok(script.includes('jevexa-high-contrast[data-jevexa-theme="light"] #settingsPanel'));
  assert.match(styles, /jevexa-high-contrast :focus-visible/);
  // Compact broader than settings panel.
  assert.match(styles, /jevexa-compact \.tool-launcher-card/);
});

test("helpful confirmations gate optional success toasts only", () => {
  assert.match(script, /options\.confirmation === true && window\.JEVEXA_CONFIRMATIONS_ON/);
  assert.match(script, /showToast\('Setting saved\.', \{ confirmation: true \}\)/);
  assert.match(credits, /Settings saved successfully'[\s\S]{0,160}\{ confirmation: true \}/);
});

test("settings change handler: no toast for profile/support/password fields", () => {
  assert.match(script, /if \(!isAppearance && !isNotify\) return;/);
  assert.doesNotMatch(script, /panel\.addEventListener\('change', event => \{[\s\S]{0,200}showToast\('Setting saved\.'\)/);
});

test("personalization: account sync with honest failure, restore on login", () => {
  assert.match(script, /personalization_updated_at: updated\._personalizationUpdatedAt/);
  assert.match(script, /Account sync failed/);
  assert.match(script, /JEVEXA_SYNC_PERSONALIZATION_FROM_ACCOUNT/);
  assert.match(credits, /queuePersonalizationAccountSync/);
  assert.match(credits, /JEVEXA_SYNC_PERSONALIZATION_FROM_ACCOUNT\?\.\(window\.currentUser\)/);
});

test("notifications: defaults preserved, awaited write, revert on failure", () => {
  assert.match(script, /notifyDefaults = \{ product_updates: true, tips: false, credit_alerts: true, weekly_summary: false \}/);
  assert.match(script, /target\.checked = !prefValue;/); // final-master serialized writes
  assert.match(script, /Notification preference could not be saved/);
  // Read-back from account prefs.
  assert.match(script, /accountPrefs\[key\]/);
});

test("clear saved preferences: preference keys only, history/memories kept", () => {
  const region = script.slice(script.indexOf("actionName === 'clear-local-data'"));
  const block = region.slice(0, region.indexOf("render('privacy')"));
  assert.doesNotMatch(block, /Object\.keys\(localStorage\)\.filter\(k => k\.startsWith\(userKey\)\)/);
  assert.match(block, /notify_weekly_summary/);
  assert.match(block, /Chat history, memories and personalization were kept/);
});

test("password update cannot stick on Updating", () => {
  const region = script.slice(script.indexOf("event.target.id === 'settingsPasswordForm'"));
  assert.match(region.slice(0, 1800), /try \{[\s\S]*finally \{[\s\S]*submit\.disabled = false;/);
});

test("plan cache is user-bound; Starter/Business labels mapped", () => {
  assert.match(script, /jevexa_persisted_plan_user/);
  assert.match(script, /JEVEXA_CACHED_PLAN_FOR\(user\.id\)/);
  assert.doesNotMatch(script, /raw\.replace\(\/\[-\_\]\+\/g, ' '\)\.replace\(\/\\b\\w\/g, letter => letter\.toUpperCase\(\)\)\s*\n\s*: null/);
  assert.match(script, /starter: 'Lite'/);
  // Paid users switch via portal from Settings, not the checkout 409 wall.
  assert.match(script, /Switch plan in billing portal/);
});

test("homepage CTAs are plan-aware", () => {
  assert.match(index, /data-home-free-cta/);
  assert.match(script, /applyHomepagePlanCtas/);
  assert.match(script, /Included in your plan/);
  assert.match(script, /jevexa-plan-resolved/);
});

test("chat import memories use content field with plan caps", () => {
  assert.match(credits, /userMemories\.push\(\{ id: null, content: text/);
  assert.doesNotMatch(credits, /userMemories\.push\(\{ id: null, text,/);
});

test("settings search matches all query tokens", () => {
  assert.match(script, /tokens\.every\(token => haystack\.includes\(token\)\)/);
});
