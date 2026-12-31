import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const LOCALE_FILES = {
  roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
  es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
};
const NEW_KEYS = [
  "Try 6 Free Tools — No Sign-up",
  "Open AI Chatbot",
  "Open Your Workspace"
];

async function loadLocale(code) {
  const src = await read(LOCALE_FILES[code]);
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.JEVEXA_I18N_LOCALES?.[code];
}

test("r117 hero guest: primary tries 6 free tools, secondary opens chatbot, no duplicate explore", async () => {
  const index = await read("index.html");
  const hero = index.slice(index.indexOf('class="hero-ctas"'), index.indexOf("flagship-preview"));
  // Guest static HTML (SEO / no-JS correct state)
  assert.match(hero, /href="#features" class="btn btn-primary btn-magnetic" data-hero-primary-cta/);
  assert.match(hero, /data-hero-primary-label>Try 6 Free Tools — No Sign-up<\/span>/);
  assert.match(hero, /href="\/tools\/ai-chatbot" class="btn btn-secondary btn-hero-explore" data-hero-chatbot-cta/);
  assert.match(hero, /<span>Open AI Chatbot<\/span>/);
  assert.ok(
    hero.indexOf("Try 6 Free Tools — No Sign-up") < hero.indexOf("Open AI Chatbot"),
    "primary CTA must come before chatbot secondary"
  );
  // Old confusing / duplicate hero entries are gone
  assert.doesNotMatch(hero, /Try free — no sign-up/);
  assert.doesNotMatch(hero, /Explore Live Tools/);
  assert.doesNotMatch(hero, /data-hero-guest-cta/);
  // Guest-only signup entry stays and is auth-managed (hidden when signed in)
  assert.match(hero, /data-auth-action="signup"/);
});

test("r117 hero signed-in: auth sync swaps primary to workspace, no sign-up wording", async () => {
  const script = await read("script.js");
  const start = script.indexOf("function syncAuthNavigation(user)");
  assert.ok(start > -1, "syncAuthNavigation must exist");
  const body = script.slice(start, script.indexOf("window.JEVEXA_WORKSPACE_OWNER", start));
  assert.match(body, /data-hero-primary-cta/);
  assert.match(body, /data-hero-primary-label/);
  assert.match(body, /signedIn \? 'Open Your Workspace' : 'Try 6 Free Tools — No Sign-up'/);
  assert.match(body, /setAttribute\('href', '#features'\)/);
});

test("r117 hero anti-flash: pending session hides guest primary until auth resolves", async () => {
  const css = await read("styles.css");
  assert.match(css, /\.jevexa-authenticated-pending \[data-hero-primary-cta\]\s*\{\s*visibility:\s*hidden/);
});

test("r117 i18n: new hero labels translated in every locale, key parity kept", async () => {
  const dicts = {};
  for (const code of Object.keys(LOCALE_FILES)) dicts[code] = await loadLocale(code);
  const base = Object.keys(dicts.roman_urdu).sort();
  for (const [code, dict] of Object.entries(dicts)) {
    assert.deepEqual(Object.keys(dict).sort(), base, `${code} key set differs`);
    for (const key of NEW_KEYS) {
      assert.equal(typeof dict[key], "string", `${code} missing "${key}"`);
      assert.ok(dict[key].trim().length > 0, `${code} "${key}" empty`);
      assert.notEqual(dict[key], key, `${code} "${key}" untranslated`);
    }
  }
});

test("r117 asset version bumped so immutable cache cannot serve stale r116", async () => {
  assert.match(await read("scripts/build-assets.mjs"), /ASSET_VERSION = "r158-20261231"/);
  assert.match(await read("index.html"), /r158-20261231/);
});
