import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { deflateRawSync } from "node:zlib";
import worker from "../worker.js";
import { settledUsage } from "./credit-fixtures.mjs";
import { resetD1ArchiveStateForTests } from "../d1-archive.mjs";
import { navigateLocal, prepareLocalBrowser, screenshotDirectory, findBrowserExecutable} from "./local-browser.mjs";

const USER_ID = "33333333-3333-4333-8333-333333333333";
const projectRoot = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
// Assigned per-test by screenshotDirectory(t, suite): disposable tmp dir
// by default, JEVEXA_TEST_ARTIFACTS/<suite> when retention is requested.
let screenshotDir;

function buildStoredZipBytes(entries, compress = false) {
  const encoder = new TextEncoder();
  const parts = [];
  const cds = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rawBytes = encoder.encode(entry.data);
    const dataBytes = compress ? new Uint8Array(deflateRawSync(rawBytes)) : rawBytes;
    const method = compress ? 8 : 0;
    const lfh = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(lfh.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(8, method, true);
    dv.setUint32(18, dataBytes.length, true);
    dv.setUint32(22, rawBytes.length, true);
    dv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    parts.push(lfh, dataBytes);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, method, true);
    cdv.setUint32(20, dataBytes.length, true);
    cdv.setUint32(24, rawBytes.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cds.push(cd);
    offset += lfh.length + dataBytes.length;
  }
  const cdStart = offset;
  const cdSize = cds.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  const total = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of [...parts, ...cds, eocd]) { total.set(p, pos); pos += p.length; }
  let bin = "";
  for (let i = 0; i < total.length; i++) bin += String.fromCharCode(total[i]);
  return btoa(bin);
}

function makeD1Mock() {
  const activityRows = [];
  return {
    activityRows,
    prepare(sql) {
      return {
        bind(...args) { return { sql, args }; },
        all: async () => ({ results: [] })
      };
    },
    async batch(stmts) {
      for (const s of stmts) {
        if (s.sql.includes("INSERT OR IGNORE INTO activity_logs")) {
          const [id, user_id, event_type, source, pathStr, status, metadata_json, day_utc, created_at] = s.args;
          activityRows.push({ id, user_id, event_type, source, path: pathStr, status, metadata_json, day_utc, created_at });
        }
      }
      return stmts.map(() => ({ success: true }));
    }
  };
}

test("Flagship mission: Guest Settings survive signed-out reset without leaking personal instructions", async () => {
  const creditsSrc = await readFile(new URL("../credits.js", import.meta.url), "utf8");
  const scriptSrc = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const navAuthSrc = await readFile(new URL("../nav-auth.js", import.meta.url), "utf8");
  assert.match(creditsSrc, /function stripPersonalSettings\(settings\)/);
  // S14/r132: allowlist strip — guest DEVICE prefs survive (appearance,
  // chat behaviour, voice, notifications, defaults, tone enums); personal
  // content (aboutUser/responseStyle/language/memory) can never reach
  // the mirror. Exact set pinned, not a substring.
  const guestFields = creditsSrc.slice(creditsSrc.indexOf("GUEST_DEVICE_SETTINGS_FIELDS = ["));
  const guestList = guestFields.slice(0, guestFields.indexOf("];"));
  assert.deepEqual([...guestList.matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]), ['theme','density','fontSize','highContrast','reducedMotion','showWelcomePrompts','enterToSend','saveHistory','streamReplies','autoScroll','showTimestamps','markdownEnabled','mathEnabled','codeWrap','voiceURI','voiceRate','voiceAutoPlay','notifyToasts','notifySound','notifyErrors','defaultTier','defaultThinking','tone','behavior','codeDepth']);
  assert.doesNotMatch(guestList, /aboutUser|responseStyle|language|memory/);
  assert.match(creditsSrc, /GUEST_DEVICE_SETTINGS_FIELDS\s*\.forEach\(field => \{ if \(src\[field\] !== undefined\) clean\[field\] = src\[field\]; \}\)/);
  assert.match(creditsSrc, /if \(userId\) localStorage\.setItem\(customSettingsKey\(null\), JSON\.stringify\(stripPersonalSettings\(trimmed\)\)\);/);
  assert.doesNotMatch(creditsSrc, /memoryDraft\.value = '';\s*chatCustomSettings = \{ \.\.\.DEFAULT_CHAT_SETTINGS \};/);
  assert.match(creditsSrc, /memoryDraft\.value = '';\s*loadCustomSettings\(null\);/);
  assert.doesNotMatch(scriptSrc, /removeItem\('jevexa_chat_settings_global'\)/);
  assert.doesNotMatch(navAuthSrc, /removeItem\('jevexa_chat_settings_global'\)/);
});

