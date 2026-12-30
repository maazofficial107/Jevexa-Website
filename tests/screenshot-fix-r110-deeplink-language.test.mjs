// r110 defect batch A: overlay deep links, language load reliability,
// full-screen Settings, settings persistence/honest errors.
// Behavioural harnesses run the shipped nav-auth.js / i18n.js in a vm
// with a fake DOM; script.js shell wiring is asserted structurally
// (same style as existing settings tests).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

// ---------- fake DOM helpers ----------
function fakeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => { if (force === undefined) { set.has(c) ? set.delete(c) : set.add(c); } else force ? set.add(c) : set.delete(c); },
    contains: (c) => set.has(c),
  };
}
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
function fakeElement() {
  return {
    style: { setProperty() {}, removeProperty() {} },
    classList: fakeClassList(),
    dataset: {},
    children: [],
    setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    removeChild(child) { this.children = this.children.filter((c) => c !== child); },
    remove() {}, click() { this.clicked = (this.clicked || 0) + 1; },
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener() {}, focus() {},
  };
}

// ---------- nav-auth deep link ----------
function loadNavAuth({ pathname = "/settings", signedIn = true, shell = true } = {}) {
  const timers = [];
  const intervals = [];
  const backdrop = fakeElement(); backdrop.style.display = "none";
  const loginModal = fakeElement();
  const drawerBtn = fakeElement();
  const elements = {
    jevexaAccountBackdrop: backdrop,
    loginModal: shell ? loginModal : null,
  };
  const assigned = [];
  const localStorage = fakeStorage(signedIn ? {
    "sb-test-auth-token": JSON.stringify({
      access_token: "tok", refresh_token: "ref",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "user-1", email: "free@example.com", user_metadata: {} },
    }),
  } : {});
  const sessionStorage = fakeStorage();
  const documentElement = fakeElement();
  documentElement.classList = fakeClassList();
  const sandbox = {
    console, URL, URLSearchParams, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    localStorage, sessionStorage,
    navigator: {},
    location: { pathname, search: "", origin: "https://jevexaai.com", assign: (u) => assigned.push(u) },
    document: {
      readyState: "complete",
      documentElement,
      head: fakeElement(),
      body: fakeElement(),
      getElementById: (id) => elements[id] ?? null,
      querySelector: (sel) => {
        if (sel.includes("data-account-drawer-action")) return shell ? drawerBtn : null;
        return null; // no .navbar .nav-actions in harness
      },
      querySelectorAll: () => [],
      createElement: () => fakeElement(),
      addEventListener() {},
    },
    fetch: async () => ({ ok: false, json: async () => ({}) }),
    AbortController,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval() {},
  };
  sandbox.window = sandbox;
  sandbox.window.location = sandbox.location;
  sandbox.window.localStorage = localStorage;
  sandbox.window.sessionStorage = sessionStorage;
  sandbox.window.setTimeout = sandbox.setTimeout;
  sandbox.window.setInterval = sandbox.setInterval;
  sandbox.window.clearInterval = sandbox.clearInterval;
  sandbox.window.addEventListener = () => {};
  sandbox.window.dispatchEvent = () => true;
  sandbox.window.requestAnimationFrame = (fn) => fn();
  vm.createContext(sandbox);
  return { sandbox, timers, intervals, backdrop, loginModal, drawerBtn, assigned, sessionStorage };
}

test("r110: signed-in /settings opens Settings even if login modal opened prematurely", () => {
  const h = loadNavAuth();
  let openCalls = 0;
  h.sandbox.window.JEVEXA_SETTINGS = {
    open() {
      openCalls += 1;
      if (openCalls === 1) h.loginModal.classList.add("open"); // session not restored yet
      else { h.loginModal.classList.remove("open"); h.backdrop.style.display = "flex"; }
    },
  };
  vm.runInContext(read("nav-auth.js"), h.sandbox);
  // Drain retry timers (old code aborted on the open login modal).
  for (let i = 0; i < 70 && h.timers.length; i++) h.timers.shift()();
  assert.equal(h.backdrop.style.display, "flex", "Settings overlay must open");
  assert.ok(openCalls >= 2, "must retry after premature login modal");
  assert.deepEqual(h.assigned, [], "signed-in user must not be bounced to login");
});

