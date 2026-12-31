import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const readAsset = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

// r160 round: (1) Business Analytics currency is a label only — disclose,
// never FX-convert; USD sample data warns under a non-USD label.
// (2) Personalization account-sync failure is surfaced, not swallowed.
// (3) Data-management copy is local-only (no server-jobs claim).
// (4) DEF-03 engine casing: Jevexa Smart / Explore Jevexa Expert.

const NOTE = "Amounts are shown exactly as entered — this sets the currency label only and does not convert amounts. Choose the currency your data is already in.";
const WARN = "Warning: sample amounts are USD sample values shown with the {currency} label — they have not been converted.";
const SYNC = "Saved on this device. Account sync failed — personalization may not follow you to other devices.";
const NEW_KEYS = ["Data Currency:", NOTE, WARN, SYNC, "Jevexa Smart", "Explore Jevexa Expert"];

const LOCALES = ["roman_urdu", "urdu", "hindi", "es", "fr", "de", "ar"];
const LOCALE_FILES = {
  roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
  es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
};

test("r160 analytics: Data Currency label + visible no-conversion note near selector", async () => {
  const html = await readAsset("index.html");
  assert.ok(html.includes('<label for="analyticsCurrency"><i class="fas fa-coins"></i> Data Currency:</label>'));
  assert.ok(!html.includes('> Currency:</label>'), "old bare Currency label must be gone");
  assert.ok(html.includes(`id="analyticsCurrencyNote" role="note">${NOTE}</p>`));
  assert.ok(html.includes('aria-describedby="analyticsCurrencyNote"'));
  // Note sits in the analytics control panel, right after the settings bar.
  const sel = html.indexOf('id="analyticsCurrency"');
  const note = html.indexOf('id="analyticsCurrencyNote"');
  assert.ok(sel > 0 && note > sel && note - sel < 4000, "note must be near the selector");
});

test("r160 analytics: no conversion claim / no FX machinery introduced", async () => {
  const [html, js] = await Promise.all([readAsset("index.html"), readAsset("analytics.js")]);
  for (const src of [html, js]) {
    assert.ok(!/convert(s|ed|ing)? (amounts|values|to|from|between)/i.test(
      src.replaceAll("does not convert amounts", "").replaceAll("amounts not converted", "")
        .replaceAll("they have not been converted", "")), "no positive conversion claim");
  }
  assert.ok(!/exchangeRate|fxRate|conversionRate|convertCurrency/i.test(js),
    "disclosure route only — no invented FX rates/conversion code");
  // Selector still just relabels: change handler sets activeCurrency + re-renders.
  assert.ok(js.includes("state.activeCurrency = el.currencySelect.value;"));
});

test("r160 analytics: demo/sample USD warning under non-USD label (banner mechanism)", async () => {
  const js = await readAsset("analytics.js");
  const banner = js.slice(js.indexOf("function syncDemoBanner()"), js.indexOf("function syncTableNotice"));
  assert.ok(banner.includes("state.activeCurrency !== 'USD'"), "warning gated on non-USD selection");
  assert.ok(banner.includes(`analyticsT('${WARN}', { currency: state.activeCurrency })`));
  assert.ok(banner.includes("isSampleData()"), "warning only via the sample/demo banner");
});

test("r160 analytics: JSON export metadata keeps currency + label-only note", async () => {
  const js = await readAsset("analytics.js");
  assert.ok(js.includes("currency: state.activeCurrency,"));
  assert.ok(js.includes("currencyNote: 'Label only — amounts not converted',"));
});

test("r160 settings: personalization sync inspects {error} and rejection, honest notice", async () => {
  const js = await readAsset("credits.js");
  const fn = js.slice(js.indexOf("function queuePersonalizationAccountSync"),
    js.indexOf("function saveCustomSettings"));
  assert.ok(fn.includes(".then(({ data, error }) => {"), "must destructure error, not just data");
  assert.ok(fn.includes("if (error) throw error;"), "resolved {error} must reach the failure path");
  assert.ok(!fn.includes(".catch(() => {})"), "silent swallow must be gone");
  assert.ok(fn.includes(`window.showToast?.(chatT('${SYNC}'))`),
    "failure shows honest non-success notice via existing toast + i18n");
  assert.ok(fn.includes("window.currentUser?.id === userId"),
    "notice only for the account that was syncing (no cross-account leak)");
  // Local save success is unchanged.
  assert.ok(js.includes("localStorage.setItem(key, JSON.stringify(payload));"));
});

test("r160 data copy: local-only truth, no server-jobs claim in tool-page copy", async () => {
  const worker = await readAsset("worker.js");
  const start = worker.indexOf('"/tools/data-management": {');
  const section = worker.slice(start, worker.indexOf('"/tools/data":', start));
  assert.ok(section.includes("deterministic cleaning is free in your browser."));
  assert.ok(!section.includes("and on the server"));
  assert.ok(!/server jobs/i.test(section), "no server-jobs claim in data-management copy");
  assert.ok(section.includes("Cleaning runs locally in your browser and is not limited by your plan."));
  assert.ok(section.includes("free (0 credits)"));
  // Same claims must not live in the page/UI code either.
  for (const file of ["index.html", "data-mgmt.js"]) {
    const src = await readAsset(file);
    assert.ok(!/server jobs keep|optional server jobs|free in your browser and on the server/i.test(src),
      `${file} must not claim server cleaning jobs`);
  }
});

test("r160 DEF-03 casing: Jevexa Smart / Explore Jevexa Expert", async () => {
  const html = await readAsset("index.html");
  assert.ok(html.includes("> Jevexa Smart <span>View plans ↗</span>"));
  assert.ok(html.includes("<strong>Explore Jevexa Expert</strong>"));
  assert.ok(!html.includes("JEVEXA Smart"), "old casing gone from index.html");
  assert.ok(!html.includes("Explore JEVEXA Expert"), "old casing gone from index.html");
});

test("r160 i18n: every new string in all 7 dictionaries, exact parity", async () => {
  const dicts = {};
  for (const code of LOCALES) {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(await readAsset(LOCALE_FILES[code]), sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES?.[code];
    assert.ok(dicts[code], `${code} dictionary missing`);
    for (const key of NEW_KEYS) {
      assert.equal(typeof dicts[code][key], "string", `${code} missing key: ${key}`);
      assert.ok(dicts[code][key].trim().length > 0, `${code} empty value: ${key}`);
    }
    // Warning keeps its {currency} placeholder in every locale.
    assert.ok(dicts[code][WARN].includes("{currency}"), `${code} warning lost {currency}`);
    // Old-casing keys were never present and must not be (re)introduced.
    assert.ok(!("JEVEXA Smart" in dicts[code]) && !("Explore JEVEXA Expert" in dicts[code]));
  }
  const base = Object.keys(dicts.roman_urdu).sort();
  for (const code of LOCALES) {
    assert.deepEqual(Object.keys(dicts[code]).sort(), base, `${code} key set differs`);
  }
});