test("Flagship mission: Retry prompt cap matches Worker 12,000-character limit", async () => {
  const creditsSrc = await readFile(new URL("../credits.js", import.meta.url), "utf8");
  const workerSrc = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(workerSrc, /if\s*\(inputMessage\.length\s*>\s*12000\)/);
  assert.match(creditsSrc, /retry\.dataset\.retryPrompt\s*=\s*String\(meta\.failedPrompt\)\.slice\(0,\s*12000\);/);
  assert.doesNotMatch(creditsSrc, /retry\.dataset\.retryPrompt\s*=\s*String\(meta\.failedPrompt\)\.slice\(0,\s*6000\);/);
});

test("Flagship mission: Permissions-Policy allows same-origin microphone for Speech-to-Text", async () => {
  const headersFile = await readFile(new URL("../_headers", import.meta.url), "utf8");
  const workerSrc = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(headersFile, /Permissions-Policy:\s*camera=\(\),\s*microphone=\(self\),\s*geolocation=\(\)/);
  assert.match(workerSrc, /"Permissions-Policy",\s*"camera=\(\), microphone=\(self\), geolocation=\(\)"/);
});

test("Flagship mission: Web search citations, truncation flag, XLSX/CSV extraction, and feedback endpoint", async () => {
  resetD1ArchiveStateForTests();
  const db = makeD1Mock();
  const originalFetch = globalThis.fetch;
  let capturedGeminiBody = null;
  let mockPlan = "pro";
  let sessionSelectCalls = 0;
  let archivedColumnExists = false;

  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: USER_ID });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: mockPlan, balance: 1000 }]);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 999 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      return settledUsage(options, 1000);
    }
    if (url.pathname === "/rest/v1/chat_sessions" && (!options.method || options.method === "GET")) {
      sessionSelectCalls++;
      if (!archivedColumnExists && url.search.includes("archived")) {
        return Response.json({ message: "column chat_sessions.archived does not exist" }, { status: 400 });
      }
      return Response.json([{ id: "s1", user_id: USER_ID, title: "Saved", pinned: false, language_override: null, messages: [], updated_at: Date.now() }]);
    }
    if (url.pathname === "/rest/v1/chat_sessions" && options.method === "POST") {
      const payload = JSON.parse(options.body);
      if (!archivedColumnExists && Object.hasOwn(payload, "archived")) {
        return Response.json({ message: "Could not find the 'archived' column" }, { status: 400 });
      }
      return new Response(null, { status: 201 });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      capturedGeminiBody = JSON.parse(options.body);
      const gemPayload = {
        candidates: [{
          finishReason: "MAX_TOKENS",
          content: { parts: [{ text: "Verified answer with citations." }] },
          groundingMetadata: {
            webSearchQueries: ["jevexa test"],
            groundingChunks: [
              { web: { title: "Example Docs", uri: "https://example.com/docs" } },
              { web: { title: "Bad XSS", uri: "javascript:alert(1)" } },
              { web: { title: "Duplicate", uri: "https://example.com/docs" } }
            ]
          }
        }],
        usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 15, totalTokenCount: 40 }
      };
      if (url.pathname.includes("streamGenerateContent")) {
        return new Response(`data: ${JSON.stringify(gemPayload)}\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return Response.json(gemPayload);
    }
    return Response.json({ ok: true });
  };

  try {
    const env = {
      DB: db,
      SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
      SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
      SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
      JEVEXA_ENVIRONMENT: "production",
      GEMINI_API_KEY: "test-gem"
    };
    const pending = [];
    const ctx = { waitUntil: (p) => pending.push(p) };

    // 1. Streaming web search returns safe deduplicated citations + truncated flag
    const reqId = crypto.randomUUID();
    const res = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok", "Idempotency-Key": reqId, Accept: "text/event-stream" },
      body: JSON.stringify({ requestId: reqId, message: "Search latest info", tier: "pro", webSearch: true, stream: true })
    }), env, ctx);
    assert.equal(res.status, 200);
    const sseText = await res.text();
    const doneMatch = sseText.match(/event: done\ndata: ([^\n]+)/);
    assert.ok(doneMatch, "expected SSE done event");
    const donePayload = JSON.parse(doneMatch[1]);
    assert.equal(donePayload.truncated, true);
    assert.equal(donePayload.webSearch, true);
    assert.deepEqual(donePayload.sources, [{ title: "Example Docs", url: "https://example.com/docs" }]);

    // 2. Paid XLSX (DEFLATE-compressed like Excel/Sheets) & CSV attachments extract cleanly
    const xlsxB64 = buildStoredZipBytes([
      { name: "xl/workbook.xml", data: '<workbook><sheets><sheet name="Sales"/></sheets></workbook>' },
      { name: "xl/sharedStrings.xml", data: '<sst><si><t>Product</t></si><si><t>Revenue</t></si><si><t>Alpha Plan</t></si></sst>' },
      { name: "xl/worksheets/sheet1.xml", data: '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2" t="s"><v>2</v></c><c r="B2"><v>4200</v></c></row></sheetData></worksheet>' }
    ], true);
    const csvB64 = btoa("region,units\nLahore,18\nKarachi,24");
    const docReqId = crypto.randomUUID();
    const docRes = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok", "Idempotency-Key": docReqId },
      body: JSON.stringify({
        requestId: docReqId,
        message: "Analyze these files",
        tier: "pro",
        attachments: [
          { name: "sales.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${xlsxB64}` },
          { name: "regions.csv", type: "text/csv", data: `data:text/csv;base64,${csvB64}` }
        ]
      })
    }), env, ctx);
    assert.equal(docRes.status, 200);
    const allPartsText = JSON.stringify(capturedGeminiBody);
    assert.match(allPartsText, /Alpha Plan/);
    assert.match(allPartsText, /4200/);
    assert.match(allPartsText, /Lahore,18/);

    // 3. Free tier blocks XLSX/CSV with 403 paid_plan_required
    mockPlan = "free";
    const freeReqId = crypto.randomUUID();
    const freeRes = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok", "Idempotency-Key": freeReqId },
      body: JSON.stringify({
        requestId: freeReqId,
        message: "Read CSV",
        tier: "lite",
        attachments: [{ name: "regions.csv", type: "text/csv", data: `data:text/csv;base64,${csvB64}` }]
      })
    }), env, ctx);
    assert.equal(freeRes.status, 403);
    assert.equal((await freeRes.json()).code, "paid_plan_required");

    // 4. Invalid >12,000 char message rejected cleanly with 413; binary disguised .txt rejected with 400
    const longRes = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ requestId: crypto.randomUUID(), message: "a".repeat(12005), tier: "lite" })
    }), env, ctx);
    assert.equal(longRes.status, 413);

    mockPlan = "pro";
    const binRes = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        message: "Inspect",
        tier: "pro",
        attachments: [{ name: "evil.txt", type: "text/plain", data: `data:text/plain;base64,${btoa("ok\x00bin")}` }]
      })
    }), env, ctx);
    assert.equal(binRes.status, 400);

    // 5. Chat sessions gracefully handle missing archived column
    const gsRes = await worker.fetch(new Request("https://jevexaai.com/api/chat/sessions", {
      headers: { Authorization: "Bearer tok" }
    }), env, ctx);
    assert.equal(gsRes.status, 200);
    assert.equal(sessionSelectCalls, 2);
    const putRes = await worker.fetch(new Request("https://jevexaai.com/api/chat/sessions", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
      body: JSON.stringify({ session: { id: "s1", title: "Saved", archived: true, messages: [] } })
    }), env, ctx);
    assert.equal(putRes.status, 200);

    // 6. Feedback endpoint validates rating & logs privacy-safe event to D1
    const badFb = await worker.fetch(new Request("https://jevexaai.com/api/chat/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: "invalid" })
    }), env, ctx);
    assert.equal(badFb.status, 400);
    const goodFb = await worker.fetch(new Request("https://jevexaai.com/api/chat/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
      body: JSON.stringify({ rating: "up", tier: "pro", messageIndex: 1 })
    }), env, ctx);
    assert.equal(goodFb.status, 200);
    await Promise.all(pending);
    assert.ok(db.activityRows.some(r => r.event_type === "chat_feedback" && r.metadata_json.includes('"rating":"up"')));
  } finally {
    globalThis.fetch = originalFetch;
    resetD1ArchiveStateForTests();
  }
});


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
  async shot(fileName) {
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(screenshotDir, fileName), Buffer.from(r.data, "base64"));
  }
  close() { this.ws?.close(); }
}

