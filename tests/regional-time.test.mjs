// r179 Regional Core (Batch 1): pure regional.mjs engine — zone matrix,
// DST, greeting boundaries, invalid zones, sync merge (stale-Auto fix),
// travel decision, DMY/MDY/YMD, 12h/24h, number locales, countdowns.
// All expectations are Intl/IANA-derived; no hardcoded offsets in the
// implementation, fixed instants only in the tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validZone, effectiveZone, normalizeRegionalPrefs, mergeRegionalPrefs,
  formatDate, formatDateTime, formatTime, formatNumber, formatRelative,
  dayKey, hourInZone, greetingKey, greetingText, greetingFor,
  travelDecision, travelDismissal, nextUtcMidnight, countdownParts,
  weekStartDay, zoneOffsetLabel, TRAVEL_DISMISS_MS
} from "../regional.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const prefs = (over = {}) => normalizeRegionalPrefs(over);
const time24 = (instant, zone) =>
  formatTime(instant, prefs({ timezone: zone, timeFormat: "24h" }),
    { hour: "2-digit", minute: "2-digit" });

test("zone matrix: fixed instants render correct local time per IANA zone", () => {
  const noonUtc = "2026-01-15T12:00:00Z"; // northern winter
  const cases = [
    ["Asia/Karachi", "17:00"],        // PK UTC+5
    ["Europe/London", "12:00"],       // UK GMT in winter
    ["Europe/Berlin", "13:00"],       // DE CET
    ["Europe/Paris", "13:00"],        // FR CET
    ["America/New_York", "07:00"],    // US EST
    ["America/Chicago", "06:00"],     // US CST
    ["America/Denver", "05:00"],      // US MST
    ["America/Los_Angeles", "04:00"], // US PST
    ["America/Toronto", "07:00"],     // CA EST
    ["America/Vancouver", "04:00"],   // CA PST
    ["Asia/Dubai", "16:00"],          // UAE UTC+4
    ["Asia/Tokyo", "21:00"],          // JP UTC+9
    ["Asia/Singapore", "20:00"],      // SG UTC+8
    ["Australia/Sydney", "23:00"],    // AU AEDT (southern summer)
    ["Asia/Kathmandu", "17:45"],      // fractional +05:45
    ["Pacific/Auckland", "01:00"]     // NZ NZDT, next calendar day
  ];
  for (const [zone, expected] of cases) {
    assert.equal(time24(noonUtc, zone), expected, zone);
  }
  assert.equal(dayKey(noonUtc, prefs({ timezone: "Pacific/Auckland" })), "2026-01-16");
  assert.equal(dayKey(noonUtc, prefs({ timezone: "America/Los_Angeles" })), "2026-01-15");
});

test("DST: UK BST, US spring-forward/fall-back, AU/NZ transitions via Intl", () => {
  // UK: GMT in January, BST (UTC+1) in July.
  assert.equal(time24("2026-01-15T12:00:00Z", "Europe/London"), "12:00");
  assert.equal(time24("2026-07-15T12:00:00Z", "Europe/London"), "13:00");
  assert.equal(zoneOffsetLabel("Europe/London", "2026-07-15T12:00:00Z"), "GMT+1");
  assert.equal(zoneOffsetLabel("Asia/Kathmandu", "2026-07-15T12:00:00Z"), "GMT+5:45");
  // US spring forward 2026-03-08: 02:00 EST jumps to 03:00 EDT.
  assert.equal(time24("2026-03-08T06:30:00Z", "America/New_York"), "01:30");
  assert.equal(time24("2026-03-08T07:30:00Z", "America/New_York"), "03:30");
  // US fall back 2026-11-01: 01:30 happens twice (EDT then EST).
  assert.equal(time24("2026-11-01T05:30:00Z", "America/New_York"), "01:30");
  assert.equal(time24("2026-11-01T06:30:00Z", "America/New_York"), "01:30");
  assert.equal(time24("2026-11-01T12:00:00Z", "America/New_York"), "07:00");
  // Sydney: AEDT in January, AEST in July.
  assert.equal(time24("2026-01-15T12:00:00Z", "Australia/Sydney"), "23:00");
  assert.equal(time24("2026-07-15T12:00:00Z", "Australia/Sydney"), "22:00");
  // Auckland: NZDT in January, NZST in July.
  assert.equal(time24("2026-01-15T12:00:00Z", "Pacific/Auckland"), "01:00");
  assert.equal(time24("2026-07-15T12:00:00Z", "Pacific/Auckland"), "00:00");
});

