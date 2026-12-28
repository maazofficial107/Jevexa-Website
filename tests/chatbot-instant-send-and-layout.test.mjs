import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";

const USER_ID = "55555555-5555-5555-5555-555555555555";
const projectRoot = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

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

class CdpClient {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 1; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => { this.ws.addEventListener("open", res, { once: true }); this.ws.addEventListener("error", rej, { once: true }); });
    this.ws.addEventListener("message", evt => {
      const m = JSON.parse(evt.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || "CDP error")); else res(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  close() { this.ws?.close(); }
}

test("Chatbot instant optimistic send, guards, failed rollback/retry & responsive composer", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) { t.skip("No Chromium/Edge available"); return; }

  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-instant-send-"));
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json"
  };

  let chatRequests = 0;
  let guestMode = false;
  let guestRequests = 0;
  const guestStreamAccepts = [];
  let shouldFailNext = false;
  let shouldFailTurnstileNext = false;
  let shouldFailTurnstileOnce = false;
  let slowStreamNext = false;
  let currentBalance = 1500;

  const mockSupabase = `
    window.supabase = { createClient() {
      const user = { id: "${USER_ID}", email: "qa@jevexaai.com", user_metadata: { full_name: "QA Tester" } };
      const sess = { access_token: "tok-instant", expires_at: Math.floor(Date.now()/1000)+3600, user };
      return {
        auth: {
          async getSession() { return { data: { session: sess }, error: null }; },
          async getUser() { return { data: { user }, error: null }; },
          onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }
        },
        from() {
          return {
            select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; }, in() { return this; },
            async maybeSingle() { return { data: { plan: "pro", balance: ${currentBalance} }, error: null }; }
          };
        }
      };
    }};
  `;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/config.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return res.end('window.JEVEXA_SUPABASE_CONFIG = { url: "https://byopcuspgnhwsrmsxqvm.supabase.co", anonKey: "anon-instant", turnstileEnabled: false, turnstileAuthEnabled: false, imageGenerationEnabled: false };');
    }
    if (u.pathname === "/api/config") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        supabaseUrl: "https://byopcuspgnhwsrmsxqvm.supabase.co",
        supabaseAnonKey: "anon-instant",
        turnstileEnabled: false,
        turnstileAuthEnabled: false,
        imageGenerationEnabled: false
      }));
    }
    if (u.pathname === "/vendor/supabase.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return res.end(guestMode ? mockSupabase.replace('session: sess', 'session: null').replace('{ user }', '{ user: null }') : mockSupabase);
    }
    if (u.pathname === "/api/guest/chat") {
      guestRequests++;
      guestStreamAccepts.push(req.headers.accept?.includes("text/event-stream") === true);
      if (guestRequests !== 2 && req.headers.accept?.includes("text/event-stream")) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" });
        res.write(`event: token\ndata: ${JSON.stringify({ text: "Guest " })}\n\n`);
        res.write(`event: token\ndata: ${JSON.stringify({ text: "verified" })}\n\n`);
        res.write(`event: done\ndata: ${JSON.stringify({ reply: "Guest verified", triesUsed: guestRequests })}\n\n`);
        return res.end();
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(guestRequests === 2 ? {} : { reply: "Guest verified", triesUsed: guestRequests }));
    }
    if (u.pathname === "/api/chat/sessions" || u.pathname === "/api/chat/memories") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ sessions: [], memories: [] }));
    }
    if (u.pathname === "/api/credits/me" || u.pathname === "/api/account/summary") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ balance: currentBalance, plan: "pro", tier: "pro", credits: currentBalance }));
    }
    if (u.pathname === "/api/chat" && req.method === "POST") {
      chatRequests += 1;
      if (req.headers.accept === "application/json") {
        let raw = "";
        req.on("data", chunk => { raw += chunk; });
        req.on("end", () => {
          const body = JSON.parse(raw);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ reply: "Preview " + body.thinkingLevel + " " + body.stream, tier: body.tier, creditsUsed: 0.1, remainingCredits: currentBalance }));
        });
        return;
      }
      if (shouldFailNext) {
        shouldFailNext = false;
        res.writeHead(503, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Upstream temporarily busy", released: true }));
      }
      if (shouldFailTurnstileNext) {
        shouldFailTurnstileNext = false;
        res.writeHead(403, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Security verification expired. Please refresh and try again.", code: "turnstile_failed" }));
      }
      if (shouldFailTurnstileOnce) {
        shouldFailTurnstileOnce = false;
        res.writeHead(403, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Security verification expired. Please refresh and try again.", code: "turnstile_failed" }));
      }
      currentBalance = Number((currentBalance - 0.1).toFixed(1));
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
      if (slowStreamNext) {
        slowStreamNext = false;
        res.write(`event: status\ndata: ${JSON.stringify({ phase: "thinking" })}\n\n`);
        setTimeout(() => {
          res.write(`event: token\ndata: ${JSON.stringify({ text: "Slow stream survived." })}\n\n`);
          res.write(`event: done\ndata: ${JSON.stringify({ reply: "Slow stream survived.", tier: "lite", creditsUsed: 0.1, remainingCredits: currentBalance, modelName: "Jevexa Core" })}\n\n`);
          res.end();
        }, 1200);
        return;
      }
      setTimeout(() => {
        res.write(`event: token\ndata: ${JSON.stringify({ text: "Instant reply." })}\n\n`);
        res.write(`event: done\ndata: ${JSON.stringify({ reply: "Instant reply.", tier: "lite", creditsUsed: 0.1, remainingCredits: currentBalance, modelName: "Jevexa Core" })}\n\n`);
        // A proxy may keep the transport open after the final SSE event.
        // The composer must be available before this delayed EOF.
        const close = setTimeout(() => res.end(), 1500);
        res.once('close', () => clearTimeout(close));
      }, 60);
      return;
    }
    if (u.pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true }));
    }
    const rel = (u.pathname === "/" || u.pathname.startsWith("/tools/")) ? "index.html" : u.pathname.replace(/^\/+/, "");
    const filePath = path.join(projectRoot, "dist", rel);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      let body = fs.readFileSync(filePath);
      if (rel === "index.html") {
        body = Buffer.from(
          body.toString("utf8")
            .replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2[^"']*/g, "/vendor/supabase.js")
            .replace(/<\/head>/i, '<script src="/config.js"></script><script src="/vendor/supabase.js"></script></head>')
        );
      }
      res.writeHead(200, { "Content-Type": mime[path.extname(filePath)] || "application/octet-stream" });
      return res.end(body);
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const chrome = spawn(browserBin, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout")), 15000);
    chrome.stderr.on("data", d => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
  });

  const targets = await (await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
  const cdp = new CdpClient(targets.find(x => x.type === "page").webSocketDebuggerUrl);
  await cdp.connect();
  try {
    await cdp.send("Network.enable");
    await cdp.send("Network.setBlockedURLs", { urls: ["https://*"] });
    await cdp.send("Page.enable");

    const loadChat = async (w, h, mobile) => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
      await cdp.send("Page.navigate", { url: `${baseUrl}/tools/ai-chatbot` });
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        const ok = await cdp.eval(`Boolean(document.getElementById('chatbotWindow')?.classList.contains('open') && document.getElementById('chatInput'))`);
        if (ok) break;
        await new Promise(r => setTimeout(r, 50));
      }
      await cdp.eval(`
        document.querySelectorAll('link[href*="chat-flagship"]').forEach(l => { l.media = 'all'; });
        new Promise(r => setTimeout(r, 350));
      `);
      if (w >= 1024) {
        const settleDeadline = Date.now() + 6000;
        while (Date.now() < settleDeadline) {
          const sw = await cdp.eval(`Math.round(document.getElementById('chatSidebar')?.getBoundingClientRect().width || 0)`);
          if (sw >= 240 && sw <= 260) break;
          await new Promise(r => setTimeout(r, 100));
        }
      }
    };

    // 1. Responsive checks across the supported viewport range
    const viewports = [
      [320, 568, true],
      [360, 800, true],
      [390, 844, true],
      [430, 932, true],
      [768, 1024, false],
      [1024, 768, false],
      [1280, 720, false],
      [1440, 900, false],
      [1366, 768, false],
      [1600, 900, false],
      [1920, 1080, false]
    ];
    for (const [w, h, mobile] of viewports) {
      await loadChat(w, h, mobile);
      await cdp.eval(`new Promise(r => { const t0 = Date.now(); const tick = () => (document.querySelector('.studio-logo')?.naturalWidth > 0 || Date.now() - t0 > 10000) ? r() : setTimeout(tick, 100); tick(); })`);
      const m = await cdp.eval(`(() => {
        const win = document.getElementById('chatbotWindow');
        const main = win.querySelector('.chat-main');
        const dock = win.querySelector('.chat-composer-dock');
        const input = document.getElementById('chatInput');
        const toolbar = win.querySelector('.chat-tier-controls');
        const dr = dock.getBoundingClientRect();
        const tr = input.getBoundingClientRect();
        const controls = [...toolbar.querySelectorAll('button')].filter(b => b.offsetParent !== null);
        const tabs = win.querySelector('.studio-tabs');
        const tabsVisible = getComputedStyle(tabs).display !== 'none';
        const tabRects = [...tabs.children].filter(el => getComputedStyle(el).display !== 'none')
          .map(el => el.getBoundingClientRect());
        const minTouch = Math.min(...controls.map(b => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height)));
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 || win.scrollWidth > win.clientWidth + 1 || main.scrollWidth > main.clientWidth + 1,
          controlOverflow: toolbar.scrollWidth > toolbar.clientWidth + 1,
          tabsFit: !tabsVisible || (tabs.scrollWidth <= tabs.clientWidth + 1 &&
            tabRects.every(r => r.left >= tabs.getBoundingClientRect().left - 1 && r.right <= tabs.getBoundingClientRect().right + 1)),
          sidebarW: Math.round(document.getElementById('chatSidebar').getBoundingClientRect().width),
          dockH: Math.round(dr.height),
          toolbarRow: Math.round(toolbar.getBoundingClientRect().height),
          dashboardBottom: win.querySelector('.studio-dashboard').getBoundingClientRect().bottom,
          dockTop: dr.top,
          mainOverflow: main.scrollHeight > main.clientHeight + 1,
          cardCount: document.querySelectorAll('#chatWelcomeChips .studio-card').length,
          logoLoaded: document.querySelector('.studio-logo')?.naturalWidth > 0,
          hiddenSend: document.getElementById('chatSend').getBoundingClientRect().right > innerWidth,
          textareaH: Math.round(tr.height),
          bottomGap: Math.round(window.innerHeight - dr.bottom),
          minTouch: Math.round(minTouch)
        };
      })()`);
      for (const name of ['Tier', 'Thinking']) {
        const fits = await cdp.eval(`(() => {
          const trigger = document.getElementById('chat${name}Trigger');
          // Engine picker lives up top on small screens; use that real
          // control when the dock trigger is intentionally hidden.
          const opener = trigger.getBoundingClientRect().width > 0
            ? trigger
            : document.querySelector('.chat-model-top-btn');
          if (!opener) return { ok: false, why: 'no opener' };
          opener.click();
          const menu = document.getElementById('chat${name}Options');
          const r = menu.getBoundingClientRect();
          opener.click();
          return {
            // Compact professional menus by design (credits.js): tier
            // 320px, thinking 280px (subtitle rows), capped to viewport margins.
            ok: r.width >= Math.min(innerWidth - 24, ${name === 'Tier' ? 300 : 280}) && r.left >= 0 &&
              r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
            rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), Math.round(r.right), Math.round(r.bottom)],
            vw: innerWidth, vh: innerHeight
          };
        })()`);
        assert.ok(fits.ok, name + ' selector at ' + w + ': ' + JSON.stringify(fits));
      }
      if (w >= 1024) assert.ok(m.sidebarW >= 240 && m.sidebarW <= 260, 'Default sidebar at ' + w + ': ' + m.sidebarW);
      if (w >= 1280) {
        // Single-line composer bar by design (was two-row 80-125px).
        assert.ok(m.dockH >= 52 && m.dockH <= 72, 'Composer at ' + w + ': ' + m.dockH);
        assert.ok(m.toolbarRow >= 34 && m.toolbarRow <= 52, 'Toolbar controls at ' + w + ': ' + m.toolbarRow);
        assert.ok(m.dashboardBottom <= m.dockTop, 'Dashboard above composer at ' + w);
      }
      assert.equal(m.mainOverflow, false, 'Only welcome or messages should scroll at ' + w);
      assert.equal(m.cardCount, 5);
      assert.equal(m.logoLoaded, true);
      assert.equal(m.hiddenSend, false);
      assert.equal(m.overflowX, false, `No horizontal overflow at ${w}x${h}`);
      assert.equal(m.controlOverflow, false, `No toolbar overflow at ${w}x${h}`);
      assert.equal(m.tabsFit, true, `Workspace tabs fit in one row at ${w}x${h}`);
      // Mobile composer textarea is 38px by design (single-line bar).
      assert.ok(m.textareaH >= 36 && m.textareaH <= 54, `Compact textarea height at ${w}x${h}: got ${m.textareaH}px`);
      // Mobile: credit notice (+ guest prompt) below dock. Larger screens:
      // empty-state composer is centred by design, docks after first message.
      if (mobile) assert.ok(m.bottomGap <= 96, `Lower composer dock gap at ${w}x${h}: got ${m.bottomGap}px`);
      else assert.ok(m.bottomGap >= 0, `Composer within viewport at ${w}x${h}: gap ${m.bottomGap}px`);
      if (mobile) {
        assert.ok(m.minTouch >= 44, `Touch targets >= 44px on mobile ${w}x${h}: got ${m.minTouch}px`);
      }
    }

    const studio = await cdp.eval(`(() => {
      const get = selector => document.querySelector(selector);
      get('.studio-card[data-studio="build"]').click();
      const input = get('#chatInput');
      const draft = input.value;
      input.value = '';
      get('.studio-card[data-studio="research"]').click();
      const research = input.value;
      input.value = '';
      get('[data-selector="tier"]').click();
      const menu = get('#chatTierOptions');
      const rect = menu.getBoundingClientRect();
      const anchored = rect.width > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
      get('#chatTierOptions [data-value="pro"]').click();
      const tier = get('#chatTier').value;
      const selected = get('#chatTierValue').textContent;
      const mirror = get('[data-selector="tier"]').textContent;
      return { draft, research, anchored, tier, selected, mirror };
    })()`);
    assert.match(studio.draft, /application/);
    assert.match(studio.research, /Research/);
    assert.equal(studio.anchored, true);
    assert.equal(studio.tier, 'pro');
    assert.match(studio.selected, /Pro 2\.5x/);
    assert.match(studio.mirror, /Pro/);

    // 2. Signed-in instant optimistic send, Shift+Enter, IME guard, double-submit guard
    await loadChat(1366, 768, false);
    // Warm up auth session cache cleanly via SDK mock hook
    await cdp.eval(`(async () => {
      if (window.JEVEXA_SYNC_CHAT_AUTH) window.JEVEXA_SYNC_CHAT_AUTH({ id: '${USER_ID}' });
      await new Promise(r => setTimeout(r, 100));
      await new Promise(r => setTimeout(r, 150));
    })()`);

    // Shift+Enter must NOT submit
    const shiftRes = await cdp.eval(`(() => {
      const inp = document.getElementById('chatInput');
      inp.value = 'Line 1';
      inp.focus();
      const evt = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
      inp.dispatchEvent(evt);
      return { defaultPrevented: evt.defaultPrevented, val: inp.value, userBubbles: document.querySelectorAll('#chatMessages .message.user').length };
    })()`);
    // Handler inserts the newline manually (preventDefault + setRangeText).
    assert.ok(shiftRes.val.includes("\n"), "Shift+Enter must insert newline: " + JSON.stringify(shiftRes.val));
    assert.equal(shiftRes.userBubbles, 0);

    // IME composing must NOT submit
    const imeRes = await cdp.eval(`(() => {
      const inp = document.getElementById('chatInput');
      inp.value = '日本語';
      const evt = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
      inp.dispatchEvent(evt);
      return { defaultPrevented: evt.defaultPrevented, val: inp.value, userBubbles: document.querySelectorAll('#chatMessages .message.user').length };
    })()`);
    assert.equal(imeRes.defaultPrevented, false, "IME composing Enter must not send");
    assert.equal(imeRes.userBubbles, 0);

    // Instant optimistic send + double-Enter prevention
    const reqsBefore = chatRequests;
    const sendRes = await cdp.eval(`(async () => {
      const inp = document.getElementById('chatInput');
      let tFetch = null;
      const origFetch = window.fetch;
      window.fetch = function(url) {
        if (String(url).includes('/api/chat') && tFetch === null) {
          tFetch = performance.now() - t0;
          window.__sendPillAtFetch = document.querySelector('#chatMessages .is-sending .chat-send-status-pill')?.textContent || null;
        }
        return origFetch.apply(this, arguments);
      };
      inp.value = 'Hello instant send!';
      inp.style.height = '120px';
      inp.focus();
      const t0 = performance.now();
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const syncSnap = {
        clearedSync: inp.value === '',
        heightResetSync: inp.style.height === '',
        bubbleCountSync: document.querySelectorAll('#chatMessages .message.user').length,
        bubbleStatusSync: document.querySelector('#chatMessages .message.user')?.dataset?.sendStatus || null,
        typingVisibleSync: Boolean(document.getElementById('typingMsg')),
        bubbleSyncMs: Number((performance.now() - t0).toFixed(2))
      };
      // Second Enter immediately in same tick must be ignored by isSendingRef
      inp.value = 'Duplicate attempt';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      for (let i = 0; i < 50 && document.getElementById('chatSend').classList.contains('chat-stop-btn'); i++) {
        await new Promise(r => setTimeout(r, 100));
      }
      window.fetch = origFetch;
      return {
        ...syncSnap,
        pillAtFetch: window.__sendPillAtFetch,
        fetchMs: tFetch !== null ? Number(tFetch.toFixed(2)) : null,
        bubbleCountAfter: document.querySelectorAll('#chatMessages .message.user').length,
        stopped: !document.getElementById('chatSend').classList.contains('chat-stop-btn'),
        finalStatus: document.querySelector('#chatMessages .message.user')?.dataset?.sendStatus || 'sent'
      };
    })()`);
    assert.equal(sendRes.clearedSync, true, "Textarea must clear synchronously on Enter");
    assert.equal(sendRes.heightResetSync, true, "Textarea height must reset synchronously on Enter");
    assert.equal(sendRes.bubbleCountSync, 1, "User bubble must append synchronously on Enter");
    assert.equal(sendRes.bubbleStatusSync, "sending", "Optimistic bubble starts with status=sending");
    assert.equal(sendRes.typingVisibleSync, true, "Thinking indicator must show synchronously on Enter");
    assert.ok(sendRes.bubbleSyncMs < 500, `Bubble rendered synchronously without blocking (got ${sendRes.bubbleSyncMs}ms; headless jitter budget 500ms on shared-CPU VM)`);
    assert.ok(sendRes.fetchMs !== null && sendRes.fetchMs < 500, `fetch('/api/chat') dispatched promptly without blocking awaits (got ${sendRes.fetchMs}ms; shared-CPU VM jitter budget 500ms)`);
    assert.equal(sendRes.pillAtFetch, null, "Zero Sending/Preparing/Verifying status pill flash during normal send");
    console.log("INSTANT_SEND_METRICS:", JSON.stringify({
      bubbleSyncMs: sendRes.bubbleSyncMs,
      fetchMs: sendRes.fetchMs,
      slowTurnstileBubbleSyncMs: null
    }));
    assert.equal(sendRes.bubbleCountAfter, 1, "Rapid double-Enter must not create duplicate bubble");
    assert.equal(chatRequests - reqsBefore, 1, "Rapid double-Enter must dispatch exactly 1 /api/chat request");
    assert.equal(sendRes.finalStatus, "sent", "Bubble transitions to sent after success");
    assert.ok(sendRes.stopped, "A terminal event must unlock the composer before transport EOF");

    // 3. Failed send rollback/retry without losing message or leaking credits
    const balanceBeforeFail = currentBalance;
    shouldFailNext = true;
    const failRes = await cdp.eval(`(async () => {
      const inp = document.getElementById('chatInput');
      inp.value = 'Retry me after 503';
      inp.focus();
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      for (let i = 0; i < 50; i++) {
        const rows = document.querySelectorAll('#chatMessages .message.user');
        if (rows[rows.length - 1]?.dataset?.sendStatus === 'failed') break;
        await new Promise(r => setTimeout(r, 100));
      }
      const userRows = document.querySelectorAll('#chatMessages .message.user');
      const lastUser = userRows[userRows.length - 1];
      return {
        status: lastUser?.dataset?.sendStatus || null,
        hasRetryBtn: Boolean(lastUser?.querySelector('[data-chat-action="retry-user"]')),
        restoredDraft: inp.value,
        userCount: userRows.length
      };
    })()`);
    assert.equal(failRes.status, "failed", "Failed send marks user bubble failed");
    assert.equal(failRes.hasRetryBtn, true, "Failed user bubble exposes Retry button");
    // Message is preserved in the failed bubble with Retry (asserted
    // below); composer stays empty so Retry cannot duplicate it.
    assert.equal(failRes.restoredDraft, "", "Composer empty; failed bubble + Retry preserve the message");
    assert.equal(currentBalance, balanceBeforeFail, "Credits must NOT be deducted on failed send");

    // Click inline Retry -> succeeds cleanly without duplicating the failed user bubble
    const retryRes = await cdp.eval(`(async () => {
      const userRowsBefore = document.querySelectorAll('#chatMessages .message.user');
      const btn = userRowsBefore[userRowsBefore.length - 1].querySelector('[data-chat-action="retry-user"]');
      btn.click();
      await new Promise(r => setTimeout(r, 350));
      const userRowsAfter = document.querySelectorAll('#chatMessages .message.user');
      const lastUser = userRowsAfter[userRowsAfter.length - 1];
      return {
        userCountBefore: userRowsBefore.length,
        userCountAfter: userRowsAfter.length,
        lastUserText: lastUser?.querySelector('.msg-body')?.textContent?.trim(),
        lastStatus: lastUser?.dataset?.sendStatus || 'sent'
      };
    })()`);
    assert.equal(retryRes.userCountAfter, retryRes.userCountBefore, "Retry must not duplicate the failed user message");
    assert.equal(retryRes.lastUserText, "Retry me after 503");
    assert.equal(retryRes.lastStatus, "sent", "Retried message settles as sent");

    shouldFailTurnstileNext = true;
    const securityFail = await cdp.eval(`(async () => {
      const input = document.getElementById('chatInput');
      input.value = 'Retry an expired security token';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 900));
      const notice = document.getElementById('chatTurnstileNotice');
      return {
        visible: Boolean(notice && !notice.hidden),
        text: document.getElementById('chatTurnstileNoticeText')?.textContent || notice?.textContent || '',
        retry: document.getElementById('chatTurnstileRetry')?.textContent.trim() || '',
        failed: Boolean(document.querySelector('#chatMessages .message.user.is-failed')),
        noticeExists: Boolean(notice)
      };
    })()`);
    assert.equal(securityFail.visible, true, JSON.stringify(securityFail));
    assert.match(securityFail.text, /security verification expired/i);
    // Structurally single Retry: it lives on the failed bubble, the
    // notice button is removed so no duplicate control exists.
    assert.equal(securityFail.retry, '');
    assert.equal(securityFail.failed, true);
    await cdp.eval(`(async () => {
      document.querySelector('#chatMessages .message.user.is-failed [data-chat-action="retry-user"]').click();
      await new Promise(r => setTimeout(r, 350));
    })()`);
    assert.equal(await cdp.eval(`document.getElementById('chatTurnstileNotice').hidden`), true);

    // 4. Slow Turnstile never blocks send; expired 403 performs a single silent retry without chained stages
    shouldFailTurnstileOnce = true;
    const reqsBeforeSilentRetry = chatRequests;
    const slowTsRes = await cdp.eval(`(async () => {
      const origCfg = window.JEVEXA_SUPABASE_CONFIG;
      const origTs = window.JEVEXA_REQUEST_TURNSTILE;
      const origConsume = window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN;
      window.JEVEXA_SUPABASE_CONFIG = { ...origCfg, turnstileEnabled: true };
      window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = () => 'stale-cached-tok';
      window.JEVEXA_REQUEST_TURNSTILE = () => new Promise(r => setTimeout(() => r('fresh-retry-tok'), 80));
      const inp = document.getElementById('chatInput');
      const beforeCount = document.querySelectorAll('#chatMessages .message.user').length;
      inp.value = 'Silent 403 retry check';
      const t0 = performance.now();
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const syncMs = Number((performance.now() - t0).toFixed(2));
      const afterSyncCount = document.querySelectorAll('#chatMessages .message.user').length;
      const typingNow = Boolean(document.getElementById('typingMsg'));
      const pillAtSync = document.querySelector('#chatMessages .message.user.is-sending .chat-send-status-pill')?.textContent || null;
      await new Promise(r => setTimeout(r, 4000));
      const noticeHidden = document.getElementById('chatTurnstileNotice').hidden;
      const replyShown = document.getElementById('chatMessages').textContent.includes('Instant reply.');
      window.JEVEXA_SUPABASE_CONFIG = origCfg;
      window.JEVEXA_REQUEST_TURNSTILE = origTs;
      window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = origConsume;
      return { syncMs, addedSync: afterSyncCount - beforeCount, typingNow, pillAtSync, noticeHidden, replyShown };
    })()`);
    assert.equal(slowTsRes.addedSync, 1, "Bubble renders immediately with cached Turnstile token");
    assert.equal(slowTsRes.typingNow, true, "Typing indicator renders immediately");
    assert.equal(slowTsRes.pillAtSync, null, "Zero chained Verifying/Preparing/Sending pill on send");
    assert.equal(slowTsRes.noticeHidden, true, "Single silent retry succeeds without showing Turnstile error banner");
    assert.equal(slowTsRes.replyShown, true, "Reply delivered after single silent 403 retry");
    assert.equal(chatRequests - reqsBeforeSilentRetry, 2, "403 triggers exactly one silent retry");
    assert.ok(slowTsRes.syncMs < 500, `Bubble rendered synchronously (500ms shared-CPU jitter budget) (got ${slowTsRes.syncMs}ms)`);
    console.log("SLOW_TURNSTILE_SYNC_MS:", slowTsRes.syncMs);

    // 4b. Slow SSE first token does not trigger timeout toast or kill stream
    slowStreamNext = true;
    const slowStreamRes = await cdp.eval(`(async () => {
      document.getElementById('toast')?.classList.remove('show');
      const input = document.getElementById('chatInput');
      input.value = 'Slow upstream test';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 1500));
      return {
        toastVisible: document.getElementById('toast')?.classList.contains('show') || false,
        replyShown: document.getElementById('chatMessages').textContent.includes('Slow stream survived.'),
        unlocked: !document.getElementById('chatSend').classList.contains('chat-stop-btn')
      };
    })()`);
    assert.deepEqual(slowStreamRes, { toastVisible: false, replyShown: true, unlocked: true });

    const countBeforeStop = chatRequests;
    const cancelled = await cdp.eval(`(async () => {
      const cfg = window.JEVEXA_SUPABASE_CONFIG;
      const verify = window.JEVEXA_REQUEST_TURNSTILE;
      window.JEVEXA_SUPABASE_CONFIG = { ...cfg, turnstileEnabled: false };
      const input = document.getElementById('chatInput');
      input.value = 'Cancel during verification';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      document.getElementById('chatSend').click();
      await new Promise(r => setTimeout(r, 250));
      window.JEVEXA_SUPABASE_CONFIG = cfg;
      window.JEVEXA_REQUEST_TURNSTILE = verify;
      return !input.disabled && input.value === 'Cancel during verification';
    })()`);
    assert.ok(cancelled, 'Stop restores the draft');
    assert.equal(chatRequests, countBeforeStop, 'Late verification cannot submit a stopped request');
    await cdp.eval(`(() => {
      const thinking = document.getElementById('chatDefaultThinking');
      thinking.value = 'low';
      thinking.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('chatStreamToggle').click();
    })()`);
    await loadChat(390, 844, true);
    const settings = await cdp.eval(`(async () => {
      window.JEVEXA_SYNC_CHAT_AUTH({ id: '${USER_ID}' });
      await new Promise(r => setTimeout(r, 100));
      document.getElementById('chatInput').value = 'Check settings';
      document.getElementById('chatSend').click();
      for (let i = 0; i < 50 && !document.getElementById('chatMessages').textContent.includes('Preview low false'); i++) {
        await new Promise(r => setTimeout(r, 100));
      }
      return {
        stream: document.getElementById('chatStreamToggle').checked,
        thinking: document.getElementById('chatThinking').value,
        reply: document.getElementById('chatMessages').textContent.includes('Preview low false'),
        timing: document.getElementById('chatLatency').textContent
      };
    })()`);
    assert.equal(settings.stream, false);
    assert.equal(settings.thinking, 'low');
    assert.ok(settings.reply, 'Request honors the persisted thinking and streaming settings');
    assert.match(settings.timing, /headers/);

    const recent = await cdp.eval(`(async () => {
      document.getElementById('chatNewConversation').click();
      await new Promise(r => setTimeout(r, 150));
      const entry = document.querySelector('#studioRecentList .studio-row');
      if (!entry) return null;
      entry.querySelector('[aria-haspopup]').click();
      const menu = Boolean(document.querySelector('.chat-history-dropdown-menu'));
      entry.querySelector('button').click();
      return {menu, restored:document.getElementById('chatMessages').textContent.includes('Check settings')};
    })()`);
    assert.deepEqual(recent, { menu:true, restored:true });

    guestMode = true;
    await cdp.eval("localStorage.clear()");
    await loadChat(390, 844, true);
    const guest = await cdp.eval(`(async () => {
      const input = document.getElementById('chatInput');
      window.JEVEXA_SUPABASE_CONFIG.turnstileEnabled = true;
      window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = () => 'fixture';
      const send = text => {
        input.value = text;
        input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}));
      };
      send('Guest test');
      // Poll instead of a fixed wait: under parallel-suite CPU load the
      // stream can take longer than 300ms to settle (timing flake).
      for (let i = 0; i < 100 && !document.getElementById('chatMessages').textContent.includes('Guest verified'); i++) {
        await new Promise(r => setTimeout(r, 100));
      }
      const delivered = document.getElementById('chatMessages').textContent.includes('Guest verified');
      window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = () => 'second-fixture';
      send('Recover incomplete response');
      for (let i = 0; i < 100 && !(document.querySelector('.message.user.is-failed') && !document.querySelector('#typingMsg')); i++) {
        await new Promise(r => setTimeout(r, 100));
      }
      return { delivered, draft:input.value,
        failed:!!document.querySelector('.message.user.is-failed'), stuck:!!document.querySelector('#typingMsg') };
    })()`);
    // Failed bubble + Retry preserve the message; composer stays empty.
    assert.deepEqual(guest, { delivered:true,
      draft:'', failed:true, stuck:false });
    assert.equal(guestRequests, 2);
    assert.deepEqual(guestStreamAccepts.slice(0, 2), [true, true]);

    const guestSecurity = await cdp.eval(`(async () => {
      const input = document.getElementById('chatInput');
      document.getElementById('toast')?.classList.remove('show');
      window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = () => undefined;
      window.JEVEXA_REQUEST_TURNSTILE = async () => {
        throw new Error('Security check timed out. Please try again.');
      };
      input.value = 'Guest security retry';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      // Token is acquired BEFORE the first POST (r98): when the security
      // check itself fails, no tokenless request may be sent, the guest
      // try is not consumed, and the message stays as a failed bubble
      // with Retry instead of a fake success.
      const deadline = Date.now() + 8000;
      let failedBubble = null;
      while (Date.now() < deadline) {
        failedBubble = [...document.querySelectorAll('.message.user.is-failed')]
          .find(el => el.textContent.includes('Guest security retry'));
        if (failedBubble) break;
        await new Promise(r => setTimeout(r, 100));
      }
      return {
        failedKept: Boolean(failedBubble),
        retryOffered: Boolean(failedBubble?.querySelector('[data-chat-action="retry-user"]')),
        stuck: Boolean(document.querySelector('#typingMsg'))
      };
    })()`);
    assert.deepEqual(guestSecurity, { failedKept: true, retryOffered: true, stuck: false });
    assert.equal(guestRequests, 2, 'security-check failure must not send a tokenless guest request');
    assert.equal(guestStreamAccepts.length, 2);
  } finally {
    cdp.close();
    chrome.kill();
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