test("Flagship mission E2E: full UI, date grouping, archive, 12-tab settings, math/XSS/citations, voice, multi-viewport & screenshots", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) { t.skip("No Chromium/Edge available"); return; }

  screenshotDir = await screenshotDirectory(t, "chat-flagship-mission");
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-flagship-e2e-"));
  const mimeTypes = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };

  const now = Date.now();
  const mockSupabase = `
    window.supabase = { createClient() {
      const user = { id: "${USER_ID}", email: "founder@jevexaai.com", user_metadata: { full_name: "Maaz Dev" } };
      const sess = { access_token: "e2e-tok", expires_at: Math.floor(Date.now()/1000)+3600, user };
      return {
        auth: {
          async getSession() { return { data: { session: sess }, error: null }; },
          async getUser() { return { data: { user }, error: null }; },
          onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }
        },
        from() {
          return {
            select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; }, in() { return this; },
            async maybeSingle() { return { data: { plan: "pro", balance: 2500 }, error: null }; }
          };
        }
      };
    } };
  `;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/config.js") { res.writeHead(200, { "Content-Type": "application/javascript" }); res.end('window.JEVEXA_SUPABASE_CONFIG = { url: "https://byopcuspgnhwsrmsxqvm.supabase.co", anonKey: "e2e-anon" };'); return; }
    if (u.pathname === "/mock-supabase.js") { res.writeHead(200, { "Content-Type": "application/javascript" }); res.end(mockSupabase); return; }
    if (u.pathname === "/api/health") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true}'); return; }
    if (u.pathname === "/api/guest/status") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"chat":{"triesUsed":0}}'); return; }
    if (u.pathname === "/api/chat/sessions") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true,"sessions":[]}'); return; }
    if (u.pathname === "/api/memories") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true,"memories":[]}'); return; }
    if (u.pathname === "/api/chat/feedback") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true}'); return; }
    if (u.pathname === "/api/chat") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const mdReply = [
        "### Flagship Quadratic & Security Summary",
        "",
        "Here is the quadratic formula:",
        "",
        "$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$",
        "",
        "Inline example: $E = mc^2$ and pricing stays safe at $15/mo.",
        "",
        "| Tier | Credits | Web Search |",
        "| :--- | :---: | ---: |",
        "| Lite | 1,000 | — |",
        "| Pro | 3,500 | 15/day |",
        "",
        "```javascript",
        "export const safe = (x) => x * 2;",
        "```",
        "",
        "<script>window.__xssFired = true;</script>"
      ].join("\n");
      res.write(`event: status\ndata: ${JSON.stringify({ phase: "thinking" })}\n\n`);
      res.write(`event: token\ndata: ${JSON.stringify({ text: mdReply })}\n\n`);
      res.write(`event: done\ndata: ${JSON.stringify({
        reply: mdReply,
        tier: "pro",
        modelName: "Jevexa Smart",
        // Mirror the real Worker settlement contract (buildCreditUsageFields):
        // charged_credits/creditsUsed + remainingCredits on every done event.
        charged_credits: 1.4,
        creditsUsed: 1.4,
        remainingCredits: 2498.6,
        webSearch: true,
        webSearchSurcharge: 2,
        truncated: true,
        sources: [{ title: "MDN Web Docs", url: "https://developer.mozilla.org" }, { title: "Bad", url: "javascript:alert(1)" }]
      })}\n\n`);
      res.end();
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
  cdp.ws.addEventListener("message", evt => {
    const m = JSON.parse(evt.data);
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params?.exceptionDetails?.text || "exception");
  });

  try {
    await prepareLocalBrowser(pageCdp, `${baseUrl}/tools/ai-chatbot`);
    await pageCdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await navigateLocal(pageCdp, `${baseUrl}/tools/ai-chatbot`, "Boolean(document.getElementById('chatbotWindow'))");
    await pageCdp.eval(`new Promise(r => setTimeout(r, 900))`);

    // Seed rich multi-day sessions + long 40-message conversation + archived thread
    const seededSessions = [
      { id: "pin-1", title: "Pinned Strategy Notes", updatedAt: now - 3 * 86400000, pinned: true, archived: false, messages: [{ role: "user", text: "Outline Q1 roadmap" }, { role: "assistant", text: "Here is Q1." }] },
      { id: "today-1", title: "API Architecture Review", updatedAt: now - 60000, pinned: false, archived: false, messages: Array.from({ length: 40 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", text: `Message ${i + 1}`, meta: { createdAt: now - (40 - i) * 30000 } })) },
      { id: "yest-1", title: "Marketing Copy Draft", updatedAt: now - 86400000, pinned: false, archived: false, messages: [{ role: "user", text: "Draft launch post" }, { role: "assistant", text: "Launch draft ready." }] },
      { id: "arch-1", title: "Archived Old Notes", updatedAt: now - 10 * 86400000, pinned: false, archived: true, messages: [{ role: "user", text: "Old topic" }, { role: "assistant", text: "Old answer" }] }
    ];
    await pageCdp.eval(`
      localStorage.setItem('jevexa_${USER_ID}_chat_sessions', ${JSON.stringify(JSON.stringify(seededSessions))});
      localStorage.setItem('jevexa_persisted_session', JSON.stringify({ user: { id: '${USER_ID}', email: 'founder@jevexaai.com', user_metadata: { full_name: 'Maaz Dev' } } }));
      localStorage.setItem('jevexa_persisted_credits', '2500');
      localStorage.removeItem('jevexa_${USER_ID}_active_chat_id');
      localStorage.setItem('jevexa_${USER_ID}_explicit_new_chat', 'true');
    `);
    await navigateLocal(pageCdp, `${baseUrl}/tools/ai-chatbot`, "Boolean(document.getElementById('chatbotWindow'))");
    await pageCdp.eval(`new Promise(r => setTimeout(r, 900))`);

    // 1. Capture spacious Welcome Screen (Desktop Dark)
    await pageCdp.eval(`window.JEVEXA_SYNC_CHAT_AUTH?.({ id: '${USER_ID}', email: 'founder@jevexaai.com', user_metadata: { full_name: 'Maaz Dev' } }); new Promise(r => setTimeout(r, 300))`);
    const groupLabels = await pageCdp.eval(`Array.from(document.querySelectorAll('.chat-history-group-label')).map(e => e.textContent)`);
    assert.deepEqual(groupLabels, ["Pinned", "Today", "Yesterday"]);
    assert.equal(await pageCdp.eval(`document.getElementById('chatArchivedCount')?.textContent`), "1");
    await pageCdp.shot("01-desktop-welcome-dark.png");

    // 2. Test Archive tab toggle
    await pageCdp.eval(`document.querySelector('[data-chat-view="archived"]').click()`);
    assert.equal(await pageCdp.eval(`document.querySelectorAll('.chat-history-row').length`), 1);
    await pageCdp.eval(`document.querySelector('[data-chat-view="active"]').click()`);

    // 3. Test sending real SSE mock message with Math, Table, Code, Citations, Truncated Continue, XSS defense
    // r132: Send stays disabled while the composer is empty and only an
    // 'input' event (real typing) re-enables it via updateSendButtonState.
    // Setting .value alone leaves the button disabled, so click() is a
    // no-op and no reply ever renders — dispatch input like a real user.
    const sendEnabled = await pageCdp.eval(`
      (() => {
        const chatInputEl = document.getElementById('chatInput');
        chatInputEl.value = 'Show me quadratic math, table, code, and sources';
        chatInputEl.dispatchEvent(new Event('input', { bubbles: true }));
        return !document.getElementById('chatSend').disabled;
      })()
    `);
    assert.equal(sendEnabled, true, "Send must enable once the composer has a draft");
    await pageCdp.eval(`
      document.getElementById('chatSend').click();
      new Promise(r => setTimeout(r, 600));
    `);
    const msgChecks = await pageCdp.eval(`({
      xss: Boolean(window.__xssFired),
      hasMathDisplay: Boolean(document.querySelector('.chat-math-display .chat-math-frac')),
      hasMathInline: Boolean(document.querySelector('.chat-math-inline')),
      hasTable: Boolean(document.querySelector('.chat-md-table')),
      hasCodeCopy: Boolean(document.querySelector('.chat-code-copy')),
      sourcesCount: document.querySelectorAll('.chat-source-pill').length,
      firstSourceHref: document.querySelector('.chat-source-pill')?.getAttribute('href'),
      hasContinue: Boolean(document.querySelector('[data-chat-action="continue"]')),
      hasSpeak: Boolean(document.querySelector('[data-chat-action="speak"]')),
      hasFeedback: document.querySelectorAll('.chat-feedback-btn').length,
      hasTimestamp: Boolean(document.querySelector('.chat-msg-timestamp')),
      // Settlement-only credits (r150 CB-M1): exact charge/remaining come
      // from the done-event settlement record, rendered under the reply.
      usedCredits: document.querySelector('.message.bot .msg-content[data-used-credits]')?.dataset.usedCredits || '',
      remainingCredits: document.querySelector('.message.bot .msg-content[data-used-credits]')?.dataset.remainingCredits || '',
      usedLabel: document.querySelector('.message.bot .chat-used-credits')?.textContent.trim() || '',
      // r98/r125: chatbot keeps exactly one stable .chat-disclaimer under
      // the composer; the shared .ai-disclaimer stays out of chat.
      disclaimerCount: document.querySelectorAll('#chatbotWindow .chat-disclaimer').length,
      disclaimerText: document.querySelector('#chatbotWindow .chat-disclaimer')?.textContent.trim() || '',
      sharedDisclaimerInChat: document.querySelectorAll('#chatbotWindow .ai-disclaimer').length,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    })`);
    assert.equal(msgChecks.xss, false, "XSS script must never execute");
    assert.equal(msgChecks.hasMathDisplay, true);
    assert.equal(msgChecks.hasMathInline, true);
    assert.equal(msgChecks.hasTable, true);
    assert.equal(msgChecks.hasCodeCopy, true);
    assert.equal(msgChecks.sourcesCount, 1, "unsafe javascript: source must be stripped");
    assert.match(msgChecks.firstSourceHref || "", /^https:\/\/developer\.mozilla\.org/);
    assert.equal(msgChecks.hasContinue, true);
    assert.equal(msgChecks.hasSpeak, true);
    assert.equal(msgChecks.hasFeedback, 2);
    assert.equal(msgChecks.hasTimestamp, true);
    assert.equal(msgChecks.usedCredits, "1.4", "settlement charged_credits must render exactly");
    assert.equal(msgChecks.remainingCredits, "2498.6", "settlement remainingCredits must render exactly");
    assert.equal(msgChecks.usedLabel, "1.4 credits used");
    assert.equal(msgChecks.disclaimerCount, 1, "exactly one .chat-disclaimer in the chatbot");
    assert.equal(msgChecks.disclaimerText, "JEVEXA can make mistakes. Check important information.");
    assert.equal(msgChecks.sharedDisclaimerInChat, 0, "shared .ai-disclaimer must stay out of the chatbot");
    assert.equal(msgChecks.overflow, false);
    await pageCdp.shot("02-desktop-conversation-dark.png");

    // 4. Test thumbs up feedback toggle & Settings 12-tab modal + Light Theme
    await pageCdp.eval(`document.querySelector('[data-chat-action="feedback-up"]').click()`);
    assert.equal(await pageCdp.eval(`document.querySelector('[data-chat-action="feedback-up"]').getAttribute('aria-pressed')`), "true");
    await pageCdp.eval(`document.getElementById('chatOpenCustomizationBtn').click(); new Promise(r => setTimeout(r, 250))`);
    // Current Settings truth: exactly these 12 sections, in this order,
    // each tab controlling its matching pane.
    assert.deepEqual(
      await pageCdp.eval(`Array.from(document.querySelectorAll('#chatCustomizationModal .chat-custom-tab')).map(el => el.dataset.tab)`),
      ["general", "memory", "instructions", "language", "personality", "chat", "voice", "notifications", "display", "privacy", "accessibility", "about"]
    );
    assert.deepEqual(
      await pageCdp.eval(`Array.from(document.querySelectorAll('#chatCustomizationModal .chat-custom-tab')).map(el => el.getAttribute('aria-controls'))`),
      ["pane-general", "pane-memory", "pane-instructions", "pane-language", "pane-personality", "pane-chat", "pane-voice", "pane-notifications", "pane-display", "pane-privacy", "pane-accessibility", "pane-about"]
    );
    await pageCdp.eval(`
      document.querySelector('[data-tab="voice"]').click();
      document.getElementById('chatModalThemeSelect').value = 'light';
      document.getElementById('chatModalThemeSelect').dispatchEvent(new Event('change', { bubbles: true }));
      new Promise(r => setTimeout(r, 150));
    `);
    await pageCdp.shot("03-desktop-settings-light.png");
    await pageCdp.eval(`document.getElementById('chatCustomSaveBtn').click(); new Promise(r => setTimeout(r, 650))`);
    assert.equal(await pageCdp.eval(`document.getElementById('chatbotWindow').getAttribute('data-chat-theme')`), "light");

    // 5. Desktop Light Mode conversation + Desktop sidebar minimize/expand
    await pageCdp.shot("04-desktop-conversation-light.png");
    await pageCdp.eval(`document.getElementById('chatSidebarCollapseBtn').click(); new Promise(r => setTimeout(r, 250))`);
    assert.equal(await pageCdp.eval(`document.getElementById('chatbotWindow').getAttribute('data-sidebar-minimized')`), "true");
    assert.equal(await pageCdp.eval(`document.getElementById('chatSidebarExpandBtn').hidden`), false);
    await pageCdp.eval(`document.getElementById('chatSidebarExpandBtn').click(); new Promise(r => setTimeout(r, 250))`);

    // 6. Test Load Earlier Messages on 40-message seeded session
    await pageCdp.eval(`
      Array.from(document.querySelectorAll('.chat-history-select')).find(b => b.textContent.includes('API Architecture Review'))?.click();
      new Promise(r => setTimeout(r, 200));
    `);
    assert.equal(await pageCdp.eval(`Boolean(document.getElementById('chatLoadEarlierBtn'))`), true);
    await pageCdp.eval(`document.getElementById('chatLoadEarlierBtn').click()`);
    assert.equal(await pageCdp.eval(`document.querySelectorAll('.message:not([data-chat-welcome])').length`), 40);

    // 7. Ultrawide (1920x1080), Tablet (768x1024), Mobile (390x844) overflow checks & Mobile screenshot
    await pageCdp.eval(`document.getElementById('chatModalThemeSelect').value = 'dark'; document.getElementById('chatModalThemeSelect').dispatchEvent(new Event('change', { bubbles: true }));`);
    for (const [w, h, mobile] of [[1920, 1080, false], [768, 1024, false], [390, 844, true]]) {
      await pageCdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
      await pageCdp.eval(`new Promise(r => setTimeout(r, 220))`);
      const hasOverflow = await pageCdp.eval(`document.getElementById('chatbotWindow').scrollWidth > ${w} + 2`);
      assert.equal(hasOverflow, false, `unexpected horizontal overflow at ${w}x${h}`);
      if (w === 390) await pageCdp.shot("05-mobile-conversation-dark.png");
    }

    assert.equal(errors.length, 0, `unexpected runtime errors: ${errors.join("; ")}`);
  } finally {
    cdp.close();
    proc.kill();
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
