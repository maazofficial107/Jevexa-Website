import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import vm from "node:vm";
import worker from "../worker.js";
import { settledUsage } from "./credit-fixtures.mjs";

const readAsset = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");
const exists = async (rel) => { try { await access(new URL(`../${rel}`, import.meta.url)); return true; } catch { return false; } };

const LOCALES = ["roman_urdu", "urdu", "hindi", "es", "fr", "de", "ar"];
const LOCALE_FILES = {
  roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
  es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
};

async function loadLocale(code) {
  const src = await readAsset(LOCALE_FILES[code]);
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.JEVEXA_I18N_LOCALES?.[code];
}

test("i18n engine exists with registry, RTL metadata and allowlist", async () => {
  assert.equal(await exists("i18n.js"), true, "i18n.js must exist (UI localization layer was missing)");
  const src = await readAsset("i18n.js");
  for (const code of ["auto", "en", ...LOCALES]) assert.match(src, new RegExp(`["']?${code}["']?\\s*:`), `registry missing ${code}`);
  assert.match(src, /urdu:\s*\{[^}]*dir:\s*"rtl"/, "urdu must be rtl");
  assert.match(src, /ar:\s*\{[^}]*dir:\s*"rtl"/, "ar must be rtl");
  assert.match(src, /roman_urdu:\s*\{[^}]*dir:\s*"ltr"/, "roman_urdu must stay ltr");
  assert.match(src, /jevexa_language/, "persistence key");
  assert.match(src, /jevexa-language-changed/, "change event for dynamic renderers");
  assert.match(src, /documentElement\.dir|documentElement\.setAttribute\(["']dir/, "sets html dir");
  assert.match(src, /documentElement\.lang|documentElement\.setAttribute\(["']lang/, "sets html lang");
});

test("every locale dictionary has the exact same key set (measured coverage)", async () => {
  const dicts = {};
  for (const code of LOCALES) {
    dicts[code] = await loadLocale(code);
    assert.ok(dicts[code] && typeof dicts[code] === "object", `${code} dictionary missing`);
  }
  const base = Object.keys(dicts.roman_urdu).sort();
  assert.ok(base.length >= 120, `round-1 dictionary too small: ${base.length} keys`);
  for (const code of LOCALES) {
    assert.deepEqual(Object.keys(dicts[code]).sort(), base, `${code} key set differs from base`);
    for (const [k, v] of Object.entries(dicts[code])) {
      assert.equal(typeof v, "string", `${code} ${k} not a string`);
      assert.ok(v.trim().length > 0, `${code} ${k} empty`);
    }
  }
  // Brand / prices / credits numbers never translated away; thinking subtitles present as keys
  for (const sub of ["Ultra-Fast Responses", "Efficient Reasoning", "Balanced Performance", "Advanced Reasoning", "Longest Reasoning"]) {
    assert.ok(base.includes(sub), `thinking subtitle key missing: ${sub}`);
  }
  for (const code of LOCALES) {
    assert.match(dicts[code]["Sign in"], /\S/);
    assert.notEqual(dicts[code]["Sign in"], "Sign in", `${code} Sign in untranslated`);
    assert.notEqual(dicts[code]["New chat"], "New chat", `${code} New chat untranslated`);
  }
});

test("all root pages load i18n engine before app scripts", async () => {
  const pages = ["index", "404", "about", "admin", "blog", "checkout", "contact", "pricing",
    "privacy-policy", "disclaimer", "refund-policy", "security", "service-delivery-policy", "terms", "media-kit"];
  for (const page of pages) {
    const html = await readAsset(`${page}.html`);
    assert.match(html, /\/assets\/js\/i18n\.min\.js\?v=/, `${page}.html does not load i18n`);
  }
});

test("build stages i18n modules", async () => {
  const build = await readAsset("scripts/build-assets.mjs");
  assert.match(build, /"i18n\.js"/);
  for (const f of Object.values(LOCALE_FILES)) assert.ok(build.includes(`"${f}"`), `build missing ${f}`);
});

// ---- Worker language allowlist + precedence (via real API, mocked providers) ----
const userId = "33333333-3333-4333-8333-333333333333";
const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  GROQ_API_KEY: "unit-groq"
};
function makeChatReq(body) {
  const requestId = crypto.randomUUID();
  return new Request("https://jevexaai.com/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer unit", "Idempotency-Key": requestId },
    body: JSON.stringify({ requestId, tier: "lite", thinkingLevel: "low", ...body })
  });
}
async function chatWith(body, captured) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 500 }]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") return Response.json([{ fixed_credits: 1, enabled: true, integration_status: "available" }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 499 });
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options, 500);
    if (url.hostname === "api.groq.com") {
      captured.push(JSON.parse(options.body).messages[0].content);
      return Response.json({ choices: [{ message: { content: "ok" } }], usage: { total_tokens: 10 } });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  };
  try { return await worker.fetch(makeChatReq(body), baseEnv); }
  finally { globalThis.fetch = originalFetch; }
}

test("worker allowlist: injected language/tone/behavior strings never reach system prompt", async () => {
  const captured = [];
  const evil = "zqxjkvb-injected-directive";
  const r = await chatWith({
    message: "Hello, what is 2+2?",
    customSettings: { language: evil, tone: evil, behavior: evil, codeDepth: evil }
  }, captured);
  assert.equal(r.status, 200);
  assert.ok(captured.length >= 1);
  assert.ok(!captured[0].toLowerCase().includes(evil), "arbitrary customSettings string interpolated into prompt");
});

test("worker precedence: settings language beats sticky history switch; current explicit switch wins", async () => {
  const captured = [];
  // History said switch to English, but user later set Preferred language = Urdu in settings.
  const r1 = await chatWith({
    message: "aur iski example do",
    history: [{ role: "user", text: "ab se English mein baat karo" }, { role: "assistant", text: "Sure." }],
    customSettings: { language: "urdu" }
  }, captured);
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.detectedLanguage, "urdu", "settings language must outrank stale sticky history");
  // Current explicit request still wins over settings.
  const r2 = await chatWith({
    message: "ab se English mein baat karo, what is a closure?",
    customSettings: { language: "urdu" }
  }, captured);
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.detectedLanguage, "en", "current explicit switch must win over settings");
});

test("worker: one-off 'explain this in X' does not become sticky; switch back to auto restores mirroring", async () => {
  const captured = [];
  const r1 = await chatWith({
    message: "aur example do",
    history: [{ role: "user", text: "explain this in Spanish please" }, { role: "assistant", text: "Claro." }],
    customSettings: { language: "auto" }
  }, captured);
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.notEqual(d1.detectedLanguage, "es", "one-off request must not stick");
  const r2 = await chatWith({
    message: "mujhe batao ye kya hai",
    history: [
      { role: "user", text: "ab se English mein baat karo" },
      { role: "assistant", text: "Sure." },
      { role: "user", text: "switch back to auto" },
      { role: "assistant", text: "ok" }
    ],
    customSettings: { language: "auto" }
  }, captured);
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.detectedLanguage, "roman_urdu", "auto must mirror again, not stay on old switch");
});