test("invalid zones never throw; Auto follows the device zone", () => {
  assert.equal(validZone("Asia/Karachi"), true);
  assert.equal(validZone("Mars/Olympus"), false);
  assert.equal(validZone(""), false);
  assert.equal(validZone(null), false);
  assert.equal(validZone("UTC+5"), false);
  assert.equal(effectiveZone(prefs({ timezone: "Not/AZone" }), "Europe/London"), "Europe/London");
  assert.equal(effectiveZone(prefs({ timezone: "" }), "Asia/Karachi"), "Asia/Karachi");
  assert.equal(effectiveZone(prefs({ timezone: "Asia/Dubai" }), "Asia/Karachi"), "Asia/Dubai");
  assert.equal(effectiveZone(null, "Not/AZone"), "UTC");
  assert.ok(formatDate("2026-01-15T00:00:00Z", prefs({ timezone: "Not/AZone" })).length > 0);
  assert.equal(formatDate("not-a-date", prefs()), "—");
  assert.equal(formatTime("not-a-date", prefs()), "");
  // Normalize drops invalid zones to Auto instead of persisting them.
  assert.equal(normalizeRegionalPrefs({ timezone: "Fake/Zone" }).timezone, "");
  assert.equal(normalizeRegionalPrefs({ timezone: "auto" }).timezone, "");
});

test("normalize: defaults, aliases and legacy timezone fill", () => {
  assert.deepEqual(normalizeRegionalPrefs(null), {
    v: 1, timezone: "", dateFormat: "auto", timeFormat: "auto",
    weekStart: "auto", numberLocale: "auto", greeting: true,
    travelPrompt: true, updated_at: 0
  });
  const aliased = normalizeRegionalPrefs({
    timezone: "Europe/Berlin", dateFormat: "DMY", timeFormat: "24",
    weekStart: "monday", numberLocale: "de-DE", greeting: false,
    travelPrompt: "false", updated_at: 123
  });
  assert.equal(aliased.dateFormat, "dmy");
  assert.equal(aliased.timeFormat, "24h");
  assert.equal(aliased.weekStart, "mon");
  assert.equal(aliased.numberLocale, "de-DE");
  assert.equal(aliased.greeting, false);
  assert.equal(aliased.travelPrompt, false);
  assert.equal(normalizeRegionalPrefs({}, "Asia/Karachi").timezone, "Asia/Karachi");
  assert.equal(normalizeRegionalPrefs({ numberLocale: "klingon!!" }).numberLocale, "auto");
});

