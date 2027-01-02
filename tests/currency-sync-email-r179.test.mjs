// r179 Batch 3: currency account sync/formatting + email templates.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { formatMinorAmount } from "../currency.mjs";
import {
  renderEmail, EMAIL_TYPES, EMAIL_LOCALES, EMAIL_DICTIONARIES
} from "../email-templates.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = f => fs.readFileSync(path.join(repoRoot, f), "utf8");
const currencyJs = read("currency.js");

function loadCurrency({ storage = {}, session = {}, i18n = null, fetchImpl = null } = {}) {
  const store = new Map(Object.entries(storage));
  const sessionStore = new Map(Object.entries(session));
  const listeners = {};
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, Date, JSON, Math, Intl,
    CustomEvent: class { constructor(n, o) { this.type = n; this.detail = o?.detail; } }
  };
  sandbox.window = {
    localStorage: {
      getItem: k => store.has(k) ? store.get(k) : null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    sessionStorage: {
      getItem: k => sessionStore.has(k) ? sessionStore.get(k) : null,
      setItem: (k, v) => sessionStore.set(k, String(v)),
      removeItem: k => sessionStore.delete(k)
    },
    addEventListener: (name, fn) => { (listeners[name] ||= []).push(fn); }
  };
  if (i18n) sandbox.window.JEVEXA_I18N = i18n;
  sandbox.document = {
    readyState: "complete",
    documentElement: {
      classList: { add() {}, remove() {} },
      getAttribute: () => null
    },
    querySelectorAll: () => [],
    querySelector: sel => sel.includes("data-charge-plan") ? {} : null,
    getElementById: () => null,
    addEventListener() {},
    dispatchEvent() {}
  };
  sandbox.fetch = fetchImpl || (async () => ({
    ok: true,
    json: async () => ({
      ok: true, rates: { PKR: 280, EUR: 0.92 }, detectedCurrency: "USD",
      source: "test", updatedAt: "2027-01-02"
    })
  }));
  vm.runInNewContext(currencyJs, sandbox);
  return {
    api: sandbox.window.JEVEXA_CURRENCY,
    window: sandbox.window,
    store, sessionStore,
    fire: (name, detail) => (listeners[name] || []).forEach(fn => fn({ detail }))
  };
}

const i18nStub = (active, intl, dir) => ({
  registry: { [active]: { intl, dir } },
  getLanguage: () => active,
  getDirection: () => dir
});

test("r179 sync: account manual applies when no local manual choice", () => {
  const h = loadCurrency();
  const res = h.window.JEVEXA_CURRENCY_SYNC({
    currency: { code: "EUR", manual: true, updated_at: "2027-01-01T00:00:00Z" }
  });
  assert.equal(res.applied, true);
  assert.equal(h.api.getSelected(), "EUR");
  assert.equal(h.api.isManual(), true);
  assert.equal(h.store.get("jevexaCurrency"), "EUR");
});

test("r179 sync: newer local manual wins (LWW) and is pushed to account", () => {
  const h = loadCurrency({ storage: {
    jevexaCurrency: "PKR", jevexaCurrencyManual: "1",
    jevexaCurrencyManualAt: String(Date.parse("2027-01-02T00:00:00Z"))
  } });
  const saves = [];
  h.window.JEVEXA_SAVE_CURRENCY_PREF = pref => saves.push(pref);
  const res = h.window.JEVEXA_CURRENCY_SYNC({
    currency_code: "EUR", currency_manual: true,
    currency_updated_at: "2027-01-01T00:00:00Z"
  });
  assert.equal(res.applied, false);
  assert.equal(res.reason, "local-newer");
  assert.equal(h.api.getSelected(), "PKR");
  assert.equal(saves.length, 1);
  assert.equal(saves[0].code, "PKR");
  assert.equal(saves[0].manual, true);
});

test("r179 sync: newer account manual overrides older local manual (LWW)", () => {
  const h = loadCurrency({ storage: {
    jevexaCurrency: "PKR", jevexaCurrencyManual: "1",
    jevexaCurrencyManualAt: String(Date.parse("2027-01-01T00:00:00Z"))
  } });
  const res = h.window.JEVEXA_CURRENCY_SYNC({
    currency: { code: "GBP", manual: true, updated_at: "2027-01-02T00:00:00Z" }
  });
  assert.equal(res.applied, true);
  assert.equal(h.api.getSelected(), "GBP");
});

