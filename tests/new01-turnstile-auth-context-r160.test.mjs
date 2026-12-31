// NEW-01 + NEW-02 (r160) regressions.
// NEW-01: auth/checkout single-shot Turnstile copy is context-aware
// (login/signup/forgot/checkout), never guest "sign in free / press
// Retry" copy; cancellation rejects with code 'turnstile_cancelled';
// widget error/expired/timeout/blank recreates in-dialog (bounded 2)
// instead of terminal-failing; guest chat/content copy is unchanged.
// NEW-02: content.js session failure attempts Supabase recovery once,
// retries getSession once, then shows contextual Retry; known server
// error strings route through t() (unknown passes through).
// Harness extends tests/turnstile-loop2-regressions.test.mjs fake DOM.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = name => fs.readFileSync(new URL("../" + name, import.meta.url), "utf8");

// ---------- fake DOM + fake Turnstile API (loop2 pattern) ----------
class FakeHTMLElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.clientWidth = 400;
    this.isConnected = false;
    this.open = false;
    this.textContent = "";
    this._attrs = new Map();
    this._qs = new Map();
    this._listeners = new Map();
    const classes = new Set();
    this.classList = {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      contains: c => classes.has(c)
    };
  }
  set innerHTML(v) { this._html = v; }
  get innerHTML() { return this._html || ""; }
  setAttribute(k, v) { this._attrs.set(k, String(v)); }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  removeAttribute(k) { this._attrs.delete(k); }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener() {}
  dispatch(type, event = {}) {
    for (const fn of [...(this._listeners.get(type) || [])]) fn(event);
  }
  appendChild(child) { child.isConnected = true; this.children.push(child); return child; }
  replaceChildren() { this.replaced = (this.replaced || 0) + 1; this.children = []; }
  remove() { this.isConnected = false; }
  querySelector(sel) {
    if (sel === "iframe") return null; // blank widget: never paints
    if (!this._qs.has(sel)) {
      const el = new FakeHTMLElement(sel === "button" ? "button" : "div");
      el.isConnected = true;
      this._qs.set(sel, el);
    }
    return this._qs.get(sel);
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
}

// behaviour(renderIndex, opts) decides each render: 'token' (default),
// 'blank' (no callback, no iframe), or a callback name to fire.
function makeApi(behaviour) {
  const api = {
    renders: [], removes: [], widgets: new Map(), _n: 0,
    render(mount, opts) {
      const id = "w" + (++api._n);
      api.renders.push({ id, action: opts.action, opts });
      api.widgets.set(id, opts);
      const action = behaviour ? behaviour(api._n, opts) : "token";
      if (action === "token") {
        queueMicrotask(() => opts.callback(`token-${opts.action}-${id}`));
      } else if (action && action !== "blank") {
        queueMicrotask(() => opts[action]?.("600010"));
      }
      return id;
    },
    reset() {},
    execute(id) {
      const opts = api.widgets.get(id);
      queueMicrotask(() => opts.callback(`token-${opts.action}-${id}`));
    },
    remove(id) { api.removes.push(id); }
  };
  return api;
}

let importSeq = 0;
async function freshTurnstile(behaviour, { persistent = true } = {}) {
  const api = makeApi(behaviour);
  if (!persistent) { delete api.reset; delete api.execute; }
  const body = new FakeHTMLElement("body");
  body.isConnected = true;
  const active = new FakeHTMLElement("input");
  active.isConnected = true;
  globalThis.HTMLElement = FakeHTMLElement;
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  globalThis.localStorage = { getItem: () => null };
  globalThis.document = {
    body,
    head: new FakeHTMLElement("head"),
    documentElement: new FakeHTMLElement("html"),
    activeElement: active,
    createElement: tag => new FakeHTMLElement(tag),
    getElementById: () => null
  };
  globalThis.window = {
    innerWidth: 1024,
    turnstile: api,
    JEVEXA_SUPABASE_CONFIG: {
      turnstileEnabled: true,
      turnstileAuthEnabled: true,
      turnstileSiteKey: "test-site-key"
    },
    addEventListener() {},
    dispatchEvent() {}
  };
  const mod = await import(`../turnstile.js?new01=${++importSeq}`);
  const dialog = () => body.children[body.children.length - 1];
  const status = () => dialog().querySelector('p[role="status"]').textContent;
  return { mod, api, body, dialog, status };
}