test("sync merge: newer wins and explicit Auto clears a stale manual mirror", () => {
  const staleLocal = prefs({ timezone: "Asia/Karachi", updated_at: 1000 });
  const autoRemote = prefs({ timezone: "", updated_at: 2000 });
  // The stale-Auto bug: Auto saved on another device must clear this one.
  assert.equal(mergeRegionalPrefs(staleLocal, autoRemote).timezone, "");
  // Newer local manual beats older remote Auto.
  assert.equal(mergeRegionalPrefs(
    prefs({ timezone: "Europe/London", updated_at: 3000 }), autoRemote).timezone,
    "Europe/London");
  // Whole-object winner carries its formats too.
  const merged = mergeRegionalPrefs(staleLocal,
    prefs({ timezone: "", dateFormat: "mdy", timeFormat: "12h", updated_at: 2000 }));
  assert.equal(merged.dateFormat, "mdy");
  assert.equal(merged.timeFormat, "12h");
  // Legacy untimestamped copies keep the local manual zone (migration).
  assert.equal(mergeRegionalPrefs(
    prefs({ timezone: "Asia/Karachi" }), prefs({ timezone: "" })).timezone,
    "Asia/Karachi");
  // Equal stamped copies: account (remote) wins.
  assert.equal(mergeRegionalPrefs(
    prefs({ timezone: "Asia/Karachi", updated_at: 5000 }),
    prefs({ timezone: "Asia/Dubai", updated_at: 5000 })).timezone, "Asia/Dubai");
  assert.equal(mergeRegionalPrefs(null, autoRemote).timezone, "");
  assert.equal(mergeRegionalPrefs(staleLocal, null).timezone, "Asia/Karachi");
});

test("travel decision: manual mismatch prompts, Auto/same/dismissed never do", () => {
  const now = Date.UTC(2026, 0, 15, 12);
  assert.deepEqual(
    travelDecision("Asia/Karachi", "Europe/London", null, now).prompt, true);
  assert.equal(travelDecision("", "Europe/London", null, now).reason, "auto");
  assert.equal(travelDecision("Europe/London", "Europe/London", null, now).reason, "same-zone");
  assert.equal(travelDecision("Not/AZone", "Europe/London", null, now).prompt, false);
  assert.equal(travelDecision("Asia/Karachi", "Europe/London", null, now,
    { travelPrompt: false }).reason, "disabled");
  assert.equal(travelDecision({ prefs: prefs({ timezone: "Asia/Karachi", travelPrompt: false }),
    deviceZone: "Europe/London", now }).reason, "disabled");
  // Dismissal holds for 30 days for the same zone pair...
  const dismissal = travelDismissal("Asia/Karachi", "Europe/London", now);
  assert.equal(travelDecision("Asia/Karachi", "Europe/London", dismissal,
    now + TRAVEL_DISMISS_MS - 1).reason, "dismissed");
  assert.equal(travelDecision("Asia/Karachi", "Europe/London", dismissal,
    now + TRAVEL_DISMISS_MS + 1).prompt, true);
  // ...but a different destination pair prompts again.
  assert.equal(travelDecision("Asia/Karachi", "Asia/Dubai", dismissal, now).prompt, true);
  // Don't ask again is permanent.
  const never = travelDismissal("Asia/Karachi", "Europe/London", now, true);
  assert.equal(travelDecision("Asia/Karachi", "Europe/London", never,
    now + 10 * TRAVEL_DISMISS_MS).reason, "never");
  assert.equal(travelDecision("Asia/Karachi", "Europe/London", "never", now).prompt, false);
});

test("greeting boundaries 05-11 / 12-16 / 17-20 / 21-04", () => {
  const expected = {
    0: "night", 4: "night", 5: "morning", 11: "morning",
    12: "afternoon", 16: "afternoon", 17: "evening", 20: "evening",
    21: "night", 23: "night"
  };
  for (const [hour, key] of Object.entries(expected)) {
    assert.equal(greetingKey(Number(hour)), key, `hour ${hour}`);
  }
  // Same instant, different zones -> different greeting buckets.
  const instant = "2026-01-15T02:00:00Z"; // 07:00 Karachi, 21:00 New York (prev day)
  assert.equal(hourInZone(instant, prefs({ timezone: "Asia/Karachi" })), 7);
  assert.equal(greetingKey(instant, prefs({ timezone: "Asia/Karachi" })), "morning");
  assert.equal(greetingKey(instant, prefs({ timezone: "America/New_York" })), "night");
});

