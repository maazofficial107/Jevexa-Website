import test from "node:test";
import { navigateLocal, prepareLocalBrowser } from "./local-browser.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import vm from "node:vm";
import { spawn } from "node:child_process";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const readProjectFile = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

test("Reset cooldown coalesces requests and respects Retry-After across reloads", async () => {
  const src = readProjectFile("script.js");
  const snippet = src.slice(src.indexOf("class ResetWaitError"), src.indexOf("let supabaseClient = null;"));
  const saved = new Map();
  let now = 1000000;
  let sent = 0;
  function load() {
    return vm.runInNewContext(snippet + "\nsupabaseClient.auth.send = authFetch; requestPasswordReset", {
      crypto: globalThis.crypto, TextEncoder, URL, location: { origin: "https://example.invalid" },
      Date: class extends Date { static now() { return now; } },
      localStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) },
      getCanonicalAuthRedirectUrl: () => "https://example.invalid",
      authCaptchaOptions: async () => ({}), withTimeout: p => p,
      fetch: async () => ({ status: 429, url: "https://example.invalid/auth/v1/recover",
        headers: new Headers({ "Retry-After": "125" }) }),
      supabaseClient: { auth: { async resetPasswordForEmail() {
        sent++;
        if (sent > 1) return { error: null };
        return { error: await this.send() };
      } } }
    });
  }
  const reset = load();
  const email = "example@example.invalid";
  const first = reset(email);
  await assert.rejects(reset(email), /already in progress/);
  await assert.rejects(first, /125 seconds/);
  now += 61000;
  await assert.rejects(load()(email.toUpperCase()), /64 seconds/);
  assert.equal(sent, 1);
  now += 64000;
  await load()(email);
  await assert.rejects(load()(email), /60 seconds/);
  assert.equal(sent, 2);
  assert.ok(!JSON.stringify([...saved]).includes(email));
});

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  // PATH lookup (Linux CI images often expose google-chrome-stable on PATH).
  const pathDirs = String(process.env.PATH || "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  for (const name of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "chrome"]) {
    for (const dir of pathDirs) {
      const full = dir + (process.platform === "win32" ? "\\" : "/") + name + (process.platform === "win32" ? ".exe" : "");
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

class SimpleCdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.addEventListener("message", evt => {
      const msg = JSON.parse(evt.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "CDP error"));
        else resolve(msg.result);
      }
    });
  }
  async connect() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Eval error");
    }
    return res.result?.value;
  }
  close() {
    try { this.ws.close(); } catch (_) {}
  }
}