test("r110: signed-out /settings goes to login with return path preserved", () => {
  const h = loadNavAuth({ signedIn: false });
  h.sandbox.window.JEVEXA_SETTINGS = { open() { throw new Error("must not open signed-out"); } };
  vm.runInContext(read("nav-auth.js"), h.sandbox);
  assert.deepEqual(h.assigned, ["/login?next=%2Fsettings"]);
  assert.equal(h.sessionStorage.getItem("jevexa_return_to"), "/settings");
});

test("r110: nav-auth on the app shell does not render standalone account UI", () => {
  const h = loadNavAuth();
  const createdTags = [];
  const origCreate = h.sandbox.document.createElement;
  h.sandbox.document.createElement = (tag, ...a) => { createdTags.push(tag); return origCreate(tag, ...a); };
  h.sandbox.window.JEVEXA_SETTINGS = { open() { h.backdrop.style.display = "flex"; } };
  vm.runInContext(read("nav-auth.js"), h.sandbox);
  assert.equal(h.backdrop.style.display, "flex");
  // Only the appearance <style> may be created; no account menu/drawer DOM.
  assert.ok(createdTags.every((t) => t === "style"),
    `shell mode must not build nav-auth account/drawer UI, created: ${createdTags}`);
});

test("r110: shell script.js owns deep-link opening (nav-auth not loaded by index)", () => {
  const script = read("script.js");
  assert.match(script, /handleOverlayDeepLink/, "script.js deep-link handler");
  assert.match(script, /'\/settings': 'settings'/);
  assert.match(script, /'\/profile': 'profile'/);
  assert.match(script, /openSettingsView\(currentUser\)/);
  assert.match(script, /\/login\?next=' \+ encodeURIComponent\(path\)/, "signed-out return preserved");
  assert.match(script, /__JEVEXA_DEEP_LINK_HANDLED/, "shared guard with nav-auth fallback");
});

// ---------- i18n language load ----------
function loadI18n({ currentScriptSrc = "https://jevexaai.com/assets/js/i18n.min.js?v=r110-test" } = {}) {
  const scripts = [];
  const localStorage = fakeStorage();
  const documentElement = fakeElement();
  documentElement.setAttribute = function (k, v) { this[k] = v; };
  const sandbox = {
    console, Promise, Set, WeakMap, Map, Intl, Date, Error, Object, String, Number,
    localStorage,
    navigator: { languages: ["en-US"], language: "en-US" },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    MutationObserver: class { observe() {} },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    requestAnimationFrame: (fn) => fn(),
    setTimeout, clearTimeout,
    document: {
      currentScript: { src: currentScriptSrc },
      documentElement,
      head: { appendChild(el) { scripts.push(el); el.parentNode = this; }, removeChild() {} },
      body: null, // render() skips applyTo without body
      getElementById: () => null,
      createElement: () => fakeElement(),
      createTreeWalker: () => ({ nextNode: () => false, currentNode: null }),
    },
  };
  sandbox.window = sandbox;
  sandbox.window.dispatchEvent = () => true;
  sandbox.window.addEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(read("i18n.js"), sandbox);
  // Dictionary requests only: r132 ensureFont appends a font <link> in
  // parallel and render appends the RTL stylesheet; neither is a
  // dictionary load and neither may trigger one.
  const dictScripts = () => scripts.filter((el) => /i18n-[a-z-]+\.min\.js/.test(el.src || ""));
  return { sandbox, get scripts() { return dictScripts(); }, dictScripts, allHead: scripts, localStorage, documentElement, i18n: sandbox.window.JEVEXA_I18N };
}
const tick = () => new Promise((r) => setImmediate(r));

test("r110: Urdu load retries after a failed dictionary request and then succeeds", async () => {
  const h = loadI18n();
  const resultPromise = h.i18n.setLanguage("urdu");
  await tick();
  assert.equal(h.scripts.length, 1);
  assert.match(h.scripts[0].src, /i18n-urdu\.min\.js\?v=r110-test/, "dictionary version follows i18n script version");
  h.scripts[0].onerror(); // mobile connection drop
  await tick();
  assert.equal(h.scripts.length, 2, "must retry once");
  assert.match(h.scripts[1].src, /retry=/, "retry must cache-bust immutable asset cache");
  h.sandbox.window.JEVEXA_I18N_LOCALES = { urdu: { Settings: "ترتیبات" } };
  h.scripts[1].onload();
  const result = await resultPromise;
  assert.equal(result.ok, true);
  assert.equal(result.active, "urdu");
  assert.equal(h.documentElement.dir, "rtl");
  assert.equal(h.localStorage.getItem("jevexa_language"), "urdu", "preference persisted after success");
  // r132: parallel font load appends exactly one stylesheet link and
  // never a second dictionary request (setLanguage + render dedupe).
  assert.equal(h.allHead.filter((el) => /fonts\.googleapis\.com/.test(el.href || "")).length, 1);
});

test("r110: onload-without-dictionary failure is not cached forever", async () => {
  const h = loadI18n();
  const first = h.i18n.setLanguage("urdu");
  await tick();
  h.scripts[0].onload(); // bad cached response: no dictionary registered
  await tick();
  assert.equal(h.scripts.length, 2, "missing dictionary must retry cache-busted");
  h.scripts[1].onload(); // still missing -> honest failure
  const firstResult = await first;
  assert.equal(firstResult.ok, false);
  assert.equal(firstResult.active, "en", "stays on previous language");
  assert.equal(h.localStorage.getItem("jevexa_language"), "urdu", "r119: user choice persists even if dictionary load fails, so reload restores it");
  // A later explicit retry must make a fresh request (old code returned
  // the cached rejected promise instantly, forever).
  const second = h.i18n.setLanguage("urdu");
  await tick();
  assert.equal(h.scripts.length, 3, "retry after failure must re-request");
  h.sandbox.window.JEVEXA_I18N_LOCALES = { urdu: { Settings: "ترتیبات" } };
  h.scripts[2].onload();
  assert.equal((await second).ok, true);
});

test("r110: superseded language choice never applies out of order or false-fails", async () => {
  const h = loadI18n();
  const urduPromise = h.i18n.setLanguage("urdu");
  await tick();
  const enResult = await h.i18n.setLanguage("en");
  assert.equal(enResult.ok, true);
  h.sandbox.window.JEVEXA_I18N_LOCALES = { urdu: { Settings: "ترتیبات" } };
  h.scripts[0].onload(); // Urdu finishes after English was chosen
  const urduResult = await urduPromise;
  assert.equal(urduResult.ok, true, "superseded is not a failure toast");
  assert.equal(urduResult.superseded, true);
  assert.equal(h.i18n.getLanguage(), "en", "latest choice wins");
  assert.equal(h.documentElement.dir, "ltr");
});

// ---------- Settings full-screen + controls (script.js) ----------
test("r110: Settings opens full-screen on mobile and desktop, profile stays a card", () => {
  const script = read("script.js");
  assert.match(script, /function makeSettingsPanelFullScreen\(panel\)/);
  assert.match(script, /makeSettingsPanelFullScreen\(panel\)/, "applied on every Settings open");
  for (const decl of [
    /set\('width', '100%'\)/, /set\('height', '100dvh'\)/,
    /set\('max-height', '100dvh'\)/, /set\('border-radius', '0'\)/,
    /set\('margin', '0'\)/, /set\('max-width', 'none'\)/,
  ]) assert.match(script, decl);
  assert.match(script, /backdrop\.dataset\.mode === 'settings'[\s\S]{0,400}set\('padding', '0'\)/,
    "settings backdrop has no gutter padding");
  assert.match(script, /set\('overflow', 'hidden'\)/, "backdrop must not scroll/clip the panel");
  assert.match(script, /min-height', '0', 'important'/, "inner panes scroll, not the page");
});

test("r110: settings controls persist honestly (no fake toggles)", () => {
  const script = read("script.js");
  // Appearance: persist + verify + revert + honest error on storage failure.
  assert.match(script, /storage verify failed/);
  assert.match(script, /Setting could not be saved in this browser/);
  assert.match(script, /target\.checked = previousValue === 'true'/, "toggle reverts on failure");
  // Notification prefs: account write awaited, failure reverts (pre-existing, locked in).
  assert.match(script, /Notification preference could not be saved/);
  // Language failure toasts are errors, never confirmation-suppressed.
  assert.match(script, /langResult\.ok \? \{ confirmation: true \} : \{\}/);
  assert.match(script, /languageFailed\s*\n?\s*\? 'Saved, but the language could not load/,
    "personalization final toast keeps language failure visible");
  // Personalization language select reflects account-saved language.
  assert.match(script, /chatCustom\.language \|\| user\.user_metadata\?\.language/);
  // Profile + DP: crop, size/type validation, metadata save, everywhere avatar.
  assert.match(script, /openProfileDpCropDialog/);
  assert.match(script, /file\.size > 5 \* 1024 \* 1024/);
  assert.match(script, /meta\.avatar_url = pendingAvatar/);
  assert.match(script, /avatarInnerHtml\(updatedUser\)/, "DP refreshes in settings nav after save");
});