// Capture timers so the 5s blank watchdog can be fired synchronously.
async function withFakeTimers(fn) {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (cb, delay) => {
    const t = { cb, delay, cleared: false };
    timers.push(t);
    return t;
  };
  globalThis.clearTimeout = t => { if (t && typeof t === "object") t.cleared = true; };
  const fire = delay => {
    for (const t of timers.filter(x => x.delay === delay && !x.cleared)) {
      t.cleared = true;
      t.cb();
    }
  };
  try {
    return await fn({ timers, fire });
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

test("NEW-01 login blank widget: login copy (no sign-in-free), second render, token resolves", async () => {
  await withFakeTimers(async ({ fire }) => {
    const { mod, api, status } = await freshTurnstile(
      n => (n === 1 ? "blank" : "token"));
    const pending = mod.requestTurnstileToken("auth", undefined, { context: "login" });
    await flush();
    assert.equal(api.renders.length, 1);
    assert.equal(status(),
      "Complete the security check below to log in. Your details are kept.");
    fire(5000); // blank-widget watchdog
    assert.equal(status(),
      "The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Login again.");
    assert.doesNotMatch(status(), /sign in free/i);
    assert.doesNotMatch(status(), /press Retry/);
    assert.equal(api.renders.length, 2, "widget recreated in-dialog");
    assert.deepEqual(api.removes, ["w1"]);
    assert.match(await pending, /^token-auth-w2$/);
  });
});

test("NEW-01 signup blank widget: Create Account copy, no sign-in-free", async () => {
  await withFakeTimers(async ({ fire }) => {
    const { mod, api, status } = await freshTurnstile(
      n => (n === 1 ? "blank" : "token"));
    const pending = mod.requestTurnstileToken("auth", undefined, { context: "signup" });
    await flush();
    assert.match(status(), /create your account/);
    fire(5000);
    assert.equal(status(),
      "The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Create Account again.");
    assert.doesNotMatch(status(), /sign in free/i);
    assert.equal(api.renders.length, 2);
    assert.match(await pending, /^token-auth-w2$/);
  });
});

test("NEW-01 forgot + checkout copy names Send Reset Link / checkout, never Retry", async () => {
  for (const [context, expected] of [
    ["forgot", /press Send Reset Link again/],
    ["checkout", /continue to checkout again/]
  ]) {
    const { mod, api, status } = await freshTurnstile(
      n => (n === 1 ? "error-callback" : "token"));
    const pending = mod.requestTurnstileToken("auth", undefined, { context });
    await flush();
    assert.match(status(), expected, context);
    assert.doesNotMatch(status(), /sign in free|press Retry/i, context);
    assert.equal(api.renders.length, 2, `${context} recreated in-dialog`);
    assert.match(await pending, /^token-auth-w2$/);
  }
});

test("NEW-01 widget error recreates in-dialog; expired/timeout bounded at 2 recreations then terminal login copy", async () => {
  // error -> recreate -> token
  {
    const { mod, api, status } = await freshTurnstile(
      n => (n === 1 ? "error-callback" : "token"));
    const pending = mod.requestTurnstileToken("auth", undefined, { context: "login" });
    await flush();
    assert.match(status(), /press Login again/);
    assert.equal(api.renders.length, 2);
    assert.match(await pending, /^token-auth-w2$/);
  }
  // expired, timeout, error: 2 recreations, then terminal context copy
  {
    const seq = ["expired-callback", "timeout-callback", "error-callback"];
    const { mod, api } = await freshTurnstile(n => seq[n - 1] || "blank");
    await assert.rejects(
      mod.requestTurnstileToken("auth", undefined, { context: "login" }),
      err => {
        assert.equal(err.message,
          "Security check failed or expired. Your details are kept — press Login again to retry.");
        assert.doesNotMatch(err.message, /sign in free|press Retry/i);
        return true;
      });
    assert.equal(api.renders.length, 3, "initial + exactly 2 recreations");
  }
});

test("NEW-01 cancel rejects with code turnstile_cancelled (button and abort)", async () => {
  {
    const { mod, dialog } = await freshTurnstile(() => "blank");
    const pending = mod.requestTurnstileToken("auth", undefined, { context: "login" });
    await flush();
    dialog().querySelector("button").dispatch("click");
    await assert.rejects(pending, err => {
      assert.equal(err.code, "turnstile_cancelled");
      assert.equal(err.message, "Security check cancelled.");
      return true;
    });
  }
  {
    const { mod } = await freshTurnstile(() => "blank");
    const ctrl = new AbortController();
    const pending = mod.requestTurnstileToken("auth", ctrl.signal, { context: "signup" });
    await flush();
    ctrl.abort();
    await assert.rejects(pending, err => err.code === "turnstile_cancelled");
  }
});

test("NEW-01 chat guest copy unchanged (single-shot fallback + persistent guest strings)", async () => {
  await withFakeTimers(async ({ fire }) => {
    // No reset/execute -> chat uses single-shot with guest context.
    const { mod, api, status } = await freshTurnstile(
      n => (n === 1 ? "blank" : "token"), { persistent: false });
    const pending = mod.requestTurnstileToken("chat");
    await flush();
    assert.equal(status(), "Complete the check to continue.");
    fire(5000);
    assert.equal(status(),
      "The security check hit a problem and is reloading. Your request is kept. Sign in free to continue if it keeps failing.");
    assert.equal(api.renders.length, 2);
    assert.match(await pending, /^token-chat-w2$/);
  });
  // Persistent guest flow strings byte-unchanged (blank + recovery).
  const src = read("turnstile.js");
  const guest = "state.instruction.textContent = 'The security check hit a problem and is reloading. Your request is kept. Sign in free to continue if it keeps failing.';";
  assert.equal(src.split(guest).length - 1, 2, "both guest instruction sites unchanged");
});

test("NEW-01 threading + neutral cancel + load wording (source contract)", () => {
  const script = read("script.js");
  const checkout = read("checkout.js");
  const turnstile = read("turnstile.js");
  const types = read("types/turnstile.d.ts");
  // Context threaded from all call sites through the wrapper.
  assert.match(script, /authCaptchaOptions\('login'\)/);
  assert.match(script, /authCaptchaOptions\('signup'\)/);
  assert.match(script, /authCaptchaOptions\('forgot'\)/);
  assert.match(script, /function requestTurnstileToken\(action, signal, options = \{\}\)/);
  assert.match(script, /challenge\.requestTurnstileToken\(action, signal, options\)/);
  assert.match(checkout, /\{ context: 'checkout' \}/);
  assert.match(turnstile, /\{ explicit = true, context \} = \{\}/);
  assert.match(turnstile, /requestSingleShotToken\(api, config\.turnstileSiteKey, action, signal, resolvedContext\)/);
  assert.match(types, /context\?: "login" \| "signup" \| "forgot" \| "checkout" \| "guest" \| "auth"/);
  // Cancel is neutral inline info, no red toast, credentials kept.
  assert.match(script, /showAuthMessage\(getFriendlyAuthError\(error, 'login'\), 'info'\)/);
  assert.match(script, /showAuthMessage\(getFriendlyAuthError\(error, 'signup'\), 'info'\)/);
  assert.match(script, /isTurnstileCancelled\(err\) \? 'info' : 'error'/);
  assert.match(script, /if \(type !== 'info'\) showToast\(message\);/);
  assert.match(checkout, /e\?\.code === 'turnstile_cancelled'/);
  // Auth load failure names the resubmit action, never press Retry.
  assert.doesNotMatch(script, /authTurnstileCopy\(options\?\.context\)\.loadFailed[\s\S]{0,200}press Retry/);
  assert.match(turnstile, /turnstileLoadError\('script-load', resolvedContext\)/);
  // QA-N06: no routine verifying text added on checkout.
  assert.doesNotMatch(checkout, /Verifying security check/);
  // 120s overall bound + token validation kept.
  assert.match(turnstile, /setTimeout\(\(\) => fail\('single-shot-timeout'\), 120000\)/);
  assert.match(turnstile, /token\.length <= 2048/);
});

test("NEW-02 content session recovery + server-error t() routing (source contract)", () => {
  const content = read("content.js");
  assert.match(content, /await window\.JEVEXA_ATTEMPT_SUPABASE_RECOVERY\(\)/);
  // Recovery, then exactly one getSession retry.
  const getSession = content.slice(content.indexOf("async function getSession()"),
    content.indexOf("function serverErrorText"));
  assert.equal((getSession.match(/getSessionOnce\(\)/g) || []).length, 2);
  // Still failing in submit -> contextual Retry naming the kept brief.
  assert.match(content, /showContentRetry\(formSnapshot\(\)\)/);
  // Known server strings via t() exact lookup, unknown passes through.
  assert.match(content, /function serverErrorText\(message, fallback\) \{\s*return \(typeof message === 'string' && message\.trim\(\)\) \? t\(message\) : fallback;/);
  assert.match(content, /serverErrorText\(payload\?\.error,/);
  assert.match(content, /serverErrorText\(payload\.error,/);
  assert.doesNotMatch(content, /return payload\?\.error \|\|/);
  assert.doesNotMatch(content, /setStatus\(payload\.error \|\|/);
});

test("NEW-01 i18n: every new context string in all 7 dictionaries, exact parity", async () => {
  const vm = await import("node:vm");
  const files = {
    roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
    es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
  };
  const dicts = {};
  for (const [code, file] of Object.entries(files)) {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(read(file), sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES[code];
    assert.ok(dicts[code], `${code} dictionary missing`);
  }
  const base = Object.keys(dicts.roman_urdu).sort();
  for (const code of Object.keys(files)) {
    assert.deepEqual(Object.keys(dicts[code]).sort(), base, `${code} parity`);
  }
  const keys = [
    "Complete the security check below to log in. Your details are kept.",
    "The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Login again.",
    "The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Create Account again.",
    "The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Send Reset Link again.",
    "The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and continue to checkout again.",
    "Security check failed or expired. Your details are kept — press Login again to retry.",
    "Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Login again.",
    "Security check cancelled — your details are kept. Press Login again when you're ready.",
    "Security check cancelled — your details are kept. Press Create Account again when you're ready.",
    "Security check cancelled — your details are kept. Press Send Reset Link again when you're ready.",
    "Security check cancelled — your details are kept. Continue to checkout again when you're ready.",
    "Security check cancelled.",
    "Security check failed or expired. Please try again.",
    "Security check unavailable. Please try again.",
    "Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry."
  ];
  for (const key of keys) {
    for (const code of Object.keys(files)) {
      assert.ok(key in dicts[code], `${code} missing ${JSON.stringify(key)}`);
      assert.ok(dicts[code][key].trim().length > 0, `${code} empty ${JSON.stringify(key)}`);
      if (["urdu", "hindi", "ar"].includes(code)) {
        assert.notEqual(dicts[code][key], key, `${code} untranslated ${JSON.stringify(key)}`);
      }
    }
  }
});