test("Auth Worker Bootstrap & Routes: idempotent 100-credit wallet provisioning and auth metadata", async () => {
  const baseEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production",
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        const file = u.pathname === "/" ? "index.html" : u.pathname.slice(1);
        const full = path.join(rootDir, file);
        if (!fs.existsSync(full)) return new Response("Not found", { status: 404 });
        return new Response(fs.readFileSync(full, "utf8"), {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      }
    }
  };

  // 1. Unauthenticated /api/auth/bootstrap must reject with 401
  const unauthRes = await worker.fetch(new Request("https://jevexaai.com/api/auth/bootstrap", { method: "POST" }), baseEnv);
  assert.equal(unauthRes.status, 401);

  // 2. Existing user_credits row is returned untouched (provisioned: false)
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") {
      return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "existing@jevexaai.com" });
    }
    if (u.pathname === "/rest/v1/user_credits") {
      return Response.json([{ balance: 42, monthly_allowance: 0, plan: "free" }]);
    }
    return Response.json([]);
  };
  try {
    const existingRes = await worker.fetch(new Request("https://jevexaai.com/api/auth/bootstrap", {
      method: "POST",
      headers: { Authorization: "Bearer valid-jwt" }
    }), baseEnv);
    assert.equal(existingRes.status, 200);
    const existingPayload = await existingRes.json();
    assert.equal(existingPayload.ok, true);
    assert.equal(existingPayload.provisioned, false);
    assert.equal(existingPayload.balance, 42);
    assert.equal(existingPayload.plan, "free");
  } finally {
    globalThis.fetch = origFetch;
  }

  // 3. Brand-new user missing user_credits gets 100 welcome credits + single welcome ledger row
  let userCreditsGetCount = 0;
  let insertedCredits = 0;
  let insertedLedger = 0;
  let insertedProfiles = 0;
  globalThis.fetch = async (input, init) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    const method = (init?.method || "GET").toUpperCase();
    if (u.pathname === "/auth/v1/user") {
      return Response.json({
        id: "22222222-2222-4222-8222-222222222222",
        email: "newuser@jevexaai.com",
        user_metadata: { full_name: "New Builder" }
      });
    }
    if (u.pathname === "/rest/v1/user_credits" && method === "GET") {
      userCreditsGetCount += 1;
      return Response.json(userCreditsGetCount === 1 ? [] : [{ balance: 100, monthly_allowance: 0, plan: "free" }]);
    }
    if (u.pathname === "/rest/v1/user_credits" && method === "POST") {
      insertedCredits += 1;
      return Response.json([{ user_id: "22222222-2222-4222-8222-222222222222", balance: 100, monthly_allowance: 0, plan: "free" }], { status: 201 });
    }
    if (u.pathname === "/rest/v1/credit_transactions" && method === "GET") {
      return Response.json([]);
    }
    if (u.pathname === "/rest/v1/credit_transactions" && method === "POST") {
      insertedLedger += 1;
      return Response.json([{ id: "tx-1", amount: 100 }], { status: 201 });
    }
    if (u.pathname === "/rest/v1/profiles" && method === "POST") {
      insertedProfiles += 1;
      return Response.json([{ id: "22222222-2222-4222-8222-222222222222" }], { status: 201 });
    }
    return Response.json([]);
  };
  try {
    const newRes = await worker.fetch(new Request("https://jevexaai.com/api/auth/bootstrap", {
      method: "POST",
      headers: { Authorization: "Bearer new-user-jwt" }
    }), baseEnv);
    assert.equal(newRes.status, 200);
    const newPayload = await newRes.json();
    assert.equal(newPayload.ok, true);
    assert.equal(newPayload.provisioned, true);
    assert.equal(newPayload.balance, 100);
    assert.equal(newPayload.plan, "free");
    assert.equal(insertedCredits, 1);
    assert.equal(insertedLedger, 1);
    assert.equal(insertedProfiles, 1);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 4. Auth routes (/login, /signup, /forgot-password, /reset-password) serve SSR HTML with noindex and canonical URL
  for (const route of ["/login", "/signup", "/forgot-password", "/reset-password"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${route}`), baseEnv);
    assert.equal(res.status, 200, `${route} must return 200`);
    const html = await res.text();
    assert.match(html, /<meta\s+name="robots"\s+content="noindex, follow"/i, `${route} must emit noindex`);
    assert.match(html, new RegExp(`<link rel="canonical" href="https://jevexaai\\.com${route}">`, "i"), `${route} must emit canonical link`);
    assert.match(html, new RegExp(`<meta property="og:url" content="https://jevexaai\\.com${route}">`, "i"), `${route} must emit og:url`);
  }

  // 5. script.js uses getCanonicalAuthRedirectUrl() for OAuth, signup email redirect, and password reset
  const scriptSrc = readProjectFile("script.js");
  assert.doesNotMatch(scriptSrc, /redirectTo:\s*window\.location\.origin/, "Auth OAuth/reset calls must use getCanonicalAuthRedirectUrl()");
  assert.doesNotMatch(scriptSrc, /emailRedirectTo:\s*window\.location\.origin/, "Signup emailRedirectTo must use getCanonicalAuthRedirectUrl()");
  assert.match(scriptSrc, /if\s*\(host === 'jevexaai\.com' \|\| host === 'www\.jevexaai\.com'\)\s*\{\s*return 'https:\/\/jevexaai\.com';/);
});

test("Full Auth Flows (Sign In, Sign Up, Logout, Forgot/Reset Password) & Multi-Viewport Responsive E2E", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    t.skip("No Chromium/Edge executable available for headless verification");
    return;
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jevexa-auth-e2e-"));
  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json"
  };

  let authCalls = { login: 0, signup: 0, logout: 0, recover: 0, updateUser: 0, bootstrap: 0 };
  let serverDelayMs = 0;
  let activeBalance = 250;
  let activePlan = "pro";

  let server;
  server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    const p = reqUrl.pathname;

    if (p === "/config.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`window.JEVEXA_SUPABASE_CONFIG=${JSON.stringify({
        url: `http://127.0.0.1:${server.address().port}`,
        anonKey: "test-anon-key",
        paymentsPaused: true
      })};`);
      return;
    }

    if (p === "/mock-supabase.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`
        (() => {
          const STORAGE_KEY = 'sb-test-auth-token';
          const listeners = new Set();
          function emit(event, session) {
            listeners.forEach(fn => { try { fn(event, session); } catch (_) {} });
          }
          function readStored() {
            try {
              const raw = localStorage.getItem(STORAGE_KEY);
              return raw ? JSON.parse(raw) : null;
            } catch (_) { return null; }
          }
          function writeStored(sess) {
            try {
              if (sess) localStorage.setItem(STORAGE_KEY, JSON.stringify(sess));
              else localStorage.removeItem(STORAGE_KEY);
            } catch (_) {}
          }
          window.__JEVEXA_TEST_AUTH = {
            emit(event, session) {
              if (session) writeStored(session);
              else writeStored(null);
              emit(event, session);
            }
          };
          window.supabase = {
            createClient(url) {
              return {
                auth: {
                  storageKey: STORAGE_KEY,
                  async getSession() {
                    return { data: { session: readStored() }, error: null };
                  },
                  async getUser() {
                    const s = readStored();
                    return { data: { user: s?.user || null }, error: null };
                  },
                  onAuthStateChange(cb) {
                    listeners.add(cb);
                    return { data: { subscription: { unsubscribe() { listeners.delete(cb); } } } };
                  },
                  async signInWithPassword({ email, password, options }) {
                    window.__captchaReceived = options?.captchaToken;
                    const r = await fetch(url + '/mock-auth/login', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ email, password })
                    });
                    const payload = await r.json();
                    if (!r.ok || payload.error) return { data: { user: null, session: null }, error: payload.error || { message: 'Invalid login credentials' } };
                    writeStored(payload.session);
                    emit('SIGNED_IN', payload.session);
                    return { data: { user: payload.session.user, session: payload.session }, error: null };
                  },
                  async signUp({ email, password, options }) {
                    window.__captchaReceived = options?.captchaToken;
                    const r = await fetch(url + '/mock-auth/signup', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ email, password, options })
                    });
                    const payload = await r.json();
                    if (!r.ok || payload.error) return { data: { user: null, session: null }, error: payload.error || { message: 'Signup failed' } };
                    if (payload.session) {
                      writeStored(payload.session);
                      emit('SIGNED_IN', payload.session);
                    }
                    return { data: { user: payload.user, session: payload.session || null }, error: null };
                  },
                  async resetPasswordForEmail(email, options) {
                    window.__captchaReceived = options?.captchaToken;
                    const r = await fetch(url + '/mock-auth/recover', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ email, options })
                    });
                    const payload = await r.json();
                    if (!r.ok || payload.error) return { data: null, error: payload.error || { message: 'Rate limit exceeded', status: 429 } };
                    return { data: {}, error: null };
                  },
                  async updateUser({ password, data }) {
                    const r = await fetch(url + '/mock-auth/update-user', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ password, data })
                    });
                    const payload = await r.json();
                    if (!r.ok || payload.error) return { data: { user: null }, error: payload.error || { message: 'Update failed' } };
                    return { data: { user: payload.user }, error: null };
                  },
                  async signOut() {
                    if (readStored()?.access_token) await fetch(url + '/mock-auth/logout', { method: 'POST' });
                    writeStored(null);
                    emit('SIGNED_OUT', null);
                    return { error: null };
                  }
                },
                from(table) {
                  let uid = null;
                  const chain = {
                    select() { return chain; },
                    eq(col, val) { if (col === 'user_id' || col === 'id') uid = val; return chain; },
                    order() { return chain; },
                    limit() { return chain; },
                    async maybeSingle() {
                      const r = await fetch(url + '/rest/v1/' + table + '?user_id=eq.' + encodeURIComponent(uid || ''));
                      const rows = await r.json();
                      return { data: Array.isArray(rows) ? (rows[0] || null) : null, error: null };
                    },
                    then(resolve) {
                      return Promise.resolve({ data: [], error: null }).then(resolve);
                    }
                  };
                  return chain;
                }
              };
            }
          };
        })();
      `);
      return;
    }

    const readJsonBody = () => new Promise(resolve => {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        try { resolve(JSON.parse(body || "{}")); } catch (_) { resolve({}); }
      });
    });

    if (p === "/mock-auth/login" && req.method === "POST") {
      readJsonBody().then(body => {
        authCalls.login += 1;
        setTimeout(() => {
          if (body.email === "unconfirmed@jevexaai.com") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Email not confirmed", status: 400 } }));
            return;
          }
          if (body.email !== "user@jevexaai.com" || body.password !== "Secret123!") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Invalid login credentials", status: 400 } }));
            return;
          }
          activeBalance = 250;
          activePlan = "pro";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            session: {
              access_token: "mock-access-jwt",
              refresh_token: "mock-refresh-jwt",
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              user: { id: "u-login-1", email: "user@jevexaai.com", user_metadata: { full_name: "Maaz Ahmad" }, created_at: "2026-01-01T00:00:00Z" }
            }
          }));
        }, serverDelayMs);
      });
      return;
    }

    if (p === "/mock-auth/signup" && req.method === "POST") {
      readJsonBody().then(body => {
        authCalls.signup += 1;
        if (body.email === "duplicate@jevexaai.com") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            user: { id: "u-dup", email: body.email, identities: [] },
            session: null
          }));
          return;
        }
        if (body.email === "confirm@jevexaai.com") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            user: { id: "u-confirm-1", email: body.email, identities: [{ id: "id-1" }], user_metadata: body.options?.data || {} },
            session: null
          }));
          return;
        }
        activeBalance = 100;
        activePlan = "free";
        const newUser = {
          id: "u-signup-new",
          email: body.email,
          identities: [{ id: "id-new" }],
          user_metadata: body.options?.data || { full_name: "Fresh Creator" },
          created_at: "2026-12-01T00:00:00Z"
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          user: newUser,
          session: { access_token: "mock-signup-jwt", refresh_token: "mock-signup-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600, user: newUser }
        }));
      });
      return;
    }

    if (p === "/mock-auth/recover" && req.method === "POST") {
      readJsonBody().then(body => {
        authCalls.recover += 1;
        if (body.email === "ratelimit@jevexaai.com") {
          res.writeHead(429, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Email rate limit exceeded", status: 429 } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (p === "/mock-auth/update-user" && req.method === "POST") {
      readJsonBody().then(() => {
        authCalls.updateUser += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          user: { id: "u-login-1", email: "user@jevexaai.com", user_metadata: { full_name: "Maaz Ahmad" } }
        }));
      });
      return;
    }

    if ((p === "/mock-auth/logout" || p === "/auth/v1/logout") && req.method === "POST") {
      if (p === "/auth/v1/logout" && !req.headers.authorization?.startsWith("Bearer ")) {
        res.writeHead(401);
        res.end();
        return;
      }
      authCalls.logout += 1;
      setTimeout(() => {
        res.writeHead(204);
        res.end();
      }, serverDelayMs);
      return;
    }

    if (p === "/api/auth/bootstrap" && req.method === "POST") {
      authCalls.bootstrap += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, provisioned: true, balance: 100, monthly_allowance: 0, plan: "free" }));
      return;
    }

    if (p === "/rest/v1/user_credits") {
      const uid = reqUrl.searchParams.get("user_id") || "";
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (uid.includes("u-signup-new")) {
          // Simulate DB trigger missing initially so /api/auth/bootstrap path is also exercised
          res.end(JSON.stringify([]));
        } else {
          res.end(JSON.stringify([{ balance: activeBalance, plan: activePlan, monthly_credits: activeBalance - 50, topup_credits: 50 }]));
        }
      }, serverDelayMs);
      return;
    }

    if (p === "/rest/v1/profiles") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify([{ plan: activePlan, credits: activeBalance }]));
      return;
    }

    if (p === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (p === "/api/credits/pricing" || p === "/api/memories" || p === "/api/chat/sessions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, services: [], memories: [], sessions: [] }));
      return;
    }

    if (p === "/" || p === "/index.html" || p === "/login" || p === "/signup" || p === "/admin") {
      let html = readProjectFile(p === "/admin" ? "admin.html" : "index.html");
      html = html
        .replace(/<script[^>]*@supabase\/supabase-js[^>]*><\/script>/i, '<script src="/mock-supabase.js"></script>')
        .replace(/<script[^>]*unpkg\.com\/aos[^>]*><\/script>/i, "");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    const routeMap = {
      "/pricing": "pricing.html",
      "/checkout": "checkout.html",
      "/about": "about.html",
      "/security": "security.html",
      "/contact": "contact.html",
      "/terms": "terms.html",
      "/disclaimer": "disclaimer.html",
      "/privacy-policy": "privacy-policy.html",
      "/refund-policy": "refund-policy.html",
      "/service-delivery-policy": "service-delivery-policy.html",
      "/404.html": "404.html"
    };
    const rel = routeMap[p] || p.slice(1);
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    res.end(fs.readFileSync(full));
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = spawn(browserBin, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  // If the browser fails to launch, fail fast instead of leaving the
  // fixture server listening and hanging the whole test process.
  t.after(() => { try { browser.kill(); } catch {} server.close(() => {}); });

  const devToolsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("DevTools timeout")), 10000);
    const onData = chunk => {
      const m = chunk.toString("utf8").match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    };
    browser.stdout.on("data", onData);
    browser.stderr.on("data", onData);
    browser.once("exit", code => { clearTimeout(timer); reject(new Error(`Browser exited (${code}) before DevTools was ready`)); });
  });

  const targets = await (await fetch(devToolsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
  const pageTarget = targets.find(x => x.type === "page") || targets[0];
  const cdp = new SimpleCdp(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  const pageErrors = [];
  cdp.ws.addEventListener("message", evt => {
    const msg = JSON.parse(evt.data);
    if (msg.method === "Runtime.exceptionThrown") {
      pageErrors.push(msg.params.exceptionDetails?.text || "Runtime exception");
    }
  });

  await prepareLocalBrowser(cdp);
  const goto = (url, waitExpr) => navigateLocal(cdp, url, waitExpr);

  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await goto(`${baseUrl}/`, "typeof window.openAuthModal === 'function'");

    // =========================================================================
    // 1. SIGN IN / LOGIN FLOW
    // =========================================================================
    await cdp.eval(`document.querySelector('.nav-cta-group [data-auth-action="login"]').click()`);
    const loginOpened = await cdp.eval(`document.getElementById('loginModal')?.classList.contains('open')`);
    assert.equal(loginOpened, true, "Login modal should open from header Login CTA");

    // Validation error on bad email
    await cdp.eval(`
      document.getElementById('loginEmail').value = 'bad-email';
      document.getElementById('loginPassword').value = '123456';
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 50))`);
    const badEmailErr = await cdp.eval(`document.getElementById('loginEmailError')?.textContent`);
    assert.match(badEmailErr, /valid email address/i);

    // Invalid credentials error
    await cdp.eval(`
      document.getElementById('loginEmail').value = 'user@jevexaai.com';
      document.getElementById('loginPassword').value = 'WrongPass!';
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 120))`);
    const wrongCredsMsg = await cdp.eval(`document.getElementById('authInlineMessage')?.textContent`);
    assert.match(wrongCredsMsg, /Incorrect email or password/i);

    // Unconfirmed email error
    await cdp.eval(`
      document.getElementById('loginEmail').value = 'unconfirmed@jevexaai.com';
      document.getElementById('loginPassword').value = 'Secret123!';
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 120))`);
    const unconfirmedMsg = await cdp.eval(`document.getElementById('authInlineMessage')?.textContent`);
    assert.match(unconfirmedMsg, /verify your email/i);

    // Delayed valid login: check loading/disabled state & double-submit race protection
    serverDelayMs = 220;
    const callsBeforeLogin = authCalls.login;
    const enableChallenge = () => cdp.eval(`
      Object.assign(window.JEVEXA_SUPABASE_CONFIG, { turnstileAuthEnabled: true, turnstileSiteKey: 'fixture-public' });
      window.__captchaReceived = null;
      window.__authChecks = [];
      window.turnstile = {
        render(mount, opts) {
          window.__authChecks.push(opts.action);
          opts.callback('auth-proof');
          return 'fixture-id';
        },
        remove() { window.__authChecks.push('removed'); }
      };
      void 0;
    `);
    const assertChallenge = async () => {
      assert.deepEqual(await cdp.eval(`(() => {
        window.JEVEXA_SUPABASE_CONFIG.turnstileAuthEnabled = false;
        delete window.turnstile;
        return [window.__captchaReceived, ...window.__authChecks, Boolean(document.getElementById('securityCheckDialog'))];
      })()`), ["auth-proof", "auth", "removed", false]);
    };
    await enableChallenge();
    await cdp.eval(`
      document.getElementById('loginEmail').value = 'user@jevexaai.com';
      document.getElementById('loginPassword').value = 'Secret123!';
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    const duringSubmit = await cdp.eval(`({
      disabled: document.getElementById('authSubmitButton')?.disabled,
      hasLoading: document.getElementById('authSubmitButton')?.classList.contains('loading'),
      text: document.getElementById('authSubmitButton')?.textContent
    })`);
    assert.equal(duringSubmit.disabled, true, "Submit button must be disabled while login is in flight");
    assert.equal(duringSubmit.hasLoading, true);
    assert.match(duringSubmit.text, /Signing in/i);

    await cdp.eval(`new Promise(r => {
      const t0 = Date.now();
      const check = () => {
        if (!document.getElementById('loginModal')?.classList.contains('open') && document.getElementById('creditsCount')?.textContent === '250') r();
        else if (Date.now() - t0 > 4000) r();
        else setTimeout(check, 25);
      };
      check();
    })`);
    serverDelayMs = 0;
    assert.equal(authCalls.login - callsBeforeLogin, 1, "Double-submit must not trigger duplicate login API calls");
    await assertChallenge();

    const postLoginUi = await cdp.eval(`({
      hasAccountUi: Boolean(document.getElementById('jevexaAccountUI')),
      hasDuplicateLogoutBtn: Boolean(document.getElementById('navLogoutBtn')),
      visibleLogoutButtons: Array.from(document.querySelectorAll('button, a')).filter(el => /logout/i.test(el.textContent || '') && el.offsetParent !== null).length,
      creditsDisplay: document.getElementById('creditsBadge')?.style.display,
      creditsCount: document.getElementById('creditsCount')?.textContent,
      ctaHidden: document.querySelector('.nav-cta-group')?.hidden === true
    })`);
    assert.equal(postLoginUi.hasAccountUi, true);
    assert.equal(postLoginUi.hasDuplicateLogoutBtn, false, "Must not render standalone #navLogoutBtn next to account pill");
    assert.equal(postLoginUi.visibleLogoutButtons, 0, "Logout must stay hidden inside dropdown until opened on desktop");
    assert.equal(postLoginUi.creditsDisplay, "inline-flex");
    assert.equal(postLoginUi.creditsCount, "250");
    await cdp.eval("window.JEVEXA_SETTINGS.open()");
    await cdp.eval("document.querySelector('[data-settings-section=credits]').click()");
    await cdp.eval(`new Promise(resolve => {
      const deadline = Date.now() + 3000;
      const check = () => document.getElementById('settingsBalance')?.textContent === '250' || Date.now() > deadline ? resolve() : setTimeout(check, 30);
      check();
    })`);
    assert.equal(await cdp.eval("document.querySelectorAll('#settingsPanel [data-boost]').length"), 0, "Boost pricing clone removed from settings (r99)");
    assert.equal(await cdp.eval("document.querySelector('#settingsPanel a[href=\"/pricing#boost\"]') ? 1 : 0"), 1, "settings links to pricing Boost packs");
    assert.match(await cdp.eval("document.getElementById('settingsCreditStatus').textContent"), /200 \| Top-up: 50/);
    await cdp.eval("document.getElementById('settingsClose').click()");
    assert.equal(postLoginUi.ctaHidden, true);

    // =========================================================================
    // 2. DROPDOWN ACCESSIBILITY & RACE-FREE LOGOUT FLOW
    // =========================================================================
    await cdp.eval(`document.querySelector('#jevexaAccountUI .jevexa-account-toggle').click()`);
    const dropdownOpened = await cdp.eval(`({
      isOpen: document.getElementById('jevexaProfilePanel')?.classList.contains('open'),
      expanded: document.querySelector('#jevexaAccountUI .jevexa-account-toggle')?.getAttribute('aria-expanded'),
      dropdownLogoutCount: document.querySelectorAll('#jevexaProfilePanel [data-account-action="logout"]').length
    })`);
    assert.equal(dropdownOpened.isOpen, true);
    assert.equal(dropdownOpened.expanded, "true");
    assert.equal(dropdownOpened.dropdownLogoutCount, 1, "Exactly one Logout control inside dropdown");

    // Escape closes dropdown cleanly
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    const afterEsc = await cdp.eval(`document.getElementById('jevexaProfilePanel')?.classList.contains('open')`);
    assert.equal(afterEsc, false, "Escape key must close account dropdown");

    // Re-open and test outside-click dismissal
    await cdp.eval(`document.querySelector('#jevexaAccountUI .jevexa-account-toggle').click()`);
    await cdp.eval(`document.body.click()`);
    const afterOutside = await cdp.eval(`document.getElementById('jevexaProfilePanel')?.classList.contains('open')`);
    assert.equal(afterOutside, false, "Outside click must close account dropdown");

    // Re-open and click Logout while network signOut is delayed + fire concurrent logoutUser()
    serverDelayMs = 220;
    const logoutCallsBefore = authCalls.logout;
    await cdp.eval(`
      document.querySelector('#jevexaAccountUI .jevexa-account-toggle').click();
      document.querySelector('#jevexaProfilePanel [data-account-action="logout"]').click();
      window.logoutUser();
    `);
    // Immediately (before delayed signOut finishes), UI must already be guest state
    const immediateGuest = await cdp.eval(`({
      hasAccountUi: Boolean(document.getElementById('jevexaAccountUI')),
      badgeDisplay: document.getElementById('creditsBadge')?.style.display,
      creditsCount: document.getElementById('creditsCount')?.textContent,
      ctaHidden: document.querySelector('.nav-cta-group')?.hidden,
      persistedSession: localStorage.getItem('jevexa_persisted_session'),
      persistedCredits: localStorage.getItem('jevexa_persisted_credits'),
      sbToken: localStorage.getItem('sb-test-auth-token')
    })`);
    assert.equal(immediateGuest.hasAccountUi, false, "Account UI must clear immediately on logout");
    assert.equal(immediateGuest.badgeDisplay, "none");
    assert.equal(immediateGuest.creditsCount, "—");
    assert.equal(immediateGuest.ctaHidden, false);
    assert.equal(immediateGuest.persistedSession, null);
    assert.equal(immediateGuest.persistedCredits, null);
    assert.equal(immediateGuest.sbToken, null);

    await cdp.eval(`new Promise(r => setTimeout(r, 320))`);
    serverDelayMs = 0;
    assert.equal(authCalls.logout - logoutCallsBefore, 1, "Idempotent logout must only invoke signOut once during concurrent triggers");

    // =========================================================================
    // 3. SIGN UP / CREATE ACCOUNT FLOW
    // =========================================================================
    await cdp.eval(`window.openAuthModal('signup')`);
    // Validation check: short name, unchecked terms
    await cdp.eval(`
      document.getElementById('signupName').value = 'A';
      document.getElementById('loginEmail').value = 'fresh@jevexaai.com';
      document.getElementById('loginPassword').value = '123';
      document.getElementById('signupTermsConsent').checked = false;
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 40))`);
    const signupNameErr = await cdp.eval(`document.getElementById('signupNameError')?.textContent`);
    assert.match(signupNameErr, /at least 2 characters/i);

    // Password mismatch validation on signup
    await cdp.eval(`
      document.getElementById('signupName').value = 'Fresh User';
      document.getElementById('loginEmail').value = 'duplicate@jevexaai.com';
      document.getElementById('loginPassword').value = 'StrongPass1!';
      document.getElementById('signupConfirmPassword').value = 'MismatchPass1!';
      document.getElementById('signupTermsConsent').checked = true;
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 40))`);
    const confirmMismatchErr = await cdp.eval(`document.getElementById('signupConfirmPasswordError')?.textContent`);
    assert.match(confirmMismatchErr, /do not match/i);

    // Duplicate email anti-enumeration handling
    await cdp.eval(`
      document.getElementById('signupName').value = 'Fresh User';
      document.getElementById('loginEmail').value = 'duplicate@jevexaai.com';
      document.getElementById('loginPassword').value = 'StrongPass1!';
      document.getElementById('signupConfirmPassword').value = 'StrongPass1!';
      document.getElementById('signupTermsConsent').checked = true;
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 120))`);
    const dupMsg = await cdp.eval(`document.getElementById('authInlineMessage')?.textContent`);
    assert.match(dupMsg, /already exists/i);

    // Email confirmation signup (session === null)
    await cdp.eval(`
      document.getElementById('loginEmail').value = 'confirm@jevexaai.com';
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 120))`);
    const confirmMsg = await cdp.eval(`document.getElementById('authInlineMessage')?.textContent`);
    assert.match(confirmMsg, /Account created! We sent a verification link to your email — check your inbox and spam folder/i);

    // Immediate session signup -> provisions 100 credits via /api/auth/bootstrap & logs in
    const bootstrapBefore = authCalls.bootstrap;
    await enableChallenge();
    await cdp.eval(`
      document.getElementById('loginEmail').value = 'brandnew@jevexaai.com';
      document.getElementById('authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => {
      const t0 = Date.now();
      const check = () => {
        if (!document.getElementById('loginModal')?.classList.contains('open') && document.getElementById('creditsCount')?.textContent === '100') r();
        else if (Date.now() - t0 > 4000) r();
        else setTimeout(check, 25);
      };
      check();
    })`);
    const afterSignupUi = await cdp.eval(`({
      credits: document.getElementById('creditsCount')?.textContent,
      accountName: document.querySelector('#jevexaAccountUI .jevexa-account-name')?.textContent
    })`);
    assert.equal(afterSignupUi.credits, "100", "New signup must initialize 100 welcome credits");
    assert.equal(afterSignupUi.accountName, "Fresh User");
    assert.ok(authCalls.bootstrap > bootstrapBefore, "Signup must invoke /api/auth/bootstrap when credits row is missing");
    await assertChallenge();

    // Sign back out cleanly
    await cdp.eval(`window.logoutUser()`);
    await cdp.eval(`new Promise(r => setTimeout(r, 100))`);

    // =========================================================================
    // 4. FORGOT PASSWORD & RECOVERY FLOW
    // =========================================================================
    await cdp.eval(`window.openAuthModal('login'); document.getElementById('forgotPasswordLink').click();`);
    const forgotVisible = await cdp.eval(`document.getElementById('forgotPasswordForm')?.hidden === false`);
    assert.equal(forgotVisible, true);

    // Invalid email validation
    await cdp.eval(`
      document.getElementById('forgotResetEmail').value = 'invalid';
      document.getElementById('forgotPasswordForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    const forgotErr = await cdp.eval(`document.getElementById('forgotResetEmailError')?.textContent`);
    assert.match(forgotErr, /valid email address/i);

    // Rate-limit error feedback
    await cdp.eval(`
      document.getElementById('forgotResetEmail').value = 'ratelimit@jevexaai.com';
      document.getElementById('forgotPasswordForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 120))`);
    const rateErr = await cdp.eval(`document.getElementById('forgotResetStatus')?.textContent`);
    assert.match(rateErr, /Too many attempts/i);

    // Valid forgot password request
    await enableChallenge();
    await cdp.eval(`
      document.getElementById('forgotResetEmail').value = 'user@jevexaai.com';
      document.getElementById('forgotPasswordForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise((resolve, reject) => {
      const button = document.getElementById('forgotResetSubmit');
      const deadline = Date.now() + 5000;
      const check = () => {
        if (!button?.disabled) return resolve();
        if (Date.now() >= deadline) return reject(new Error('Password reset submission did not finish'));
        setTimeout(check, 25);
      };
      check();
    })`);
    const resetSentMsg = await cdp.eval(`({
      state: document.getElementById('forgotResetStatus')?.dataset.state,
      text: document.getElementById('forgotResetStatus')?.textContent
    })`);
    assert.equal(resetSentMsg.state, "success");
    await assertChallenge();
    assert.match(resetSentMsg.text, /Reset link sent to user@jevexaai\.com/i);

    // Password recovery form validation & submission
    await cdp.eval(`window.__JEVEXA_TEST_AUTH.emit('PASSWORD_RECOVERY', { access_token: 'rec-jwt', user: { id: 'u-login-1', email: 'user@jevexaai.com' } })`);
    await cdp.eval(`new Promise(r => setTimeout(r, 60))`);
    const recVisible = await cdp.eval(`document.getElementById('passwordRecoveryForm')?.hidden === false`);
    assert.equal(recVisible, true, "PASSWORD_RECOVERY event must open password recovery form");

    await cdp.eval(`
      document.getElementById('recoveryNewPassword').value = 'NewPass123!';
      document.getElementById('recoveryConfirmPassword').value = 'Mismatch!';
      document.getElementById('passwordRecoveryForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    const mismatchErr = await cdp.eval(`document.getElementById('recoveryConfirmPasswordError')?.textContent`);
    assert.match(mismatchErr, /do not match/i);

    await cdp.eval(`
      document.getElementById('recoveryConfirmPassword').value = 'NewPass123!';
      document.getElementById('passwordRecoveryForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    `);
    await cdp.eval(`new Promise(r => setTimeout(r, 900))`);
    const recDone = await cdp.eval(`({
      modalClosed: !document.getElementById('loginModal')?.classList.contains('open'),
      updateCalls: ${authCalls.updateUser}
    })`);
    assert.equal(recDone.modalClosed, true);
    assert.ok(authCalls.updateUser >= 1);

    // Expired reset link in URL hash opens Forgot Password with friendly expired message
    await goto(`${baseUrl}/?auth_callback=1#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`, "typeof window.openAuthModal === 'function'");
    const expiredNotice = await cdp.eval(`({
      modalOpen: document.getElementById('loginModal')?.classList.contains('open'),
      forgotShown: document.getElementById('forgotPasswordForm')?.hidden === false,
      statusText: document.getElementById('forgotResetStatus')?.textContent,
      hashCleared: window.location.hash === '' && window.location.search === ''
    })`);
    assert.equal(expiredNotice.modalOpen, true);
    assert.equal(expiredNotice.forgotShown, true);
    assert.match(expiredNotice.statusText, /expired/i);
    assert.equal(expiredNotice.hashCleared, true);

    // =========================================================================
    // 5. MULTI-VIEWPORT RESPONSIVE & LAYOUT VERIFICATION (320px .. 1920px)
    // =========================================================================
    // Sign in so we verify logged-in header, credits badge, account pill & dropdown at every viewport
    await cdp.eval(`
      localStorage.setItem('sb-test-auth-token', JSON.stringify({
        access_token: 'mock-access-jwt',
        refresh_token: 'mock-refresh-jwt',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: 'u-login-1', email: 'user@jevexaai.com', user_metadata: { full_name: 'Maaz Ahmad' } }
      }));
      localStorage.setItem('jevexa_persisted_session', JSON.stringify({ user: { id: 'u-login-1', email: 'user@jevexaai.com', user_metadata: { full_name: 'Maaz Ahmad' } }, timestamp: Date.now() }));
    `);

    const allRoutes = ["/", "/pricing", "/checkout", "/about", "/contact", "/security", "/privacy-policy", "/terms", "/disclaimer", "/refund-policy", "/service-delivery-policy", "/404.html"];
    const viewports = [
      { width: 320, height: 700, mobile: true, label: "Mobile 320px" },
      { width: 360, height: 800, mobile: true, label: "Mobile 360px", routes: ["/", "/pricing"] },
      { width: 375, height: 812, mobile: true, label: "Mobile 375px" },
      { width: 390, height: 844, mobile: true, label: "Mobile 390px", routes: ["/", "/pricing"] },
      { width: 414, height: 896, mobile: true, label: "Mobile 414px" },
      { width: 768, height: 1024, mobile: true, label: "Tablet 768px" },
      { width: 834, height: 1112, mobile: true, label: "Tablet 834px" },
      { width: 1024, height: 768, mobile: false, label: "Laptop/Tablet 1024px" },
      // P2-02 regression band: drawer breakpoint is 1180px, so 1025/1180
      // must behave as drawer widths and 1181 as desktop.
      { width: 1025, height: 768, mobile: false, label: "Drawer band 1025px", routes: ["/", "/pricing"] },
      { width: 1180, height: 800, mobile: false, label: "Drawer band 1180px", routes: ["/", "/pricing"] },
      { width: 1181, height: 800, mobile: false, label: "Desktop 1181px", routes: ["/", "/pricing"] },
      { width: 1280, height: 800, mobile: false, label: "Laptop 1280px" },
      { width: 1366, height: 768, mobile: false, label: "Laptop 1366px" },
      { width: 1440, height: 900, mobile: false, label: "Laptop 1440px" },
      { width: 1920, height: 1080, mobile: false, label: "Desktop 1920px" }
    ];

    for (const vp of viewports) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.mobile ? 2 : 1,
        mobile: vp.mobile
      });

      for (const route of (vp.routes || allRoutes)) {
        await goto(`${baseUrl}${route}`);
        const metrics = await cdp.eval(`(async () => {
          const readyBy = Date.now() + 5000;
          while (!document.querySelector('#jevexaAccountUI .jevexa-account-toggle') && Date.now() < readyBy) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
          const dupLogout = Boolean(document.getElementById('navLogoutBtn'));
          const toggle = document.querySelector('#jevexaAccountUI .jevexa-account-toggle');
          const badge = document.getElementById('creditsBadge');
          const mobileBtn = document.getElementById('mobileToggle');
          const toggleRect = toggle?.getBoundingClientRect();
          const badgeRect = badge?.getBoundingClientRect();
          const mobileBtnRect = mobileBtn?.getBoundingClientRect();
          const isVisible = el => {
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
          };
          const visibleLogoutCount = () => Array.from(document.querySelectorAll('button, a'))
            .filter(el => /logout/i.test(el.textContent || '') && isVisible(el)).length;
          const desktopLinks = Array.from(document.querySelectorAll('.nav-links > li:not(.nav-link-mobile) > a'));
          const linkTops = desktopLinks.map(a => Math.round(a.getBoundingClientRect().top));
          const maxTopSpread = linkTops.length ? Math.max(...linkTops) - Math.min(...linkTops) : 0;

          // Open dropdown and verify viewport bounds
          toggle?.click();
          const panel = document.getElementById('jevexaProfilePanel');
          const panelRect = panel?.getBoundingClientRect();
          const dropdownLogoutCount = document.querySelectorAll('#jevexaProfilePanel [data-account-action="logout"]').length;
          const dropdownVisibleLogoutCount = visibleLogoutCount();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

          // Open mobile drawer on <= 1180px and verify drawer fits viewport + single mobile logout item
          let drawerOk = true;
          let drawerLogoutCount = 0;
          let drawerVisibleLogoutCount = 0;
          let drawerDebug = null;
          if (window.innerWidth <= 1180 && mobileBtn) {
            mobileBtn.click();
            const navLinksEl = document.getElementById('navLinks');
            const dur = parseFloat(getComputedStyle(navLinksEl).transitionDuration || '0');
            const deadline = Date.now() + Math.max(800, Math.ceil(dur * 1000) + 450);
            let drawerRect = navLinksEl?.getBoundingClientRect();
            while (Date.now() < deadline && drawerRect && (drawerRect.left < 0 || drawerRect.right > window.innerWidth + 1)) {
              await new Promise(r => setTimeout(r, 25));
              drawerRect = navLinksEl?.getBoundingClientRect();
            }
            drawerLogoutCount = Array.from(document.querySelectorAll('#navLinks [data-account-drawer-action="logout"]')).filter(el => isVisible(el)).length;
            // Exactly one visible Logout anywhere while the drawer is open
            // (dropdown is closed, so its Logout must not also show).
            drawerVisibleLogoutCount = visibleLogoutCount();
            drawerOk = Boolean(navLinksEl?.classList.contains('open') && drawerRect && drawerRect.left >= 0 && drawerRect.right <= window.innerWidth + 1 && drawerLogoutCount === 1 && drawerVisibleLogoutCount === 1);
            drawerDebug = { hasOpen: navLinksEl?.classList.contains('open'), display: navLinksEl ? getComputedStyle(navLinksEl).display : null, left: drawerRect?.left, right: drawerRect?.right, innerWidth: window.innerWidth };
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          }

          return {
            docOverflow,
            dupLogout,
            dropdownLogoutCount,
            dropdownVisibleLogoutCount,
            drawerOk,
            drawerLogoutCount,
            drawerVisibleLogoutCount,
            drawerDebug,
            toggleInsideViewport: toggleRect ? (toggleRect.left >= 0 && toggleRect.right <= window.innerWidth + 1) : false,
            badgeInsideViewport: badgeRect ? (badgeRect.left >= 0 && badgeRect.right <= window.innerWidth + 1) : false,
            panelInsideViewport: panelRect && panelRect.width > 0 ? (panelRect.left >= 0 && panelRect.right <= window.innerWidth + 1) : false,
            mobileToggleVisible: mobileBtnRect ? mobileBtnRect.width > 0 : false,
            maxTopSpread
          };
        })()`);

        assert.equal(metrics.docOverflow, false, `${vp.label} ${route} must have zero horizontal overflow`);
        assert.equal(metrics.dupLogout, false, `${vp.label} ${route} must have zero #navLogoutBtn`);
        assert.equal(metrics.dropdownLogoutCount, 1, `${vp.label} ${route} must have single Logout inside dropdown`);
        assert.equal(metrics.dropdownVisibleLogoutCount, 1, `${vp.label} ${route} open dropdown must show exactly one visible Logout (got ${metrics.dropdownVisibleLogoutCount})`);
        assert.equal(metrics.drawerOk, true, `${vp.label} ${route} mobile drawer must fit viewport with 1 logout button (got count=${metrics.drawerLogoutCount}, debug=${JSON.stringify(metrics.drawerDebug)})`);
        assert.equal(metrics.toggleInsideViewport, true, `${vp.label} ${route} account pill must fit inside viewport`);
        assert.equal(metrics.badgeInsideViewport, true, `${vp.label} ${route} credits badge must fit inside viewport`);
        assert.equal(metrics.panelInsideViewport, true, `${vp.label} ${route} account dropdown must not clip off-screen`);

        if (vp.width <= 1180) {
          assert.equal(metrics.mobileToggleVisible, true, `${vp.label} ${route} must show hamburger toggle`);
          assert.equal(metrics.drawerVisibleLogoutCount, 1, `${vp.label} ${route} open drawer must show exactly one visible Logout (got ${metrics.drawerVisibleLogoutCount})`);
        } else {
          assert.ok(metrics.maxTopSpread <= 4, `${vp.label} ${route} desktop nav links must align on one row (spread=${metrics.maxTopSpread})`);
        }
      }
    }

    // =========================================================================
    // 5b. P2-02: 1180 -> 1181 transition, drawer Logout click, second account
    // =========================================================================
    const waitForAccountToggle = () => cdp.eval(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = () => {
        if (document.querySelector('#jevexaAccountUI .jevexa-account-toggle')) return resolve(true);
        if (Date.now() >= deadline) return reject(new Error('account toggle did not appear'));
        setTimeout(check, 25);
      };
      check();
    })`);
    const navState = () => cdp.eval(`(() => {
      const isVisible = el => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const navLinksEl = document.getElementById('navLinks');
      return {
        innerWidth: window.innerWidth,
        drawerOpen: Boolean(navLinksEl?.classList.contains('open')),
        navLinksDisplay: navLinksEl ? getComputedStyle(navLinksEl).display : null,
        hamburgerVisible: isVisible(document.getElementById('mobileToggle')),
        visibleLogoutCount: Array.from(document.querySelectorAll('button, a'))
          .filter(el => /logout/i.test(el.textContent || '') && isVisible(el)).length,
        accountName: document.querySelector('#jevexaAccountUI .jevexa-account-name')?.textContent || null,
        creditsCount: document.getElementById('creditsCount')?.textContent || null
      };
    })()`);

    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 800, deviceScaleFactor: 1, mobile: false });
    await goto(`${baseUrl}/`, "typeof window.openAuthModal === 'function'");
    await waitForAccountToggle();
    await cdp.eval(`document.getElementById('mobileToggle').click()`);
    const at1180 = await navState();
    assert.equal(at1180.drawerOpen, true, "1180px drawer must open");
    assert.equal(at1180.navLinksDisplay, "flex", "1180px open drawer must be display:flex (not hidden by the <=1180px rule)");
    assert.equal(at1180.hamburgerVisible, true, "1180px must show hamburger toggle");
    assert.equal(at1180.visibleLogoutCount, 1, "1180px open drawer must show exactly one visible Logout");

    // Crossing to desktop width must close the drawer and restore inline nav.
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1181, height: 800, deviceScaleFactor: 1, mobile: false });
    await cdp.eval(`new Promise(r => setTimeout(r, 350))`);
    const at1181 = await navState();
    assert.equal(at1181.drawerOpen, false, "Resizing 1180 -> 1181 must close the drawer");
    assert.equal(at1181.navLinksDisplay, "flex", "1181px desktop nav links must be visible inline");
    assert.equal(at1181.hamburgerVisible, false, "1181px must hide hamburger toggle");
    assert.equal(at1181.visibleLogoutCount, 0, "1181px Logout stays inside the closed account dropdown");

    // Landscape phone: drawer still fits with exactly one visible Logout.
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
    await cdp.eval(`document.getElementById('mobileToggle').click()`);
    const landscape = await cdp.eval(`(() => {
      const rect = document.getElementById('navLinks').getBoundingClientRect();
      return { fits: rect.left >= 0 && rect.right <= window.innerWidth + 1, overflow: document.documentElement.scrollWidth > window.innerWidth };
    })()`);
    assert.equal(landscape.fits, true, "Landscape drawer must fit viewport");
    assert.equal(landscape.overflow, false, "Landscape must have zero horizontal overflow");
    assert.equal((await navState()).visibleLogoutCount, 1, "Landscape open drawer must show exactly one visible Logout");
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

    // Reopen at phone width and sign out via the drawer Logout itself.
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.eval(`document.getElementById('mobileToggle').click()`);
    assert.equal((await navState()).visibleLogoutCount, 1, "Reopened drawer must show exactly one visible Logout");
    const drawerLogoutBefore = authCalls.logout;
    await cdp.eval(`document.querySelector('#navLinks [data-account-drawer-action="logout"]').click()`);
    await cdp.eval(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = () => {
        if (!document.getElementById('jevexaAccountUI')) return resolve(true);
        if (Date.now() >= deadline) return reject(new Error('drawer Logout did not sign out'));
        setTimeout(check, 25);
      };
      check();
    })`);
    const afterDrawerLogout = await cdp.eval(`({
      persistedSession: localStorage.getItem('jevexa_persisted_session'),
      sbToken: localStorage.getItem('sb-test-auth-token'),
      ctaShown: document.querySelector('.nav-cta-group')?.hidden === false
    })`);
    assert.equal(afterDrawerLogout.persistedSession, null, "Drawer Logout must clear persisted session");
    assert.equal(afterDrawerLogout.sbToken, null, "Drawer Logout must clear auth token");
    assert.equal(afterDrawerLogout.ctaShown, true, "Drawer Logout must restore guest CTAs");
    assert.ok(authCalls.logout > drawerLogoutBefore, "Drawer Logout must invoke signOut");

    // Second account must not inherit the first account's name/credits.
    activeBalance = 777;
    activePlan = "lite";
    await cdp.eval(`
      window.__JEVEXA_TEST_AUTH.emit('SIGNED_IN', {
        access_token: 'mock-second-jwt',
        refresh_token: 'mock-second-refresh',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: 'u-second-1', email: 'second@jevexaai.com', user_metadata: { full_name: 'Second User' } }
      });
    `);
    await waitForAccountToggle();
    await cdp.eval(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = () => {
        const name = document.querySelector('#jevexaAccountUI .jevexa-account-name')?.textContent;
        const credits = document.getElementById('creditsCount')?.textContent;
        if (name === 'Second User' && credits === '777') return resolve(true);
        if (Date.now() >= deadline) return reject(new Error('second account state did not settle: ' + name + '/' + credits));
        setTimeout(check, 25);
      };
      check();
    })`);
    const secondAccount = await cdp.eval(`({
      headerText: document.querySelector('.navbar')?.textContent || '',
      persistedSession: localStorage.getItem('jevexa_persisted_session') || ''
    })`);
    assert.ok(!secondAccount.headerText.includes('Maaz Ahmad'), "Second account header must not show first account name");
    assert.ok(secondAccount.persistedSession.includes('u-second-1'), "Persisted session must belong to second account");
    assert.ok(!secondAccount.persistedSession.includes('u-login-1'), "Persisted session must not retain first account id");

    // Refresh keeps the second account (and only the second account).
    await goto(`${baseUrl}/`, "typeof window.openAuthModal === 'function'");
    await waitForAccountToggle();
    const afterRefresh = await navState();
    assert.equal(afterRefresh.accountName, "Second User", "Refresh must keep second account signed in");
    await cdp.eval(`document.getElementById('mobileToggle').click()`);
    assert.equal((await navState()).visibleLogoutCount, 1, "Second account drawer must show exactly one visible Logout");
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

    // Verify standalone /pricing page logout via nav-auth.js (idempotent, clears storage & UI)
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await goto(`${baseUrl}/pricing`);
    serverDelayMs = 150;
    const standaloneLogoutBefore = authCalls.logout;
    await cdp.eval(`
      document.querySelector('#jevexaAccountUI .jevexa-account-toggle').click();
      document.querySelector('#jevexaProfilePanel [data-account-action="logout"]').click();
      window.JEVEXA_NAV_AUTH.logout();
    `);
    const standalonePostLogout = await cdp.eval(`({
      hasAccountUi: Boolean(document.getElementById('jevexaAccountUI')),
      badgeHidden: document.getElementById('creditsBadge')?.style.display === 'none',
      ctaShown: document.querySelector('.nav-cta-group')?.hidden === false,
      persistedSession: localStorage.getItem('jevexa_persisted_session'),
      sbToken: localStorage.getItem('sb-test-auth-token')
    })`);
    assert.equal(standalonePostLogout.hasAccountUi, false, "Standalone nav-auth logout must remove account UI immediately");
    assert.equal(standalonePostLogout.badgeHidden, true);
    assert.equal(standalonePostLogout.ctaShown, true);
    assert.equal(standalonePostLogout.persistedSession, null);
    assert.equal(standalonePostLogout.sbToken, null);
    // Poll for the delayed logout request instead of a fixed sleep, then
    // settle briefly so a duplicate concurrent call would also be counted.
    for (let i = 0; i < 200 && authCalls.logout - standaloneLogoutBefore < 1; i++) {
      await new Promise(r => setTimeout(r, 25));
    }
    await cdp.eval(`new Promise(r => setTimeout(r, 250))`);
    serverDelayMs = 0;
    assert.equal(authCalls.logout - standaloneLogoutBefore, 1, "Standalone nav-auth logout must be idempotent across concurrent calls");

    // Verify auth modal fits cleanly at Mobile 320px without horizontal overflow
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 2, mobile: true });
    await goto(`${baseUrl}/`, "typeof window.openAuthModal === 'function'");
    const modal320 = await cdp.eval(`(() => {
      window.openAuthModal('signup');
      const box = document.querySelector('#loginModal .login-box')?.getBoundingClientRect();
      const closeBtn = document.querySelector('#loginModal .login-close')?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        boxFits: box ? (box.left >= 0 && box.right <= window.innerWidth + 1) : false,
        closeReachable: closeBtn ? (closeBtn.left >= 0 && closeBtn.right <= window.innerWidth + 1 && closeBtn.top >= 0) : false
      };
    })()`);
    assert.equal(modal320.overflow, false, "Auth modal at 320px must not cause horizontal overflow");
    assert.equal(modal320.boxFits, true, "Auth modal card must fit within 320px viewport");
    assert.equal(modal320.closeReachable, true, "Auth modal close button must be reachable at 320px");

    // Admin uses its own form but the same staging Supabase CAPTCHA policy.
    await goto(`${baseUrl}/admin`, "Boolean(document.getElementById('loginForm'))");
    await enableChallenge();
    const adminCalls = authCalls.login;
    await cdp.eval(`(async () => {
      document.getElementById('email').value = 'invalid@example.test';
      document.getElementById('password').value = 'fixture-only';
      const form = document.getElementById('loginForm');
      for (let i = 0; i < 2; i++) form.dispatchEvent(new Event('submit', { cancelable: true }));
      for (let i = 0; i < 100 && !document.getElementById('loginError').textContent; i++)
        await new Promise(r => setTimeout(r, 25));
    })()`);
    assert.equal(authCalls.login - adminCalls, 1);
    await assertChallenge();
    assert.deepEqual(pageErrors, [], `Expected zero uncaught runtime exceptions, got: ${pageErrors.join("; ")}`);
  } finally {
    cdp.close();
    browser.kill();
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
