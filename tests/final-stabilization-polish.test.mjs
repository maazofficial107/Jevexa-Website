import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { spawn } from "node:child_process";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const readProjectFile = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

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

test("Final Polish 1: Single source of truth across HTML, sitemap, CRM quotas, and rate limits", async () => {
  const indexHtml = readProjectFile("index.html");
  assert.doesNotMatch(indexHtml, /Sarah Jenkins, David Zhao/);
  assert.match(indexHtml, /Demo Owner, Demo Collaborator/);
  assert.match(indexHtml, /<strong id="analyticsPreviewScore">—<\/strong>/);
  assert.match(indexHtml, /<span>Unified credit wallet<\/span>/);
  for (const planKey of ["starter", "pro", "business", "ultra"]) {
    assert.match(indexHtml, new RegExp(`data-plan="${planKey}"`));
  }

  const sitemapXml = readProjectFile("sitemap.xml");
  assert.doesNotMatch(sitemapXml, /https:\/\/jevexaai\.com\/checkout<\/loc>/);

  const standalonePages = [
    "pricing.html", "checkout.html", "about.html", "security.html",
    "contact.html", "terms.html", "privacy-policy.html",
    "refund-policy.html", "service-delivery-policy.html", "404.html"
  ];
  for (const rel of standalonePages) {
    const html = readProjectFile(rel);
    assert.match(html, /src="\/assets\/js\/nav-auth\.min\.js(\?v=[^"]+)?"/, `${rel} must load nav-auth.min.js`);
    assert.match(html, /class="nav-cta-group"/, `${rel} must expose consistent Login / Get Started controls`);
  }

  assert.equal(fs.existsSync(path.join(rootDir, "assets", "js", "nav-auth.min.js")), true);

  // Worker enforces Lite (250) CRM limit & newsletter rate limit
  const baseEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production"
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "user@example.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "lite", balance: 1000 }]);
    if (u.pathname === "/rest/v1/crm_leads") return Response.json(Array.from({ length: 250 }, (_, i) => ({ id: `c_${i}` })));
    if (u.pathname === "/rest/v1/newsletter_subscribers") return Response.json({ ok: true }, { status: 201 });
    return Response.json([]);
  };
  try {
    const crmRes = await worker.fetch(new Request("https://jevexaai.com/api/crm/contacts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt" },
      body: JSON.stringify({ name: "Overflow Contact" })
    }), baseEnv);
    assert.equal(crmRes.status, 403);
    const crmPayload = await crmRes.json();
    assert.equal(crmPayload.limit, 250);

    for (let i = 0; i < 6; i++) {
      const nlRes = await worker.fetch(new Request("https://jevexaai.com/api/newsletter", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
        body: JSON.stringify({ email: `sub${i}@example.com` })
      }), baseEnv);
      if (i < 5) assert.equal(nlRes.status, 200);
      else assert.equal(nlRes.status, 429);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Final Polish 2: Headless Browser verification of standalone pages, auth nav state, mobile/desktop responsiveness & payment gating", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    t.skip("No Chromium/Edge executable available for headless verification");
    return;
  }

  let paymentsPausedFlag = true;
  let providerReady = false;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jevexa-polish-e2e-"));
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

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    const p = reqUrl.pathname;
    if (p === "/config.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`window.JEVEXA_SUPABASE_CONFIG=${JSON.stringify({
        url: "http://127.0.0.1:" + server.address().port,
        anonKey: "test-anon",
        paymentsPaused: paymentsPausedFlag,
        cardCheckoutAvailable: !paymentsPausedFlag && providerReady,
        boostPacks: providerReady ? ["standard"] : [],
        paymentProviders: { polar: !paymentsPausedFlag && providerReady },
      })};`);
      return;
    }
    if (p === "/mock-checkout-auth.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end('window.supabase={createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"checkout-fixture"}}})}})};');
      return;
    }
    if (p === "/api/billing/checkout") {
      let raw = "";
      req.on("data", chunk => { raw += chunk; });
      req.on("end", () => {
        const valid = req.headers.authorization === "Bearer checkout-fixture" &&
          raw === JSON.stringify({plan:"ultra",cycle:"annual"});
        res.writeHead(503, {"Content-Type":"application/json"});
        res.end(JSON.stringify({ error: valid ? "Test payment unavailable" : "Wrong checkout request" }));
      });
      return;
    }
    if (p === "/rest/v1/user_credits") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify([{ balance: 4321, plan: "pro" }]));
      return;
    }
    const routeMap = {
      "/": "index.html",
      "/pricing": "pricing.html",
      "/checkout": "checkout.html",
      "/about": "about.html",
      "/security": "security.html",
      "/contact": "contact.html",
      "/terms": "terms.html",
      "/privacy-policy": "privacy-policy.html",
      "/disclaimer": "disclaimer.html",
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
    if (p === "/checkout") {
      res.end(fs.readFileSync(full, "utf8").replace(/<script[^>]*@supabase\/supabase-js[^>]*><\/script>/i,
        '<script src="/mock-checkout-auth.js"></script>'));
      return;
    }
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

  const devToolsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("DevTools timeout")), 10000);
    const onData = chunk => {
      const m = chunk.toString("utf8").match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    };
    browser.stdout.on("data", onData);
    browser.stderr.on("data", onData);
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

  async function goto(url) {
    await cdp.send("Page.navigate", { url });
    await cdp.eval(`new Promise(r => {
      const check = () => (document.readyState === 'complete' && document.body) ? r() : setTimeout(check, 25);
      check();
    })`);
    await cdp.eval(`new Promise(r => setTimeout(r, 120))`);
  }

  try {
    // 1. Desktop (1280x800): verify logged-out nav + zero overflow across standalone routes
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    for (const route of ["/pricing", "/checkout", "/about", "/security", "/contact", "/terms", "/privacy-policy", "/disclaimer", "/404.html"]) {
      await goto(`${baseUrl}${route}`);
      const state = await cdp.eval(`({
        overflow: document.documentElement.scrollWidth <= window.innerWidth,
        h1Count: document.querySelectorAll('h1').length,
        hasLogin: Boolean(document.querySelector('[data-auth-action="login"]')),
        hasSignup: Boolean(document.querySelector('[data-auth-action="signup"]')),
        badgeHidden: document.getElementById('creditsBadge')?.style.display === 'none'
      })`);
      assert.equal(state.overflow, true, `${route} desktop must have zero horizontal overflow`);
      assert.equal(state.h1Count, 1, `${route} must have 1 h1`);
      assert.equal(state.hasLogin, true, `${route} must show Login while signed out`);
      assert.equal(state.hasSignup, true, `${route} must show Get Started while signed out`);
      assert.equal(state.badgeHidden, true, `${route} must hide wallet badge while signed out`);
    }

    // 2. Simulate logged-in session in storage -> verify Wallet (4,321 synced) + Account + Logout + Logout reset
    await goto(`${baseUrl}/about`);
    await cdp.eval(`
      localStorage.setItem('sb-test-auth-token', JSON.stringify({
        access_token: 'mock-jwt',
        refresh_token: 'test-refresh-token',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: 'u-1', email: 'founder@jevexaai.com', user_metadata: { full_name: 'Maaz' } }
      }));
      localStorage.setItem('jevexa_persisted_session', JSON.stringify({ user: { id: 'u-1', email: 'founder@jevexaai.com' }, timestamp: Date.now() }));
      window.JEVEXA_NAV_AUTH.refresh();
    `);
    await cdp.eval(`new Promise(r => {
      const t0 = Date.now();
      const check = () => {
        if (document.getElementById('creditsCount')?.textContent === '4,321' || Date.now() - t0 > 3000) r();
        else setTimeout(check, 25);
      };
      check();
    })`);
    const loggedInState = await cdp.eval(`(() => {
      const toggle = document.querySelector('#jevexaAccountUI .jevexa-account-toggle');
      const menuLogout = document.querySelector('#jevexaProfilePanel [data-account-action="logout"]');
      return {
        creditsText: document.getElementById('creditsCount')?.textContent,
        badgeDisplay: document.getElementById('creditsBadge')?.style.display,
        hasAccount: Boolean(document.getElementById('jevexaAccountUI') && toggle),
        hasMenuLogout: Boolean(menuLogout),
        hasDuplicateStandaloneLogout: Boolean(document.getElementById('navLogoutBtn')),
        ctaHidden: document.querySelector('.nav-cta-group')?.hidden === true
      };
    })()`);
    assert.equal(loggedInState.creditsText, "4,321");
    assert.equal(loggedInState.badgeDisplay, "inline-flex");
    assert.equal(loggedInState.hasAccount, true);
    assert.equal(loggedInState.hasMenuLogout, true);
    assert.equal(loggedInState.hasDuplicateStandaloneLogout, false);
    assert.equal(loggedInState.ctaHidden, true);

    // 3. Mobile (280px and 375px): verify legal pages and logged-in nav have zero overflow.
    for (const width of [280, 375]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 812, deviceScaleFactor: 2, mobile: true });
      for (const route of ["/pricing", "/checkout", "/about", "/contact", "/terms", "/privacy-policy", "/disclaimer"]) {
        await goto(`${baseUrl}${route}`);
        const mobOverflow = await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth`);
        assert.equal(mobOverflow, true, `${route} mobile ${width}px (logged-in) must have zero horizontal overflow`);
      }
    }

    // Logout restores logged-out state cleanly
    await cdp.eval(`window.JEVEXA_NAV_AUTH.logout()`);
    await cdp.eval(`new Promise(r => setTimeout(r, 100))`);
    const loggedOutAfter = await cdp.eval(`({
      badgeDisplay: document.getElementById('creditsBadge')?.style.display,
      hasAccount: Boolean(document.getElementById('jevexaAccountUI')),
      hasLogout: Boolean(document.getElementById('navLogoutBtn')),
      ctaHidden: document.querySelector('.nav-cta-group')?.hidden
    })`);
    assert.equal(loggedOutAfter.badgeDisplay, "none");
    assert.equal(loggedOutAfter.hasAccount, false);
    assert.equal(loggedOutAfter.hasLogout, false);
    assert.equal(loggedOutAfter.ctaHidden, false);

    // 4. Verify active payment mode (paymentsPaused = false) unlocks /pricing & /checkout triggers cleanly
    paymentsPausedFlag = false;
    for (const [route, selector] of [
      ['/', '[data-plan]'],
      ['/pricing', '.js-plan-trigger[data-plan]:not([data-plan="free"])'], // r107: Free CTA stays Start Free for guests
      ['/checkout?plan=pro', '#checkoutProceedBtn']
    ]) {
      await goto(baseUrl + route);
      const disabled = await cdp.eval(`Array.from(document.querySelectorAll('${selector}'), b =>
        (b.disabled || b.getAttribute('tabindex') === '-1') && b.getAttribute('aria-disabled') === 'true' && /checkout unavailable/i.test(b.textContent))`);
      assert.ok(disabled.length && disabled.every(Boolean), route);
    }
    assert.equal(await cdp.eval("document.getElementById('checkoutFreeCta').hidden"), false);
    providerReady = true;
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await goto(`${baseUrl}/pricing`);
    const activePricing = await cdp.eval(`({
      proDisabled: document.querySelector('.js-plan-trigger[data-plan="pro"]')?.getAttribute('aria-disabled') === 'true',
      proText: document.querySelector('.js-plan-trigger[data-plan="pro"]')?.textContent?.trim()
    })`);
    assert.equal(activePricing.proDisabled, false);
    assert.equal(activePricing.proText, 'Choose Pro — $15/mo');

    assert.equal(await cdp.eval("document.querySelectorAll('[data-boost]').length"), 3);
    // r98n: mini is absent from config.boostPacks, but with card checkout
    // on that is not proof of unavailability — the click must reach
    // checkout (750 credits / $5), which resolves packs server-side.
    await cdp.eval("document.querySelector('[data-boost=mini]').click()");
    await cdp.eval(`new Promise((r, rej) => {
      const deadline = Date.now() + 8000;
      const tick = () => {
        if (location.pathname + location.search === '/checkout?pack=mini'
          && document.getElementById('summaryCredits')?.textContent === '750 credits') return r();
        if (Date.now() > deadline) return rej(new Error('Boost checkout timeout: ' + location.pathname + location.search));
        setTimeout(tick, 25);
      };
      tick();
    })`);
    assert.equal(await cdp.eval("document.getElementById('summaryTotalPrice').textContent"), "$5.00");
    await goto(baseUrl + "/checkout?pack=standard");
    assert.equal(await cdp.eval("document.getElementById('summaryCredits').textContent"), "2,000 credits");
    assert.equal(await cdp.eval("document.getElementById('summaryTotalPrice').textContent"), "$10.00");
    assert.equal(await cdp.eval("document.getElementById('checkoutProceedBtn').disabled"), false);
    assert.equal(await cdp.eval("document.querySelector('.checkout-plan-tabs').hidden"), true);
    await goto(baseUrl + "/checkout?plan=pro&cycle=monthly");
    const activeCheckout = await cdp.eval(`({
      proceedHidden: document.getElementById('checkoutProceedBtn')?.hidden,
      freeHidden: document.getElementById('checkoutFreeCta')?.hidden
    })`);
    assert.equal(activeCheckout.proceedHidden, false);
    assert.equal(activeCheckout.freeHidden, true);

    for (const [plan, monthly, annual, credits] of [
      ["lite", "5.00", "48.00", "1,000"], ["pro", "15.00", "144.00", "3,500"],
      ["max", "29.00", "278.00", "7,500"], ["ultra", "49.00", "470.00", "15,000"]
    ]) {
      for (const cycle of ["monthly", "annual"]) {
        await cdp.eval(`document.querySelector('[data-checkout-plan="${plan}"]').click();document.querySelector('[data-checkout-cycle="${cycle}"]').click()`);
        const summary = await cdp.eval(`[document.getElementById("summaryTotalPrice").textContent,document.getElementById("summaryCredits").textContent]`);
        assert.equal(summary[0], "$" + (cycle === "annual" ? annual + "/yr" : monthly + "/mo"));
        assert.ok(summary[1].startsWith(credits + " credits / month"));
      }
    }
    await cdp.eval("document.getElementById('checkoutProceedBtn').click()");
    await cdp.eval(`new Promise(resolve => {
      const stop = Date.now() + 3000;
      const check = () => !document.getElementById('checkoutProceedBtn').disabled || Date.now() > stop ? resolve() : setTimeout(check,30);
      check();
    })`);
    assert.equal(await cdp.eval("document.getElementById('checkoutActionStatus').textContent"), "Test payment unavailable");
    assert.equal(await cdp.eval("document.getElementById('checkoutProceedBtn').disabled"), false);
    assert.deepEqual(pageErrors, [], `Expected zero runtime exceptions, got: ${pageErrors.join("; ")}`);
  } finally {
    cdp.close();
    browser.kill();
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