test("r179 sync: detected/invalid account prefs never apply; guest never writes", () => {
  const h = loadCurrency();
  const saves = [];
  h.window.JEVEXA_SAVE_CURRENCY_PREF = pref => saves.push(pref);
  // Guest manual choice (sync never called): local only, no write.
  h.api.setSelected("EUR", { manual: true });
  assert.equal(saves.length, 0, "guest must not write to account");
  h.api.setSelected("USD", { manual: false });
  // Detected (non-manual) account value is ignored.
  assert.equal(h.window.JEVEXA_CURRENCY_SYNC({
    currency: { code: "EUR", manual: false, updated_at: "2027-01-02T00:00:00Z" }
  }).applied, false);
  // Outside the 49-code allowlist.
  assert.equal(h.window.JEVEXA_CURRENCY_SYNC({
    currency: { code: "XXX", manual: true, updated_at: "2027-01-02T00:00:00Z" }
  }).applied, false);
  assert.equal(h.window.JEVEXA_CURRENCY_SYNC(null).applied, false);
  // Detected choice never writes to the account.
  const before = saves.length;
  h.api.setSelected("PKR", { manual: false });
  assert.equal(saves.length, before);
});

test("r179 sync: no account pref yet — local manual pushed up on sync", () => {
  const h = loadCurrency({ storage: {
    jevexaCurrency: "PKR", jevexaCurrencyManual: "1",
    jevexaCurrencyManualAt: String(Date.parse("2027-01-02T00:00:00Z"))
  } });
  const saves = [];
  h.window.JEVEXA_SAVE_CURRENCY_PREF = pref => saves.push(pref);
  const res = h.window.JEVEXA_CURRENCY_SYNC({});
  assert.equal(res.reason, "local-pushed");
  assert.equal(saves.length, 1);
  assert.equal(saves[0].code, "PKR");
});

test("r179 sync: signed-in manual choice saves via hook; logout clears local", () => {
  const h = loadCurrency();
  const saves = [];
  h.window.JEVEXA_SAVE_CURRENCY_PREF = pref => saves.push(pref);
  h.window.JEVEXA_CURRENCY_SYNC({
    currency: { code: "EUR", manual: true, updated_at: "2027-01-01T00:00:00Z" }
  });
  h.api.setSelected("GBP", { manual: true });
  assert.equal(saves.length, 1);
  assert.equal(saves[0].code, "GBP");
  assert.equal(saves[0].manual, true);
  assert.ok(saves[0].updated_at);
  // Logout via auth-changed (account session was known) clears local.
  h.fire("jevexa:auth-changed", { user: null });
  assert.equal(h.api.isManual(), false);
  assert.equal(h.store.has("jevexaCurrency"), false);
  assert.equal(h.store.has("jevexaCurrencyManual"), false);
  assert.equal(h.api.getSelected(), "USD");
});

test("r179 sync: guest auth-null does not clear guest choice; explicit clear hook works", () => {
  const h = loadCurrency();
  h.api.setSelected("EUR", { manual: true });
  h.fire("jevexa:auth-changed", { user: null });
  assert.equal(h.api.getSelected(), "EUR", "guest choice survives boot auth-null");
  h.window.JEVEXA_CLEAR_CURRENCY_LOCAL();
  assert.equal(h.api.isManual(), false);
  assert.equal(h.store.has("jevexaCurrency"), false);
});

test("r179 formatting: de-DE EUR regional format, Latin digits", () => {
  const h = loadCurrency({ i18n: i18nStub("de", "de-DE", "ltr") });
  const label = h.api.formatAmount(1234.5, "EUR");
  assert.match(label, /1\.234,50/);
  assert.ok(label.includes("€"), label);
  assert.ok(!/[٠-٩]/.test(label));
  // Non-USD $-currency is never a bare $.
  const aud = h.api.formatMinor(500, "AUD");
  assert.ok(!/(^|\s)\$/.test(aud) || aud.includes("AU$") || aud.includes("AUD"), aud);
});

