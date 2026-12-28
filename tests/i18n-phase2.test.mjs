import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const readAsset = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");
const LOCALES = ["roman_urdu", "urdu", "hindi", "es", "fr", "de", "ar"];
const LOCALE_FILES = {
  roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
  es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
};
const LEGAL_NOTE = "Note: Headings are translated for convenience. The full legal text below is in English, and the English version controls in case of any difference.";

async function loadAll() {
  const dicts = {};
  for (const code of LOCALES) {
    const src = await readAsset(LOCALE_FILES[code]);
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES?.[code];
    assert.ok(dicts[code], `${code} dictionary missing`);
  }
  return dicts;
}

test("phase-2: parity across all locales and expanded beyond round-1 332 keys", async () => {
  const dicts = await loadAll();
  const base = Object.keys(dicts.roman_urdu).sort();
  assert.ok(base.length > 332, `phase-2 must expand past round-1 332, got ${base.length}`);
  for (const code of LOCALES) {
    assert.deepEqual(Object.keys(dicts[code]).sort(), base, `${code} key set differs`);
    for (const [k, v] of Object.entries(dicts[code])) {
      assert.equal(typeof v, "string", `${code} ${k} not a string`);
      assert.ok(v.trim().length > 0, `${code} ${k} empty`);
    }
  }
});

test("phase-2: sample strings from every surface present and translated in each locale", async () => {
  const dicts = await loadAll();
  const samples = {
    legal: ["1. Acceptance of Terms", "2. Plain-Language 7-Day Refund Eligibility",
      "5. How to Request a Refund", "Return & Refund Policy", "Security & Data Protection"],
    blog: ["Read Guide →", "← All Blog Guides",
      "Understanding JEVEXA Credits: Free, Lite, Pro, Max, and Ultra", "Published {date} · Pricing"],
    admin: ["Admin Control Center", "Support Tickets", "Billing Alerts",
      "Authenticator verification", "No support tickets yet.", "Enter admin email"],
    tools: ["Generate content", "Save Contact", "Extract Structured Data",
      "Generate Post Draft & Ideas", "Run Workflow", "Download Clean CSV",
      "Generate 3-Step Sequence", "Generate Executive Forecast", "Save pending member",
      "Back to Studio", "Close workspace"],
    support: ["AI ASSISTANT & HUMAN SUPPORT", "Contact Human Support (Maaz)",
      "Ask the AI assistant a question…", "Send & Notify Maaz"],
    toasts_worker: ["Copied to clipboard", "Your session expired. Please sign in again.",
      "Insufficient credits. The hold was released.", "Authentication required.",
      "Payment verified! Your credits have been added."]
  };
  for (const [surface, keys] of Object.entries(samples)) {
    for (const key of keys) {
      for (const code of LOCALES) {
        assert.ok(key in dicts[code], `${surface}: ${code} missing "${key}"`);
        // Script locales must never leave a phase-2 sample in English.
        if (["urdu", "hindi", "ar"].includes(code)) {
          assert.notEqual(dicts[code][key], key, `${surface}: ${code} left "${key}" untranslated`);
        }
      }
    }
  }
});

test("phase-2: legal English-controlling note present and translated in every locale", async () => {
  const dicts = await loadAll();
  for (const code of LOCALES) {
    assert.ok(LEGAL_NOTE in dicts[code], `${code} missing legal controlling note`);
    assert.notEqual(dicts[code][LEGAL_NOTE], LEGAL_NOTE, `${code} legal note untranslated`);
    // Latin-script locales keep the word "English"; script locales use their
    // native word for the English language, so only length is asserted there.
    const englishWord = { roman_urdu: /English/, es: /inglés/, fr: /anglais/, de: /Englisch/ }[code];
    if (englishWord) {
      assert.match(dicts[code][LEGAL_NOTE], englishWord, `${code} legal note must name English as controlling`);
    } else {
      assert.ok(dicts[code][LEGAL_NOTE].length > 40, `${code} legal note too short to carry the warning`);
    }
  }
});

test("phase-2: prices, credits, plan and brand strings never altered; Latin digits kept", async () => {
  const dicts = await loadAll();
  // Every number in a source key must survive verbatim in every translation.
  for (const code of LOCALES) {
    for (const [k, v] of Object.entries(dicts[code])) {
      const nums = k.match(/\d[\d,]*\.?\d*/g) || [];
      for (const n of nums) {
        assert.ok(v.includes(n), `${code}: number ${n} altered in "${k}" -> "${v}"`);
      }
      assert.ok(!/[٠-٩۰-۹०-९]/.test(v), `${code}: non-Latin digits in "${k}" -> "${v}"`);
      if (k.includes("JEVEXA")) assert.ok(v.includes("JEVEXA"), `${code}: brand dropped in "${k}"`);
      if (k.includes("support@jevexaai.com")) {
        assert.ok(v.includes("support@jevexaai.com"), `${code}: support email altered in "${k}"`);
      }
    }
  }
  // Spot-check exact live price/credit strings from round-1 stay intact.
  for (const code of LOCALES) {
    // Amount and currency must both survive (fr writes "5 $" in round-1).
    assert.ok(dicts[code]["$5 · Buy once"].includes("$") && dicts[code]["$5 · Buy once"].includes("5"));
    assert.ok(dicts[code]["$25 · Buy once"].includes("$") && dicts[code]["$25 · Buy once"].includes("25"));
    assert.match(dicts[code]["{count} credits left"], /\{count\}/);
    assert.match(dicts[code]["Published {date} · Pricing"], /\{date\}/);
  }
});