test("greeting text pools cover all 8 app languages, name appended warmly", () => {
  for (const lang of ["en", "roman_urdu", "urdu", "hindi", "ar", "es", "fr", "de"]) {
    for (const key of ["morning", "afternoon", "evening", "night"]) {
      const text = greetingText(lang, key, { variant: 0 });
      assert.ok(text.length > 2, `${lang}/${key}`);
    }
  }
  assert.match(greetingText("en", "morning", { variant: 0, name: "Maaz" }), /Good morning, Maaz/);
  assert.match(greetingText("roman_urdu", "morning", { variant: 0 }), /Subah bakhair/);
  assert.match(greetingText("urdu", "evening", { variant: 0 }), /شام بخیر/);
  assert.match(greetingText("ar", "morning", { variant: 0 }), /صباح الخير/);
  assert.match(greetingText("de", "evening", { variant: 0 }), /Guten Abend/);
  // Deterministic within a day; greeting toggle off -> empty.
  const at = new Date("2026-01-15T02:00:00Z");
  const karachi = prefs({ timezone: "Asia/Karachi" });
  assert.equal(
    greetingFor("roman_urdu", karachi, { now: at, name: "Maaz" }),
    greetingFor("roman_urdu", karachi, { now: at, name: "Maaz" }));
  assert.equal(greetingFor("en", prefs({ greeting: false }), { now: at }), "");
  assert.ok(greetingFor("en", prefs({ greeting: false }), { now: at, force: true }).length > 0);
});

test("date formats DMY/MDY/YMD/long and 12h/24h are honoured exactly", () => {
  const instant = "2026-12-31T13:05:00Z";
  assert.equal(formatDate(instant, prefs({ timezone: "UTC", dateFormat: "dmy" })), "31/12/2026");
  assert.equal(formatDate(instant, prefs({ timezone: "UTC", dateFormat: "mdy" })), "12/31/2026");
  assert.equal(formatDate(instant, prefs({ timezone: "UTC", dateFormat: "ymd" })), "2026-12-31");
  assert.match(formatDate(instant, prefs({ timezone: "UTC", dateFormat: "long" })), /December 31, 2026/);
  assert.equal(formatTime(instant, prefs({ timezone: "UTC", timeFormat: "24h" })), "13:05");
  assert.match(formatTime(instant, prefs({ timezone: "UTC", timeFormat: "12h" })), /01:05\s?PM/);
  assert.equal(
    formatDateTime(instant, prefs({ timezone: "UTC", dateFormat: "dmy", timeFormat: "24h" })),
    "31/12/2026, 13:05");
  // Caller-shaped Intl options still win over prefs defaults.
  assert.match(formatDate(instant, prefs({ timezone: "UTC", dateFormat: "dmy" }),
    { month: "short", day: "numeric" }), /Dec 31/);
  // Zone shifts the calendar day before formatting.
  assert.equal(formatDate("2026-01-15T02:00:00Z",
    prefs({ timezone: "America/New_York", dateFormat: "ymd" })), "2026-01-14");
});

test("number locales: explicit locale exact, Auto follows app language", () => {
  assert.equal(formatNumber(1234567.89, prefs({ numberLocale: "en-US" }),
    { minimumFractionDigits: 2 }), "1,234,567.89");
  assert.equal(formatNumber(1234567.89, prefs({ numberLocale: "de-DE" }),
    { minimumFractionDigits: 2 }), "1.234.567,89");
  assert.equal(formatNumber(1234567, prefs({ numberLocale: "en-IN" })), "12,34,567");
  // Auto + Urdu app language: grouping follows locale, Latin digits kept.
  assert.equal(formatNumber(1234567, prefs(), { appLanguage: "urdu" }), "1,234,567");
  assert.equal(formatNumber(1234567.89, prefs(), { appLanguage: "de" }), "1.234.567,89");
  assert.equal(formatNumber("not-a-number", prefs()), "—");
  assert.equal(formatNumber(1000, prefs({ numberLocale: "fr-FR" })).replace(/[\u202f\u00a0]/g, " "), "1 000");
});