test("r179 formatting: Arabic RTL bidi isolate + Latin digits; PKR code prefix in Urdu", () => {
  const ar = loadCurrency({ i18n: i18nStub("ar", "ar-EG", "rtl") });
  const label = ar.api.formatAmount(1234.5, "EUR");
  assert.ok(label.startsWith("\u2066") && label.endsWith("\u2069"), JSON.stringify(label));
  assert.match(label, /1,234\.50/);
  assert.ok(!/[٠-٩]/.test(label), "Latin digits only");
  const ur = loadCurrency({ i18n: i18nStub("urdu", "ur-PK", "rtl") });
  assert.ok(ur.api.formatMinor(140000, "PKR").includes("PKR 1,400"));
});

test("r179 formatting: JPY 0dp / KWD 3dp exact precision (client + shared)", () => {
  const h = loadCurrency();
  assert.equal(h.api.formatMinor(814, "JPY"), "¥814");
  assert.equal(h.api.formatMinor(1562, "KWD").replace(/\u00a0/g, " "), "KWD 1.562");
  assert.equal(formatMinorAmount(814, "JPY"), "¥814");
  assert.equal(formatMinorAmount(1562, "KWD").replace(/\u00a0/g, " "), "KWD 1.562");
  assert.equal(formatMinorAmount(500, "USD"), "USD $5.00");
  assert.equal(formatMinorAmount(140050, "PKR"), "PKR 1,400.50");
  assert.match(formatMinorAmount(484, "EUR", "de-DE"), /4,84/);
  assert.equal(formatMinorAmount(500, "XXX"), null);
  assert.equal(formatMinorAmount(5.5, "USD"), null);
});

test("r179 checkout: Free $0 leak gone — selected-currency zero everywhere", () => {
  const checkout = read("checkout.js");
  assert.ok((checkout.match(/freeZeroLabel\(\)/g) || []).length >= 5,
    "option/tab/aria/summary all use freeZeroLabel");
  assert.ok(!checkout.includes("' — $0'") && !checkout.includes(": '$0'")
    && !checkout.includes("'Free — $0'"),
    "no hardcoded $0 label remains (USD-only fallback inside helper aside)");
  assert.equal((checkout.match(/'\$0'/g) || []).length, 1,
    "only the USD branch of freeZeroLabel may mention $0");
  const h = loadCurrency();
  assert.ok(!h.api.formatAmount(0, "EUR", { trimZeroCents: true }).includes("$"));
  assert.ok(!h.api.formatAmount(0, "PKR", { trimZeroCents: true }).includes("$"));
});

test("r179 quote cache: poisoned session cache rejected and re-fetched live", async () => {
  const poisoned = JSON.stringify({
    at: Date.now(),
    charges: {
      lite_monthly: { chargeCurrency: "EUR", chargeAmountMinor: 1,
        selectedCurrency: "PKR", estimateOnly: false }
    }
  });
  let fetches = 0;
  const h = loadCurrency({
    storage: { jevexaCurrency: "PKR", jevexaCurrencyManual: "1" },
    session: { jevexaChargeQuote_PKR: poisoned },
    fetchImpl: async url => {
      fetches++;
      if (String(url).includes("charge-quote")) return {
        ok: true,
        json: async () => ({
          ok: true, selectedCurrency: "PKR",
          charges: { lite_monthly: { chargeCurrency: "PKR",
            chargeAmountMinor: 143000, selectedCurrency: "PKR",
            estimateOnly: false } }
        })
      };
      return { ok: true, json: async () => ({
        ok: true, rates: { PKR: 280 }, detectedCurrency: "PKR" }) };
    }
  });
  await h.api.ensureChargeQuote();
  const exact = h.api.exactChargeFor("lite", "monthly");
  assert.ok(exact, "valid declaration applied");
  assert.equal(exact.chargeAmountMinor, 143000);
  assert.ok(fetches >= 1);
  const cached = JSON.parse(h.sessionStore.get("jevexaChargeQuote_PKR"));
  assert.equal(cached.charges.lite_monthly.chargeAmountMinor, 143000,
    "poisoned cache replaced");
});

