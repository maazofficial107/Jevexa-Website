// Loop2 Turnstile blockers A+B regressions.
// A: cross-action token/widget reuse vs exact-action server binding
//    (chat/content/auth mismatch = 403 invalid-context). Behavioural
//    tests drive turnstile.js against a fake DOM + fake Turnstile API
//    whose tokens encode the action baked in at render time.
// B: split _headers CSP surfaces on 304 — the worker must overwrite
//    it with the single worker CSP (incl. challenges frame/connect).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import worker from "../worker.js";

const read = name => fs.readFileSync(new URL("../" + name, import.meta.url), "utf8");

// ---------- fake DOM + fake Turnstile API ----------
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
  addEventListener() {}
  removeEventListener() {}
  appendChild(child) { child.isConnected = true; this.children.push(child); return child; }
  replaceChildren() { this.replaced = (this.replaced || 0) + 1; this.children = []; }
  remove() { this.isConnected = false; }
  querySelector(sel) {
    if (sel === "iframe") return null;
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

function makeApi() {
  const api = {
    renders: [], resets: [], removes: [], executes: [], widgets: new Map(), _n: 0,
    render(mount, opts) {
      const id = "w" + (++api._n);
      api.renders.push({ id, action: opts.action, execution: opts.execution, appearance: opts.appearance });
      api.widgets.set(id, opts);
      // Managed widgets (visible escalation / auth single-shot) issue a
      // token on render; the invisible fast path waits for execute().
      if (opts.execution !== "execute") {
        queueMicrotask(() => opts.callback(`token-${opts.action}-${id}`));
      }
      return id;
    },
    execute(id) {
      api.executes.push(id);
      const opts = api.widgets.get(id);
      queueMicrotask(() => opts.callback(`token-${opts.action}-${id}`));
    },
    reset(id) { api.resets.push(id); },
    remove(id) { api.removes.push(id); }
  };
  return api;
}

let importSeq = 0;
async function freshTurnstile() {
  const api = makeApi();
  const body = new FakeHTMLElement("body");
  body.isConnected = true;
  const active = new FakeHTMLElement("textarea");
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
  const mod = await import(`../turnstile.js?loop2=${++importSeq}`);
  return { mod, api };
}

// ---------- Blocker A: action-matched cache ----------
test("A1 content prewarm mints a content token; chat cannot consume it, content can (once)", async () => {
  const { mod, api } = await freshTurnstile();
  await mod.prewarmChatTurnstile("content");
  assert.deepEqual(api.renders.map(r => r.action), ["content"]);
  // Mismatched consume is refused AND leaves the token for its surface.
  assert.equal(mod.consumeCachedTurnstileToken("chat"), undefined);
  assert.equal(mod.consumeCachedTurnstileToken("auth"), undefined);
  const token = mod.consumeCachedTurnstileToken("content");
  assert.match(token, /^token-content-/);
  assert.equal(mod.consumeCachedTurnstileToken("content"), undefined, "single-use");
});

test("A2 chat prewarm then content request: no chat token handed over, widget removed + re-rendered as content (no reset reuse)", async () => {
  const { mod, api } = await freshTurnstile();
  await mod.prewarmChatTurnstile("chat");
  assert.deepEqual(api.renders.map(r => r.action), ["chat"]);

  const token = await mod.requestTurnstileToken("content");
  assert.match(token, /^token-content-/, "fresh token is bound to content, not the cached chat token");
  assert.deepEqual(api.renders.map(r => r.action), ["chat", "content"], "fresh render for the new action");
  assert.deepEqual(api.removes, ["w1"], "old-action widget removed");
  assert.deepEqual(api.resets, [], "reset/execute reuse of the chat widget must not happen");
  // The untouched cached chat token is still valid for chat.
  assert.match(mod.consumeCachedTurnstileToken("chat"), /^token-chat-/);
});

test("A3 symmetric: content prewarm then chat request re-renders as chat", async () => {
  const { mod, api } = await freshTurnstile();
  await mod.prewarmChatTurnstile("content");
  const token = await mod.requestTurnstileToken("chat");
  assert.match(token, /^token-chat-/);
  assert.deepEqual(api.renders.map(r => r.action), ["content", "chat"]);
  assert.deepEqual(api.removes, ["w1"]);
  assert.deepEqual(api.resets, []);
  assert.match(mod.consumeCachedTurnstileToken("content"), /^token-content-/);
});

test("A4 same-action reuse still resets + executes the existing widget (fast path preserved)", async () => {
  const { mod, api } = await freshTurnstile();
  await mod.prewarmChatTurnstile("chat");
  assert.match(mod.consumeCachedTurnstileToken("chat"), /^token-chat-/);
  const token = await mod.requestTurnstileToken("chat");
  assert.match(token, /^token-chat-w1$/, "same widget re-executed");
  assert.equal(api.renders.length, 1, "no re-render for same action");
  assert.deepEqual(api.removes, []);
  assert.deepEqual(api.resets, ["w1"]);
  assert.deepEqual(api.executes, ["w1", "w1"]);
});

test("A5 content prewarm replaces a fresh cached chat token instead of treating it as fresh-enough", async () => {
  const { mod, api } = await freshTurnstile();
  await mod.prewarmChatTurnstile("chat");
  await mod.prewarmChatTurnstile("content");
  assert.deepEqual(api.renders.map(r => r.action), ["chat", "content"]);
  assert.deepEqual(api.removes, ["w1"], "widget re-rendered for content during prewarm");
  assert.equal(mod.consumeCachedTurnstileToken("chat"), undefined);
  assert.match(mod.consumeCachedTurnstileToken("content"), /^token-content-/);
  // And a repeat same-action prewarm is a no-op while fresh: the first
  // re-prewarm after consume reuses the content widget (reset+execute,
  // no new render), the second is fresh-enough and does nothing.
  const executesBefore = api.executes.length;
  await mod.prewarmChatTurnstile("content");
  assert.equal(api.executes.length, executesBefore + 1);
  await mod.prewarmChatTurnstile("content");
  assert.equal(api.executes.length, executesBefore + 1, "fresh-enough same-action prewarm is a no-op");
  assert.equal(api.renders.length, 2);
});

test("A6 auth single-shot is unaffected: own auth widget, cached chat token and persistent widget untouched", async () => {
  const { mod, api } = await freshTurnstile();
  await mod.prewarmChatTurnstile("chat");
  const token = await mod.requestTurnstileToken("auth");
  assert.match(token, /^token-auth-/);
  assert.deepEqual(api.renders.map(r => r.action), ["chat", "auth"]);
  assert.deepEqual(api.removes, ["w2"], "only the single-shot auth widget is removed");
  assert.match(mod.consumeCachedTurnstileToken("chat"), /^token-chat-/, "auth never consumes the guest cache");
  // Prewarm refuses non-guest actions outright.
  await mod.prewarmChatTurnstile("auth");
  assert.equal(api.renders.length, 2);
});

test("A7 every caller threads its exact server action", () => {
  const content = read("content.js");
  const script = read("script.js");
  const credits = read("credits.js");
  const support = read("support.js");
  const checkout = read("checkout.js");
  // Content surface: prewarm + request both 'content' (server: content).
  assert.match(content, /JEVEXA_PREWARM_TURNSTILE\?\.\('content'\)/);
  assert.doesNotMatch(content, /JEVEXA_PREWARM_TURNSTILE\?\.\(\)/);
  assert.match(content, /JEVEXA_REQUEST_TURNSTILE\?\.\('content'\)/);
  // script.js wrappers forward the action instead of dropping it.
  assert.match(script, /JEVEXA_PREWARM_TURNSTILE = async \(action = 'chat'\)/);
  assert.match(script, /challenge\.prewarmChatTurnstile\(action\)/);
  assert.match(script, /JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = \(action = 'chat'\)/);
  assert.match(script, /consumeCachedTurnstileToken\?\.\(action\)/);
  // NEW-01: auth contexts thread through the wrapper (login/signup/forgot).
  assert.match(script, /authCaptchaOptions\('login'\)/);
  assert.match(script, /authCaptchaOptions\('signup'\)/);
  assert.match(script, /authCaptchaOptions\('forgot'\)/);
  assert.match(script, /requestTurnstileToken\('auth', undefined, \{ context \}\)/);
  // Chat surfaces: explicit 'chat' everywhere, no bare prewarm/consume.
  assert.doesNotMatch(credits, /JEVEXA_PREWARM_TURNSTILE\(\)/);
  assert.doesNotMatch(credits, /JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN\?\.\(\)/);
  assert.equal((credits.match(/JEVEXA_PREWARM_TURNSTILE\('chat'\)/g) || []).length, 5);
  assert.equal((credits.match(/JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN\?\.\('chat'\)/g) || []).length, 2);
  // Support verifies as 'chat' server-side (default action); auth exact.
  assert.match(support, /JEVEXA_REQUEST_TURNSTILE\?\.\('chat', controller\.signal\)/);
  assert.match(checkout, /requestTurnstileToken\('auth', undefined, \{ context: 'checkout' \}\)/);
});

// ---------- Blocker B: 304 CSP overwrite ----------
const SPLIT_CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com, "
  + "style-src 'self'; frame-src 'self'; connect-src 'self'";
const SPLIT_RO = "default-src 'self'; script-src 'self', style-src 'self'; style-src-attr 'none'";

function assetEnv(status, headers, body = null) {
  return {
    ASSETS: {
      fetch: async () => new Response(body, { status, headers })
    }
  };
}

test("B1 304 HTML gets the single worker CSP (challenges frame/connect), overwriting split _headers CSP", async () => {
  const env = assetEnv(304, {
    "Content-Security-Policy": SPLIT_CSP,
    "Content-Security-Policy-Report-Only": SPLIT_RO,
    "Content-Type": "text/html; charset=utf-8",
    "ETag": '"loop2-etag"'
  });
  const res = await worker.fetch(
    new Request("https://jevexaai.com/", { headers: { "If-None-Match": '"loop2-etag"' } }), env);
  assert.equal(res.status, 304);
  const csp = res.headers.get("Content-Security-Policy");
  assert.ok(csp, "CSP present on 304");
  assert.notEqual(csp, SPLIT_CSP, "split _headers CSP overwritten, not comma-joined");
  assert.equal((csp.match(/frame-src/g) || []).length, 1, "exactly one frame-src directive");
  assert.ok(csp.includes("frame-src 'self' https://challenges.cloudflare.com"), csp);
  assert.ok(/connect-src [^;]*https:\/\/challenges\.cloudflare\.com/.test(csp), csp);
  assert.ok(/script-src [^;]*https:\/\/challenges\.cloudflare\.com/.test(csp), csp);
  const ro = res.headers.get("Content-Security-Policy-Report-Only");
  assert.ok(ro && ro !== SPLIT_RO, "report-only overwritten too");
  assert.ok(ro.includes("frame-src 'self' https://challenges.cloudflare.com"), ro);
  assert.ok(ro.includes("style-src-attr 'none'"), ro);
  // Same header set as a 200 HTML response.
  assert.equal(res.headers.get("Cross-Origin-Opener-Policy"), "same-origin-allow-popups");
  assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(res.headers.get("Reporting-Endpoints"), 'jevexa-csp="/api/csp-report"');
  // 304 semantics preserved: no body type/length, validator kept.
  assert.equal(res.headers.get("Content-Type"), null);
  assert.equal(res.headers.get("ETag"), '"loop2-etag"');
  assert.equal(await res.text(), "");
});

test("B2 304 CSP is byte-identical to the 200 HTML CSP", async () => {
  const html = "<!DOCTYPE html><html><head><title>Home</title></head><body>hi</body></html>";
  const res200 = await worker.fetch(new Request("https://jevexaai.com/"),
    assetEnv(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": SPLIT_CSP }, html));
  const res304 = await worker.fetch(new Request("https://jevexaai.com/"),
    assetEnv(304, { "Content-Security-Policy": SPLIT_CSP, "Content-Security-Policy-Report-Only": SPLIT_RO }));
  assert.equal(res200.status, 200);
  assert.equal(res304.headers.get("Content-Security-Policy"),
    res200.headers.get("Content-Security-Policy"));
  assert.equal(res304.headers.get("Content-Security-Policy-Report-Only"),
    res200.headers.get("Content-Security-Policy-Report-Only"));
});

test("B3 304 non-HTML asset does not gain a CSP", async () => {
  const res = await worker.fetch(new Request("https://jevexaai.com/styles.css"),
    assetEnv(304, { "Content-Type": "text/css", "ETag": '"css-etag"' }));
  assert.equal(res.status, 304);
  assert.equal(res.headers.get("Content-Security-Policy"), null);
  assert.equal(res.headers.get("Content-Security-Policy-Report-Only"), null);
});
