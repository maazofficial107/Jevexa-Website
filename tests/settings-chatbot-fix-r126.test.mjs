import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const script = read("script.js");
const credits = read("credits.js");
const i18n = read("i18n.js");
const css = read("chat-flagship.css");
const index = read("index.html");

// r126 (1) light-theme menu contrast: dark layers pin option titles to
// #f2f2f2 / + rows to #ececec at two-ID specificity, beating the old
// light title rule — near-white on white in light menus (live r124).
test("r126: light menu titles/rows override dark pins at winning specificity", () => {
  assert.match(css, /#chatbotWindow\[data-chat-theme="light"\] #chatTierOptions \.chat-option-title/);
  assert.match(css, /#chatbotWindow\[data-chat-theme="light"\] #chatThinkingOptions \.chat-option-title/);
  assert.match(css, /#chatbotWindow\[data-chat-theme="light"\] \.chat-plus-menu :is\(#chatAttachButton,#chatWebSearchBtn,#chatToolButton\)\{color:#171717!important\}/);
  assert.match(css, /#chatbotWindow\[data-chat-theme="light"\] \.chat-plus-menu \.chat-web-search-label\{color:#171717!important\}/);
  assert.match(css, /#chatbotWindow\[data-chat-theme="light"\] \.chat-plus-menu \.chat-web-search-sub\{color:#5d5d5d!important\}/);
  // System-light gets a white menu surface to match its dark text.
  assert.match(css, /data-chat-theme="system"\] :is\(#chatTierOptions,#chatThinkingOptions,#chatPlusMenu\)\{background:#fff!important/);
  // Dark pins unchanged (dark theme untouched).
  assert.match(css, /#chatTierOptions \.chat-option-title\{[^}]*color:#f2f2f2!important/);
});

// r126 (2) partial localization: Settings tabs/headings/descriptive
// paragraphs + Guest/Free preview now in every dictionary, parity kept.
test("r126: settings descriptive strings localized in all 7 dictionaries", () => {
  const files = {
    roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js",
    hindi: "i18n-hindi.js", es: "i18n-es.js", fr: "i18n-fr.js",
    de: "i18n-de.js", ar: "i18n-ar.js"
  };
  const dicts = {};
  for (const [code, file] of Object.entries(files)) {
    const sandbox = { window: {} };
    vm.runInNewContext(read(file), sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES[code];
    assert.equal(Object.keys(dicts[code]).length, 1950, `${code} count`);
  }
  const keys = [
    "Settings categories", "Personalization & Memory",
    "Customize & Instructions", "Free preview", "Guest preview",
    "Choose the default engine, reasoning level, and startup preferences for new conversations.",
    "Facts and project details saved here persist across chats for your signed-in account, so Jevexa AI remembers your preferences without you repeating yourself.",
    "Choose your preferred response language mode. By default, Jevexa AI automatically detects and mirrors whatever language and script you write in.",
    "Shape the voice, reasoning depth, and delivery style of your assistant.",
    "Manage conversation history saving, portable exports, JSON backups, and permanent deletion.",
    "Adjust reading comfort, contrast, and review keyboard shortcuts."
  ];
  for (const [code, dict] of Object.entries(dicts)) {
    for (const key of keys) {
      assert.ok(key in dict, `${code} missing: ${key}`);
      assert.notEqual(dict[key], key, `${code} left untranslated: ${key}`);
    }
    // Guest Preview must not stay English in any locale.
    assert.notEqual(dict["Guest Preview"], "Guest Preview", `${code} Guest Preview`);
  }
  // The strings really are the Settings modal source strings.
  for (const key of keys.slice(0, 5)) {
    assert.ok(index.includes(key) || index.includes(key.replace(/&/g, "&amp;"))
      || credits.includes(key), `source missing ${key}`);
  }
  // Dynamic sidebar label goes through the dictionary, not raw English.
  assert.match(credits, /nameEl\.textContent = tr\('Guest Preview'\)/);
  assert.match(credits, /planEl\.textContent = tr\('Sign in'\)/); // r170 dedupe: guest tries live in bottom row only
});

// r126 (3a) window.currentUser was never assigned (lexical let), so
// every credits.js account-sync/language-heal path was dead.
test("r126: window.currentUser published confirmed-only, setter writes through", () => {
  assert.match(script, /Object\.defineProperty\(window, 'currentUser'/);
  assert.match(script, /currentUser\.id === authConfirmedUserId/);
  assert.match(script, /authConfirmedUserId = currentUser\?\.id \|\| null;/);
  // Behavioural: seeded-but-unconfirmed user reads null; confirmed reads
  // the user; credits-style window write updates the lexical binding.
  const sandbox = { window: {} };
  vm.runInNewContext(`
    let currentUser = { id: 'stale-uid' };
    let authConfirmedUserId = null;
    Object.defineProperty(window, 'currentUser', {
      configurable: true, enumerable: true,
      get() { return (currentUser?.id && currentUser.id === authConfirmedUserId) ? currentUser : null; },
      set(v) { currentUser = v || null; }
    });
    window.__seeded = window.currentUser;
    authConfirmedUserId = 'stale-uid';
    window.__confirmed = window.currentUser;
    window.currentUser = { id: 'stale-uid', user_metadata: { language: 'roman_urdu' } };
    window.__lexical = currentUser;
  `, sandbox);
  assert.equal(sandbox.window.__seeded, null);
  assert.equal(sandbox.window.__confirmed.id, "stale-uid");
  assert.equal(sandbox.window.__lexical.user_metadata.language, "roman_urdu");
});

// r126 (3b) applyAuthState paired value+timestamp; unconditional
// remote-Auto clause removed so newer explicit Auto can clear.
test("r126: applyAuthState pairs language value with its own timestamp", () => {
  assert.match(script, /const perUserLangAt = Number\(existing\._languageUpdatedAt\)/);
  assert.match(script, /const deviceWins = Boolean\(deviceLang && choiceAt > 0/);
  assert.match(script, /legacyLocalNonAuto/);
  assert.doesNotMatch(script, /savedLanguage === 'auto' && localLang !== 'auto'\)\) \{/);
  assert.doesNotMatch(script, /remote\.language === 'auto' && localLang !== 'auto'\)\) \{/);
  // Newer explicit remote clears device keys stamped at remoteAt.
  assert.match(script, /localStorage\.setItem\('jevexa_language_guest', savedLanguage\)/);
  assert.match(script, /localStorage\.setItem\('jevexa_language_updated_at', String\(remoteAt\)\)/);
  // Explicit chat choice stamps the language-only timestamp.
  assert.match(credits, /chatCustomSettings\._languageUpdatedAt = Date\.now\(\);/);
});

// r126 (3c) i18n boot trusts the guest key on divergence when a choice
// timestamp exists; never mirrors main over an explicit choice.
test("r126: i18n boot divergence trusts explicit guest choice", () => {
  assert.match(i18n, /legacyNorm && choiceAt > 0 && normalize\(saved\) !== legacyNorm/);
  assert.match(i18n, /legacyNorm !== normalize\(saved\) && choiceAt === 0/);
  const boot = (store) => {
    const localStorage = {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); }
    };
    const sandbox = {
      window: {}, localStorage,
      navigator: { languages: ["en"], language: "en" },
      document: {
        currentScript: { src: "https://jevexaai.com/assets/js/i18n.min.js?v=r175-20270102" },
        documentElement: { setAttribute() {} },
        head: { appendChild() {} },
        body: null,
        createElement: () => ({})
      },
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
      NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
      MutationObserver: undefined,
      requestAnimationFrame: (fn) => fn(),
      setTimeout, clearTimeout, Promise, Intl, Set, WeakMap, console
    };
    sandbox.window = sandbox;
    sandbox.window.dispatchEvent = () => {};
    sandbox.window.addEventListener = () => {};
    vm.runInNewContext(i18n, sandbox);
    return { store, pref: sandbox.window.JEVEXA_I18N.getPreference() };
  };
  // Explicit Auto (guest auto + timestamp) vs stale main Roman Urdu.
  let r = boot({ jevexa_language: "roman_urdu", jevexa_language_guest: "auto", jevexa_language_updated_at: "1000" });
  assert.equal(r.pref, "auto");
  assert.equal(r.store.jevexa_language, "auto");
  assert.equal(r.store.jevexa_language_guest, "auto");
  // Explicit Roman Urdu vs main overwritten to auto non-explicitly.
  r = boot({ jevexa_language: "auto", jevexa_language_guest: "roman_urdu", jevexa_language_updated_at: "1000" });
  assert.equal(r.pref, "roman_urdu");
  assert.equal(r.store.jevexa_language, "roman_urdu");
  // Legacy no-timestamp main non-Auto still mirrors to guest.
  r = boot({ jevexa_language: "en", jevexa_language_guest: "auto" });
  assert.equal(r.pref, "en");
  assert.equal(r.store.jevexa_language_guest, "en");
});

// r126 (3d) Done with displayed Auto + stored divergence heals.
test("r126: Done heals stored/displayed language divergence", () => {
  assert.match(credits, /storedLanguageChoice\(\) !== chatCustomSettings\.language/);
  assert.match(credits, /const langDiverged = storedLanguageChoice\(\)/);
  assert.match(credits, /const changed = langDiverged \|\|/);
});