test("r179 quote cache: poisoned server declaration never renders as price", async () => {
  const h = loadCurrency({
    storage: { jevexaCurrency: "PKR", jevexaCurrencyManual: "1" },
    fetchImpl: async url => {
      if (String(url).includes("charge-quote")) return {
        ok: true,
        json: async () => ({
          ok: true, selectedCurrency: "PKR",
          charges: { lite_monthly: { chargeCurrency: "XXX",
            chargeAmountMinor: 1, selectedCurrency: "PKR",
            estimateOnly: false } }
        })
      };
      return { ok: true, json: async () => ({
        ok: true, rates: { PKR: 280 }, detectedCurrency: "PKR" }) };
    }
  });
  await h.api.ensureChargeQuote();
  assert.equal(h.api.exactChargeFor("lite", "monthly"), null);
});

test("r179 email: every locale x type renders dir/subject/footer/timestamp", () => {
  const vars = {
    name: "Maaz", headline: "Faster chat", detail: "Chat is faster now.",
    plan: "Lite", credits: 100, creditsUsed: 250, balance: 750,
    threshold: 200, amountMinor: 500, currency: "USD",
    timestamp: "2027-01-02T12:00:00Z"
  };
  let count = 0;
  for (const locale of Object.keys(EMAIL_LOCALES)) {
    for (const type of EMAIL_TYPES) {
      const out = renderEmail({ type, locale, timezone: "Asia/Karachi",
        currency: "USD", vars });
      count++;
      assert.equal(out.dir, EMAIL_LOCALES[locale].dir, locale + "/" + type);
      assert.ok(out.subject.length > 0, locale + "/" + type + " subject");
      assert.ok(!/[\r\n]/.test(out.subject));
      assert.ok(out.html.includes('dir="' + out.dir + '"'));
      assert.ok(out.text.includes("Muhammad Maaz"), "footer identity");
      assert.ok(out.text.includes("Yazman, Punjab, Pakistan"), "footer place");
      assert.ok(out.text.includes("{{unsubscribe_url}}"), "unsubscribe placeholder");
      assert.ok(out.text.includes("UTC"), "UTC secondary line");
      assert.ok(out.text.includes("Asia/Karachi"), "account timezone line");
      assert.equal(out.missingFallbacks, 0, locale + "/" + type + " complete dict");
    }
  }
  assert.equal(count, 40);
});

test("r179 email: missing dictionary key falls back to English and is counted", () => {
  const saved = EMAIL_DICTIONARIES.de.credit_alert_heading;
  delete EMAIL_DICTIONARIES.de.credit_alert_heading;
  try {
    const out = renderEmail({ type: "credit_alert", locale: "de",
      timezone: "Europe/Berlin",
      vars: { name: "Maaz", balance: 10, threshold: 50, plan: "Pro" } });
    assert.equal(out.missingFallbacks, 1);
    assert.deepEqual(out.missingKeys, ["credit_alert_heading"]);
    assert.ok(out.html.includes(EMAIL_DICTIONARIES.en.credit_alert_heading));
  } finally {
    EMAIL_DICTIONARIES.de.credit_alert_heading = saved;
  }
});

test("r179 email: money via shared formatter, RTL locales, no send logic", () => {
  const de = renderEmail({ type: "welcome_credits", locale: "de",
    timezone: "Europe/Berlin", currency: "EUR",
    vars: { name: "Maaz", credits: 100, amountMinor: 484 } });
  assert.match(de.text, /4,84/);
  assert.ok(de.text.includes("€"));
  const kwd = renderEmail({ type: "credit_alert", locale: "ar",
    timezone: "Asia/Kuwait", currency: "KWD",
    vars: { name: "Maaz", balance: 10, threshold: 50, plan: "Lite",
      amountMinor: 1562 } });
  assert.equal(kwd.dir, "rtl");
  assert.ok(kwd.text.includes("1.562"), "KWD 3dp exact");
  assert.throws(() => renderEmail({ type: "nope" }), RangeError);
  const src = read("email-templates.mjs");
  assert.ok(!/fetch\(|RESEND|sendEmail|EMAIL_NOTIFICATIONS_ENABLED\s*=/.test(src),
    "pure renderer: no send logic, OFF flag untouched");
});

test("r179 privacy: currency storage copy matches sync truth", () => {
  const privacy = read("privacy-policy.html");
  assert.ok(privacy.includes("saved to your account preferences"));
  assert.ok(privacy.includes("auto-detected currency is not saved to your account"));
  assert.ok(privacy.includes("logging out clears the local copy"));
  assert.ok(!privacy.includes("stored only in your browser"));
});