test("relative time, week start, UTC-midnight countdown", () => {
  const now = new Date("2026-01-15T12:00:00Z");
  assert.equal(formatRelative(new Date(now - 3600e3), prefs(), { now, appLanguage: "en" }), "1 hour ago");
  assert.equal(formatRelative(new Date(now - 24 * 3600e3), prefs(), { now, appLanguage: "en" }), "yesterday");
  assert.equal(weekStartDay(prefs({ weekStart: "mon" })), 1);
  assert.equal(weekStartDay(prefs({ weekStart: "sun" })), 0);
  assert.equal(weekStartDay(prefs({ weekStart: "sat" })), 6);
  assert.equal(weekStartDay(prefs(), { appLanguage: "en" }), 0); // en-US Sunday
  assert.equal(weekStartDay(prefs(), { appLanguage: "de" }), 1); // de-DE Monday
  assert.equal(nextUtcMidnight("2026-01-15T23:30:00Z").toISOString(), "2026-01-16T00:00:00.000Z");
  assert.equal(nextUtcMidnight("2026-01-15T00:00:00Z").toISOString(), "2026-01-16T00:00:00.000Z");
  assert.deepEqual(countdownParts("2026-01-16T00:00:00Z", "2026-01-15T22:30:15Z"), {
    totalMs: 5385000, totalSeconds: 5385, days: 0, hours: 1,
    minutes: 29, seconds: 45, expired: false
  });
  assert.equal(countdownParts("2026-01-15T00:00:00Z", "2026-01-16T00:00:00Z").expired, true);
});

test("client wiring: regional bundled into script.js, alias + hooks present", () => {
  const script = read("script.js");
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /import \* as regional from "\.\/regional\.mjs"/);
  assert.match(build, /"script\.js"\]\.includes\(fileName\)/);
  assert.match(script, /window\.JEVEXA_REGIONAL = \{/);
  assert.match(script, /window\.JEVEXA_TIME = window\.JEVEXA_REGIONAL;/);
  assert.match(script, /jevexa_regional_global/);
  assert.match(script, /regional: next, timezone: next\.timezone/); // dual-write
  assert.match(script, /jevexaSyncRegionalFromAccount\(user\)/);
  assert.match(script, /window\.JEVEXA_CURRENCY_SYNC\?\.\(meta\)/); // Batch 3 hook
  assert.match(script, /window\.JEVEXA_SAVE_CURRENCY_PREF = /);
  assert.match(script, /\['regional', navIcon\(/);
  assert.match(script, /regional:'Regional & Time'/);
  assert.match(script, /settingsRegionalTimezone/);
  assert.match(script, /jevexaTravelPrompt/);
  assert.match(script, /localStorage\.removeItem\('jevexa_regional_global'\)/); // logout clear
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts.check, /node --check regional\.mjs/);
});

test("formatting rollout: owned files route through JEVEXA_REGIONAL", () => {
  for (const file of ["team.js", "crm.js", "workflows.js", "webhooks.js",
    "content.js", "outreach.js", "data-mgmt.js"]) {
    const src = read(file);
    assert.match(src, /window\.JEVEXA_REGIONAL\?\.formatDate/, file);
    assert.match(src, /window\.JEVEXA_REGIONAL\?\.formatNumber/, file);
    // No bare device-zone date/time formatting outside the fallback helper.
    const bare = src.split("\n").filter((line) =>
      /new Date\([^)]*\)\.toLocale(DateString|String|TimeString)/.test(line)
      && !line.includes("JEVEXA_REGIONAL"));
    assert.deepEqual(bare, [], `${file}: ${bare.join(" | ")}`);
  }
  const admin = read("admin.html");
  assert.match(admin, /adminRegionalDateTime/);
  assert.match(admin, /jevexa_regional_global/);
});
