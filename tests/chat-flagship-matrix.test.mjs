import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { navigateLocal, prepareLocalBrowser, screenshotDirectory, findBrowserExecutable} from "./local-browser.mjs";

const USER_ID = "44444444-4444-4444-4444-444444444444";
const projectRoot = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
// Assigned per-test by screenshotDirectory(t, suite): disposable tmp dir
// by default, JEVEXA_TEST_ARTIFACTS/<suite> when retention is requested.
let screenshotDir;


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
  close() { this.ws?.close(); }
}

const VIEWPORTS = [
  [320, 568, true],
  [360, 800, true],
  [375, 667, true],
  [390, 844, true],
  [430, 932, true],
  [768, 1024, false],
  [1024, 768, false],
  [1280, 800, false],
  [1440, 900, false],
  [1920, 1080, false],
  [2560, 1440, false]
];

test("Flagship Matrix E2E: 11 viewports x dark/light layout + full interactive actions & 12-tab settings persistence", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) { t.skip("No Chromium/Edge available"); return; }

  screenshotDir = await screenshotDirectory(t, "chat-flagship-matrix");
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-flagship-matrix-"));
  const mimeTypes = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };

  let chatCallCount = 0;
  let lastChatMessageLen = 0;
  let longErrorTriggeredOnce = false;
  let feedbackPosts = [];
  let serverSessions = [];
  let serverMemories = [];

  const mockSupabase = `
    window.supabase = { createClient() {
      const user = { id: "${USER_ID}", email: "qa@jevexaai.com", user_metadata: { full_name: "QA Tester" } };
      const sess = { access_token: "matrix-tok", expires_at: Math.floor(Date.now()/1000)+3600, user };
      return {
        auth: {
          async getSession() { return { data: { session: sess }, error: null }; },
          async getUser() { return { data: { user }, error: null }; },
          onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }
        },
        from() {
          return {
            select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; }, in() { return this; },
            async maybeSingle() { return { data: { plan: "pro", balance: 3000 }, error: null }; }
          };
        }
      };
    } };
  `;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/config.js") { res.writeHead(200, { "Content-Type": "application/javascript" }); res.end('window.JEVEXA_SUPABASE_CONFIG = { url: "https://byopcuspgnhwsrmsxqvm.supabase.co", anonKey: "matrix-anon" };'); return; }
    if (u.pathname === "/mock-supabase.js") { res.writeHead(200, { "Content-Type": "application/javascript" }); res.end(mockSupabase); return; }
    if (u.pathname === "/api/health") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true}'); return; }
    if (u.pathname === "/api/guest/status") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"chat":{"triesUsed":0}}'); return; }
    if (u.pathname === "/api/memories") {
      let body = "";
      req.on("data", c => body += c);
      req.on("end", () => {
        if (req.method === "GET") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, memories: serverMemories })); return; }
        if (req.method === "POST") {
          const parsed = JSON.parse(body || "{}");
          const item = { id: `mem-${Date.now()}`, content: parsed.content || "", created_at: new Date().toISOString() };
          serverMemories.push(item);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, memory: item, memories: serverMemories }));
          return;
        }
        if (req.method === "DELETE") {
          const id = u.searchParams.get("id");
          serverMemories = id ? serverMemories.filter(m => m.id !== id) : [];
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, memories: serverMemories }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
      return;
    }
    if (u.pathname === "/api/chat/feedback") {
      let body = "";
      req.on("data", c => body += c);
      req.on("end", () => {
        feedbackPosts.push(JSON.parse(body || "{}"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
      return;
    }
    if (u.pathname === "/api/chat/sessions") {
      let body = "";
      req.on("data", c => body += c);
      req.on("end", () => {
        if (req.method === "GET") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, sessions: serverSessions })); return; }
        if (req.method === "PUT") {
          const { session } = JSON.parse(body || "{}");
          if (session?.id) {
            const idx = serverSessions.findIndex(s => s.id === session.id);
            if (idx >= 0) serverSessions[idx] = session; else serverSessions.push(session);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
          return;
        }
        if (req.method === "DELETE") {
          const id = u.searchParams.get("id");
          serverSessions = id ? serverSessions.filter(s => s.id !== id) : [];
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
      return;
    }
    if (u.pathname === "/api/chat") {
      let raw = "";
      req.on("data", c => raw += c);
      req.on("end", () => {
        const parsed = JSON.parse(raw || "{}");
        const msg = String(parsed.message || "");
        chatCallCount++;
        lastChatMessageLen = msg.length;

        // Simulate one-shot 502 for long 8,500-char retry verification
        if (msg.includes("TRIGGER_LONG_RETRY_ONCE") && !longErrorTriggeredOnce) {
          longErrorTriggeredOnce = true;
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Temporary upstream failure" }));
          return;
        }

        // Simulate real error for retry testing
        if (msg.includes("TRIGGER_ERROR")) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Temporary upstream failure" }));
          return;
        }

        // Simulate slow chunked stream for Stop Generation testing
        if (msg.includes("TRIGGER_SLOW_STREAM")) {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
          res.write(`event: status\ndata: ${JSON.stringify({ phase: "thinking" })}\n\n`);
          res.write(`event: token\ndata: ${JSON.stringify({ text: "Partial streamed text " })}\n\n`);
          let sent = 0;
          const timer = setInterval(() => {
            if (res.writableEnded || res.destroyed) { clearInterval(timer); return; }
            sent++;
            res.write(`event: token\ndata: ${JSON.stringify({ text: `chunk-${sent} ` })}\n\n`);
            if (sent >= 25) {
              clearInterval(timer);
              res.write(`event: done\ndata: ${JSON.stringify({ reply: "done", tier: "pro", modelName: "Jevexa Smart", creditsUsed: 0.5, remainingCredits: 2999.5 })}\n\n`);
              res.end();
            }
          }, 120);
          req.on("close", () => clearInterval(timer));
          return;
        }

        // Regular rich SSE response
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const reply = msg.toLowerCase().includes("continue")
          ? "Continued conclusion cleanly."
          : `**Matrix Reply #${chatCallCount}** for: ${msg}\n\n$$a^2 + b^2 = c^2$$\n\n\`\`\`js\nconsole.log(${chatCallCount});\n\`\`\``;
        res.write(`event: status\ndata: ${JSON.stringify({ phase: "thinking" })}\n\n`);
        res.write(`event: token\ndata: ${JSON.stringify({ text: reply })}\n\n`);
        res.write(`event: done\ndata: ${JSON.stringify({
          reply,
          tier: parsed.tier || "pro",
          modelName: "Jevexa Smart",
          creditsUsed: 0.4,
          remainingCredits: 2999.6,
          truncated: msg.includes("TRIGGER_TRUNC"),
          sources: [{ title: "W3C", url: "https://www.w3.org" }, { title: "Evil", url: "javascript:void(0)" }]
        })}\n\n`);
        res.end();
      });
      return;
    }

    let rel = u.pathname === "/" ? "index.html" : (u.pathname.startsWith("/tools/") && !/\.[a-z0-9]+$/i.test(u.pathname) ? "index.html" : u.pathname.slice(1));
    const filePath = path.join(projectRoot, "dist", rel);
    const altPath = path.join(projectRoot, rel);
    const target = fs.existsSync(filePath) && !fs.statSync(filePath).isDirectory() ? filePath : altPath;
    if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) { res.writeHead(404); res.end("Not found"); return; }
    let content = fs.readFileSync(target);
    if (target.endsWith("index.html")) {
      content = content.toString("utf8").replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2(?:\.\d+\.\d+)?\/dist\/umd\/supabase\.js"(?:\s+integrity="[^"]*")?/, '/mock-supabase.js"');
    }
    res.writeHead(200, { "Content-Type": mimeTypes[path.extname(target).toLowerCase()] || "application/octet-stream" });
    res.end(content);
  });

  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const proc = spawn(browserBin, ["--headless=new", "--disable-gpu", "--no-sandbox", `--user-data-dir=${userDataDir}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });

  // If the browser fails to launch, fail fast instead of leaving the
  // fixture server listening and hanging the whole test process.
  t.after(() => { try { proc.kill(); } catch {} server.close(() => {}); });
  let wsEndpoint = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out launching browser")), 15000);
    proc.stderr.on("data", chunk => {
      const m = chunk.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { wsEndpoint = m[1]; clearTimeout(timer); resolve(); }
    });
    proc.once("exit", code => { clearTimeout(timer); reject(new Error(`Browser exited (${code}) before DevTools was ready`)); });
  });

  const cdp = new CdpClient(wsEndpoint);
  await cdp.connect();
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const pageCdp = {
    ws: cdp.ws,
    async send(method, params = {}) {
      const id = cdp.id++;
      cdp.ws.send(JSON.stringify({ id, sessionId, method, params }));
      return new Promise((res, rej) => cdp.pending.set(id, { res, rej }));
    },
    async eval(expression) {
      const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result?.value;
    },
    async shot(name) {
      const r = await this.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(screenshotDir, name), Buffer.from(r.data, "base64"));
    }
  };
  await pageCdp.send("Page.enable");
  await pageCdp.send("Runtime.enable");
  const errors = [];
  const consoleErrors = [];
  cdp.ws.addEventListener("message", evt => {
    const m = JSON.parse(evt.data);
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params?.exceptionDetails?.text || "exception");
    if (m.method === "Runtime.consoleAPICalled" && m.params?.type === "error") {
      const txt = (m.params.args || []).map(a => a.value || a.description || "").join(" ");
      if (!txt.includes("Temporary upstream failure") && !txt.includes("502")) {
        consoleErrors.push(txt);
      }
    }
  });

  try {
    await prepareLocalBrowser(pageCdp, `${baseUrl}/tools/ai-chatbot`);
    await pageCdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await navigateLocal(pageCdp, `${baseUrl}/tools/ai-chatbot`, "Boolean(document.getElementById('chatbotWindow'))");
    await pageCdp.eval(`
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } });
      window.__spoken = [];
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: {
          speaking: false,
          getVoices() { return [{ name: 'Mock Voice', voiceURI: 'mock-1', lang: 'en-US' }]; },
          speak(u) { window.__spoken.push(u.text); this.speaking = true; u.onstart?.(); },
          cancel() { this.speaking = false; },
          addEventListener() {}
        }
      });
      window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
      delete window.SpeechRecognition;
      delete window.webkitSpeechRecognition;
      localStorage.setItem('jevexa_persisted_session', JSON.stringify({ user: { id: '${USER_ID}', email: 'qa@jevexaai.com', user_metadata: { full_name: 'QA Tester' } } }));
      localStorage.setItem('jevexa_persisted_credits', '3000');
      window.JEVEXA_SYNC_CHAT_AUTH?.({ id: '${USER_ID}', email: 'qa@jevexaai.com', user_metadata: { full_name: 'QA Tester' } });
      new Promise(r => setTimeout(r, 700));
    `);

    // --- PART A: Send message, test copy/code/TTS/feedback/citations/math ---
    // Composer truth (r132): Send stays disabled for an empty composer and
    // only re-enables on the 'input' event, so a programmatic .value fill
    // must dispatch 'input' exactly like real typing or the click is a no-op.
    await pageCdp.eval(`
      const chatInpA = document.getElementById('chatInput');
      chatInpA.value = 'TRIGGER_TRUNC Explain Pythagoras';
      chatInpA.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      new Promise(r => setTimeout(r, 450));
    `);
    const partA = await pageCdp.eval(`({
      sources: document.querySelectorAll('.chat-source-pill').length,
      hasContinue: Boolean(document.querySelector('[data-chat-action="continue"]')),
      hasMath: Boolean(document.querySelector('.chat-math-display'))
    })`);
    assert.equal(partA.sources, 1);
    assert.equal(partA.hasContinue, true);
    assert.equal(partA.hasMath, true);

    await pageCdp.eval(`document.querySelector('[data-chat-action="copy"]').click()`);
    await pageCdp.eval(`new Promise(r => setTimeout(r, 380))`);
    await pageCdp.eval(`document.querySelector('.chat-code-copy').click()`);
    await pageCdp.eval(`new Promise(r => setTimeout(r, 380))`);
    await pageCdp.eval(`document.querySelector('[data-chat-action="copy-user"]').click()`);
    await pageCdp.eval(`new Promise(r => setTimeout(r, 380))`);
    assert.ok(await pageCdp.eval(`window.__copied.length >= 3`), "copy response, code, and prompt must copy");

    // TTS speak + stop toggle
    await pageCdp.eval(`document.querySelector('[data-chat-action="speak"]').click()`);
    assert.ok(await pageCdp.eval(`window.__spoken.length === 1`));
    await pageCdp.eval(`new Promise(r => setTimeout(r, 420))`);
    await pageCdp.eval(`document.querySelector('[data-chat-action="speak"]').click()`);
    assert.equal(await pageCdp.eval(`document.querySelector('[data-chat-action="speak"]').classList.contains('is-speaking')`), false);

    // Feedback POST
    await pageCdp.eval(`document.querySelector('[data-chat-action="feedback-up"]').click(); new Promise(r => setTimeout(r, 150))`);
    assert.equal(feedbackPosts.length, 1);
    assert.equal(feedbackPosts[0].rating, "up");

    // Voice unsupported graceful fallback
    await pageCdp.eval(`document.getElementById('chatVoiceBtn').click(); new Promise(r => setTimeout(r, 150))`);
    const voiceState = await pageCdp.eval(`document.getElementById('chatVoiceBtn').classList.contains('is-listening')`);
    assert.equal(voiceState, false);

    // Continue button
    const beforeContinue = chatCallCount;
    await pageCdp.eval(`document.querySelector('[data-chat-action="continue"]').click(); new Promise(r => setTimeout(r, 400))`);
    assert.ok(chatCallCount > beforeContinue, "Continue must send follow-up request");

    // --- PART B: 11-viewport x Dark & Light responsive matrix ---
    const report = [];
    for (const theme of ["dark", "light"]) {
      await pageCdp.eval(`
        document.getElementById('chatbotWindow').setAttribute('data-chat-theme', '${theme}');
        new Promise(r => setTimeout(r, 120));
      `);
      for (const [w, h, mobile] of VIEWPORTS) {
        await pageCdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
        await pageCdp.eval(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ${w >= 1920 ? 380 : 180}))))`);
        const probe = await pageCdp.eval(`(() => {
          const win = document.getElementById('chatbotWindow');
          const dock = win.querySelector('.chat-composer-dock');
          const dockRect = dock?.getBoundingClientRect();
          const dockStyle = dock ? getComputedStyle(dock) : null;
          // Current composer design: attach/web/tools live in the + menu and
          // the engine picker sits up top on small screens, so those controls
          // are intentionally hidden in the dock there. Only visible dock
          // controls are layout-checked; hidden ones must exist in + menu/top.
          const allControls = ['#chatPlusButton', '#chatAttachButton', '#chatVoiceBtn', '#chatTierTrigger', '#chatThinkingTrigger', '#chatWebSearchBtn', '#chatSend']
            .map(sel => {
              const el = document.querySelector(sel);
              if (!el) return null;
              const r = el.getBoundingClientRect();
              const txt = el.querySelector('.chat-select-value')?.textContent?.trim() || '';
              return { sel, x: Math.round(r.left), y: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height), txt, clipped: r.width > 0 && el.scrollWidth > el.clientWidth + 4 };
            })
            .filter(Boolean);
          const controls = allControls.filter(c => c.w > 0 && c.h > 0);
          const hiddenInMenu = ['#chatAttachButton', '#chatWebSearchBtn']
            .every(sel => document.querySelector('#chatPlusMenu ' + sel) || controls.some(c => c.sel === sel));
          const tierReachable = controls.some(c => c.sel === '#chatTierTrigger')
            || Boolean(document.querySelector('.chat-model-top-btn')?.getBoundingClientRect().width)
            || Boolean(document.querySelector('[data-selector="tier"]')?.getBoundingClientRect().width);
          const overlaps = [];
          for (let i = 0; i < controls.length; i++) {
            for (let j = i + 1; j < controls.length; j++) {
              const a = controls[i], b = controls[j];
              const ox = Math.min(a.right, b.right) - Math.max(a.x, b.x);
              const oy = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
              if (ox > 1 && oy > 1) overlaps.push(a.sel + '<->' + b.sel);
            }
          }
          const outOfDock = dockRect ? controls.filter(c => c.right > dockRect.right + 2 || c.x < dockRect.left - 2).map(c => c.sel) : [];
          const outOfViewport = controls.filter(c => c.right > ${w} + 2 || c.x < -2).map(c => c.sel);
          const shortMobile = ${mobile} ? controls.filter(c => c.h < 44).map(c => c.sel + ':' + c.h) : [];
          const botMsg = Array.from(document.querySelectorAll('.message .msg-content')).pop();
          const botWidth = botMsg ? Math.round(botMsg.getBoundingClientRect().width) : 0;
          const sendBtn = controls.find(c => c.sel === '#chatSend');
          const plusBtn = controls.find(c => c.sel === '#chatPlusButton');
          const composerSingleRow = Boolean(sendBtn && plusBtn && Math.abs(sendBtn.y - plusBtn.y) <= 8);
          return {
            docOverflow: document.documentElement.scrollWidth > ${w} + 1,
            winOverflow: win.scrollWidth > ${w} + 2,
            docScrollW: document.documentElement.scrollWidth,
            overlaps,
            outOfDock,
            outOfViewport,
            shortMobile,
            composerSingleRow,
            dockOpacity: dockStyle?.opacity || '',
            dockBg: dockStyle?.backgroundColor || '',
            botWidth,
            tierW: controls.find(c => c.sel === '#chatTierTrigger')?.w || 0,
            thinkW: controls.find(c => c.sel === '#chatThinkingTrigger')?.w || 0,
            clippedControls: controls.filter(c => c.clipped).map(c => c.sel + ':' + c.w),
            hiddenInMenu,
            tierReachable
          };
        })()`);
        report.push({ theme, w, h, ...probe });
        assert.equal(probe.docOverflow, false, `${theme} ${w}x${h} doc overflow (${probe.docScrollW})`);
        assert.equal(probe.winOverflow, false, `${theme} ${w}x${h} window overflow`);
        assert.deepEqual(probe.overlaps, [], `${theme} ${w}x${h} overlapping controls: ${probe.overlaps.join(',')}`);
        assert.deepEqual(probe.outOfDock, [], `${theme} ${w}x${h} controls outside dock: ${probe.outOfDock.join(',')}`);
        assert.deepEqual(probe.outOfViewport, [], `${theme} ${w}x${h} controls outside viewport`);
        assert.deepEqual(probe.shortMobile, [], `${theme} ${w}x${h} mobile controls < 44px: ${probe.shortMobile.join(',')}`);
        assert.equal(probe.composerSingleRow, true, `${theme} ${w}x${h} composer controls wrapped onto multiple rows`);
        assert.equal(probe.hiddenInMenu, true, `${theme} ${w}x${h} attach/web must be in dock or + menu`);
        assert.equal(probe.tierReachable, true, `${theme} ${w}x${h} engine picker must be reachable (dock or top)`);
        if (w >= 2560) assert.ok(probe.botWidth <= 1050, `ultrawide reading width too wide: ${probe.botWidth}`);

        if (w === 320 && theme === "dark") await pageCdp.shot("matrix-320-dark.png");
        if (w === 320 && theme === "light") await pageCdp.shot("matrix-320-light.png");
        if (w === 1024 && theme === "light") await pageCdp.shot("matrix-1024-light.png");
        if (w === 2560 && theme === "dark") await pageCdp.shot("matrix-2560-dark.png");
      }
    }
    console.log("VIEWPORT_MATRIX_SUMMARY:", JSON.stringify(report.filter(r => r.w <= 430 || r.w === 768 || r.w === 1024 || r.w === 2560)));

    // --- PART C: Sidebar actions (Pin, Rename, Archive/Unarchive, Search, Delete Cancel/Confirm, Drawer) ---
    await pageCdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await pageCdp.eval(`document.getElementById('chatbotWindow').setAttribute('data-chat-theme', 'dark'); new Promise(r => setTimeout(r, 150))`);

    // Open menu -> Pin (poll: history row renders async after viewport loop)
    await pageCdp.eval(`new Promise((r, rej) => { const dl = Date.now() + 10000; const tick = () => { if (document.querySelector('.chat-history-menu-btn')) r(); else if (Date.now() > dl) rej(new Error('history menu button timeout')); else setTimeout(tick, 40); }; tick(); })`);
    await pageCdp.eval(`document.querySelector('.chat-history-menu-btn').click()`);
    await pageCdp.eval(`document.querySelector('.chat-menu-pin').click(); new Promise(r => setTimeout(r, 120))`);
    assert.ok(await pageCdp.eval(`Array.from(document.querySelectorAll('.chat-history-group-label')).some(el => el.textContent === 'Pinned')`), "Pinned group must appear");

    // Rename
    await pageCdp.eval(`document.querySelector('.chat-history-menu-btn').click()`);
    await pageCdp.eval(`document.querySelector('.chat-menu-rename').click(); new Promise(r => setTimeout(r, 80))`);
    await pageCdp.eval(`
      const inp = document.querySelector('.chat-history-rename-input');
      inp.value = 'Renamed Flagship Chat';
      document.querySelector('.chat-history-rename-save').click();
      new Promise(r => setTimeout(r, 120));
    `);
    assert.ok(await pageCdp.eval(`document.querySelector('.chat-history-select')?.textContent.includes('Renamed Flagship Chat')`));

    // Search filter & clear
    await pageCdp.eval(`
      const s = document.getElementById('chatHistorySearch');
      s.value = 'NoMatchXYZ';
      s.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    assert.equal(await pageCdp.eval(`document.querySelectorAll('.chat-history-row').length`), 0);
    await pageCdp.eval(`document.getElementById('chatHistorySearchClear').click()`);
    assert.ok(await pageCdp.eval(`document.querySelectorAll('.chat-history-row').length >= 1`));

    // Archive -> appears in Archived tab -> Unarchive
    await pageCdp.eval(`document.querySelector('.chat-history-menu-btn').click()`);
    await pageCdp.eval(`document.querySelector('.chat-menu-archive').click(); new Promise(r => setTimeout(r, 120))`);
    assert.equal(await pageCdp.eval(`document.getElementById('chatArchivedCount').textContent`), "1");
    await pageCdp.eval(`document.querySelector('[data-chat-view="archived"]').click()`);
    assert.equal(await pageCdp.eval(`document.querySelectorAll('.chat-history-row').length`), 1);
    await pageCdp.eval(`document.querySelector('.chat-history-menu-btn').click()`);
    await pageCdp.eval(`document.querySelector('.chat-menu-archive').click(); new Promise(r => setTimeout(r, 120))`);
    await pageCdp.eval(`document.querySelector('[data-chat-view="active"]').click()`);
    assert.equal(await pageCdp.eval(`document.getElementById('chatArchivedCount').textContent`), "0");

    // Delete modal cancel leaves row, confirm deletes row
    await pageCdp.eval(`document.querySelector('.chat-history-menu-btn').click()`);
    await pageCdp.eval(`document.querySelector('.chat-menu-delete').click(); new Promise(r => setTimeout(r, 100))`);
    await pageCdp.eval(`document.getElementById('chatConfirmCancelBtn').click(); new Promise(r => setTimeout(r, 80))`);
    assert.ok(await pageCdp.eval(`document.querySelectorAll('.chat-history-row').length >= 1`));
    await pageCdp.eval(`document.querySelector('.chat-history-menu-btn').click()`);
    await pageCdp.eval(`document.querySelector('.chat-menu-delete').click(); new Promise(r => setTimeout(r, 100))`);
    await pageCdp.eval(`document.getElementById('chatConfirmOkBtn').click(); new Promise(r => setTimeout(r, 100))`);
    assert.equal(await pageCdp.eval(`document.querySelectorAll('.chat-history-row').length`), 0);

    // Keyboard shortcut Ctrl+Shift+S collapses & expands sidebar + Ctrl+K focuses search
    await pageCdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'S', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
    assert.equal(await pageCdp.eval(`document.getElementById('chatbotWindow').getAttribute('data-sidebar-minimized')`), "true");
    await pageCdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    assert.equal(await pageCdp.eval(`document.getElementById('chatbotWindow').getAttribute('data-sidebar-minimized')`), "false");
    assert.equal(await pageCdp.eval(`document.activeElement?.id`), "chatHistorySearch");

    // Mobile drawer open/close at 390x844
    await pageCdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await pageCdp.eval(`document.getElementById('chatSidebarDrawerBtn').click(); new Promise(r => setTimeout(r, 150))`);
    assert.ok(await pageCdp.eval(`document.getElementById('chatSidebar').classList.contains('open') || document.getElementById('chatbotWindow').classList.contains('sidebar-open') || document.getElementById('chatSidebar').getBoundingClientRect().width > 100`));
    await pageCdp.eval(`document.getElementById('chatSidebarClose').click(); new Promise(r => setTimeout(r, 150))`);
    await pageCdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    // --- PART D: Streaming Stop, Retry Error, Regenerate, Inline Edit ---
    await pageCdp.eval(`
      const chatInpSlow = document.getElementById('chatInput');
      chatInpSlow.value = 'TRIGGER_SLOW_STREAM test';
      chatInpSlow.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      new Promise(r => setTimeout(r, 280));
    `);
    const midStreamStopBtn = await pageCdp.eval(`document.getElementById('chatSend').classList.contains('chat-stop-btn')`);
    assert.equal(midStreamStopBtn, true, "Send button must become Stop button during active stream");
    await pageCdp.eval(`document.getElementById('chatSend').click(); new Promise(r => setTimeout(r, 250))`);
    const afterStop = await pageCdp.eval(`({
      hasPartial: document.body.textContent.includes('Partial streamed text'),
      hasContinue: Boolean(document.querySelector('[data-chat-action="continue"]')),
      stopRemoved: !document.getElementById('chatSend').classList.contains('chat-stop-btn')
    })`);
    assert.equal(afterStop.hasPartial, true, "Partial text must stay after Stop");
    assert.equal(afterStop.hasContinue, true, "Continue button must appear after Stop");
    assert.equal(afterStop.stopRemoved, true);

    // Retry on error bubble with 8,500-char prompt (> 6,000, <= 12,000) preserves full length
    await pageCdp.eval(`
      const longPrompt = 'TRIGGER_LONG_RETRY_ONCE ' + 'x'.repeat(8500 - 'TRIGGER_LONG_RETRY_ONCE '.length);
      const chatInpLong = document.getElementById('chatInput');
      chatInpLong.value = longPrompt;
      chatInpLong.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      new Promise(r => setTimeout(r, 380));
    `);
    const retryLen = await pageCdp.eval(`document.querySelector('[data-chat-action="retry"]')?.dataset.retryPrompt?.length || 0`);
    assert.equal(retryLen, 8500, "Retry must preserve full 8,500-char prompt without truncating at 6,000");
    await pageCdp.eval(`document.querySelector('[data-chat-action="retry"]').click(); new Promise(r => setTimeout(r, 380))`);
    assert.equal(lastChatMessageLen, 8500, "Retried /api/chat payload must contain all 8,500 chars");

    // Regenerate the LATEST reply. Every bot message now carries its own
    // Regenerate button and regenerating an older one truncates the
    // conversation back to that prompt (the first button here is the
    // stopped slow-stream partial, whose resend replays the slow mock
    // stream and holds the sending lock). The intent is the latest reply.
    const regenBefore = chatCallCount;
    await pageCdp.eval(`Array.from(document.querySelectorAll('[data-chat-action="regenerate"]')).pop().click(); new Promise(r => setTimeout(r, 350))`);
    assert.ok(chatCallCount > regenBefore, "Regenerate must re-invoke /api/chat");
    // Wait for the regenerated reply to finish (sending lock released)
    // before editing: Save & Submit during an in-flight reply is a
    // deliberate no-op in handleSend, so editing mid-stream would test
    // the lock, not the edit flow.
    await pageCdp.eval(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 15000;
      const check = () => {
        if (!document.getElementById('chatSend').classList.contains('chat-stop-btn')) resolve();
        else if (Date.now() > deadline) reject(new Error('Regenerate never released the sending lock: ' + (document.getElementById('chatMessages')?.innerText || '').slice(-300)));
        else setTimeout(check, 50);
      };
      check();
    })`);

    // Inline Edit the latest user prompt (edit text inside
    // .chat-user-edit-textarea & click Save & Submit)
    await pageCdp.eval(`Array.from(document.querySelectorAll('[data-chat-action="edit-user"]')).pop().click(); new Promise(r => setTimeout(r, 120))`);
    const editTextareaPresent = await pageCdp.eval(`Boolean(document.querySelector('.chat-user-edit-textarea')?.value.length > 0)`);
    assert.equal(editTextareaPresent, true, "Edit must open inline .chat-user-edit-textarea with prompt");
    const editBefore = chatCallCount;
    await pageCdp.eval(`
      const eta = document.querySelector('.chat-user-edit-textarea');
      eta.value = 'Edited prompt test';
      document.querySelector('.chat-user-edit-save').click();
      new Promise(r => setTimeout(r, 380));
    `);
    assert.ok(chatCallCount > editBefore, "Save & Submit on inline edit must resubmit");

    // --- PART E: All 12 Settings Tabs, live toggles, JSON import safety, persistence across reload ---
    await pageCdp.eval(`document.getElementById('chatOpenCustomizationBtn').click(); new Promise(r => setTimeout(r, 180))`);
    const tabs = await pageCdp.eval(`Array.from(document.querySelectorAll('#chatCustomizationModal .chat-custom-tab')).map(b => b.getAttribute('data-tab'))`);
    assert.equal(tabs.length, 12);
    for (const tab of tabs) {
      await pageCdp.eval(`document.querySelector('#chatCustomizationModal [data-tab="${tab}"]').click()`);
      const visiblePaneId = await pageCdp.eval(`Array.from(document.querySelectorAll('#chatCustomizationModal .chat-custom-pane')).find(p => !p.hidden)?.id`);
      assert.equal(visiblePaneId, `pane-${tab}`, `tab ${tab} must activate #pane-${tab}`);
    }

    // Memory add
    await pageCdp.eval(`
      document.querySelector('[data-tab="memory"]').click();
      document.getElementById('chatNewMemoryInput').value = 'Prefer concise TypeScript answers';
      document.getElementById('chatAddMemoryBtn').click();
      new Promise(r => setTimeout(r, 250));
    `);
    assert.ok(serverMemories.some(m => m.content.includes("TypeScript")));

    // Accessibility + Chat + General toggles saved & persisted across reload
    await pageCdp.eval(`
      document.getElementById('chatModalThemeSelect').value = 'light';
      document.getElementById('chatEnterToSendToggle').checked = false;
      document.getElementById('chatMarkdownEnabledToggle').checked = false;
      document.getElementById('chatMathEnabledToggle').checked = false;
      document.getElementById('chatFontSizeSelect').value = 'lg';
      document.getElementById('chatHighContrastToggle').checked = true;
      document.getElementById('chatModalReducedMotion').checked = true;
      document.getElementById('chatShowWelcomePromptsToggle').checked = false;
      document.getElementById('chatCustomSaveBtn').click();
      new Promise(r => setTimeout(r, 650));
    `);

    // Verify enterToSend=false blocks bare Enter send
    const preEnterCount = chatCallCount;
    await pageCdp.eval(`(() => {
      const chatInp = document.getElementById('chatInput');
      chatInp.value = 'Should not send on bare Enter';
      chatInp.dispatchEvent(new Event('input', { bubbles: true }));
      chatInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      return new Promise(r => setTimeout(r, 200));
    })()`);
    assert.equal(chatCallCount, preEnterCount, "bare Enter must not send when enterToSend=false");

    // Verify JSON Import rejects prototype pollution / malformed files safely
    await pageCdp.eval(`document.getElementById('chatOpenCustomizationBtn').click(); new Promise(r => setTimeout(r, 150))`);
    const badImportRes = await pageCdp.eval(`(async () => {
      const inp = document.getElementById('chatImportJsonInput');
      const dt = new DataTransfer();
      dt.items.add(new File(['{"__proto__":{"polluted":true},"sessions":"not-array"}'], 'evil.json', { type: 'application/json' }));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 150));
      return { polluted: ({}).polluted === true };
    })()`);
    assert.equal(badImportRes.polluted, false, "Import must never pollute Object.prototype");

    // Verify reload persists settings
    await navigateLocal(pageCdp, `${baseUrl}/tools/ai-chatbot`, "Boolean(document.getElementById('chatbotWindow'))");
    await pageCdp.eval(`new Promise(r => setTimeout(r, 700))`);
    const persisted = await pageCdp.eval(`({
      theme: document.getElementById('chatbotWindow').getAttribute('data-chat-theme'),
      fontSize: document.getElementById('chatbotWindow').getAttribute('data-chat-font-size'),
      contrast: document.getElementById('chatbotWindow').getAttribute('data-chat-contrast'),
      reduceMotion: document.documentElement.classList.contains('jevexa-reduce-motion'),
      enterToSend: document.getElementById('chatEnterToSendToggle')?.checked
    })`);
    assert.equal(persisted.theme, "light", "light theme must persist across reload");
    assert.equal(persisted.fontSize, "lg", "lg fontSize must persist across reload");
    assert.equal(persisted.contrast, "high", "highContrast must persist across reload");
    assert.equal(persisted.reduceMotion, true, "reducedMotion must persist across reload");
    assert.equal(persisted.enterToSend, false, "enterToSend=false must persist across reload");

    assert.equal(errors.length, 0, `Runtime exceptions: ${errors.join("; ")}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
  } finally {
    cdp.close();
    proc.kill();
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
