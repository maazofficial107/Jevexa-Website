import { settledUsage } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(rootDir, rel), "utf8");

function findChromeBinary() {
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

function createAuthEnv({ aiFetch = null, creditReleaseTracker = null } = {}) {
  const userId = "22222222-2222-4222-8222-222222222222";
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const rawUrl = typeof input === "string" ? input : input.url;
    const url = new URL(rawUrl);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: userId, email: "auditor@jevexaai.com" });
    }
    if (url.pathname === "/rest/v1/user_credits" && (!init.method || init.method === "GET")) {
      return Response.json([{ credits_balance: 100, balance: 100, plan: "pro", is_admin: false }]);
    }
    if ((url.pathname === "/rest/v1/credit_transactions" || url.pathname === "/rest/v1/credit_reservations") && (!init.method || init.method === "GET")) {
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, status: "reserved", reserved_credits: 1000, balance: 98, account_tier: "pro" });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      creditReleaseTracker?.(JSON.parse(init.body || "{}"));
      return Response.json({ ok: true, released: true, balance: 100 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      return settledUsage(init, 100);
    }
    if (aiFetch) {
      const handled = await aiFetch(url, init);
      if (handled) return handled;
    }
    return Response.json({ error: { message: `Unhandled mock URL: ${rawUrl}` } }, { status: 500 });
  };
  return {
    env: {
      SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
      SUPABASE_ANON_KEY: "unit-anon",
      SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
      JEVEXA_ENVIRONMENT: "production",
      OPENROUTER_API_KEY: "unit-openrouter",
      GEMINI_API_KEY: "unit-gemini",
      GROQ_API_KEY: "unit-groq"
    },
    restore: () => { globalThis.fetch = origFetch; }
  };
}

test("#1 Social Media Assistant: strips prompt instructions, bans meta-hashtags, and releases credits cleanly on AI failure", async () => {
  const released = [];
  const { env, restore } = createAuthEnv({
    aiFetch: async (url) => {
      if (url.hostname === "generativelanguage.googleapis.com" || url.hostname === "api.groq.com" || url.hostname === "openrouter.ai") {
        return Response.json({ error: { message: "Upstream model timeout" } }, { status: 503 });
      }
      return null;
    },
    creditReleaseTracker: (body) => released.push(body)
  });

  try {
    // 1. Upstream failure when provider keys are configured -> HTTP 503 retryable + credit hold released (0 deducted)
    const failRes = await worker.fetch(new Request("https://jevexaai.com/api/social/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer unit-jwt",
        "Origin": "https://jevexaai.com"
      },
      body: JSON.stringify({
        requestId: "00000000-0000-4000-8000-000000000901",
        topic: "Write a post preserving exact price Rs 1,200 with zero exaggeration for artisanal espresso beans in Lahore.",
        platform: "instagram",
        tone: "professional",
        goal: "engagement"
      })
    }), env);
    assert.equal(failRes.status, 503);
    const failJson = await failRes.json();
    assert.equal(failJson.ok, false);
    assert.equal(failJson.retryable, true);
    assert.equal(failJson.creditsDeducted, 0);
    assert.equal(released.length, 1);
    assert.equal(released[0].p_request_id, "00000000-0000-4000-8000-000000000901");

    // 2. Instruction-heavy prompt sanitization (local deterministic path when no provider keys configured)
    const keylessEnv = { ...env, OPENROUTER_API_KEY: "", GEMINI_API_KEY: "", GROQ_API_KEY: "" };
    const cleanRes = await worker.fetch(new Request("https://jevexaai.com/api/social/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer unit-jwt",
        "Origin": "https://jevexaai.com"
      },
      body: JSON.stringify({
        requestId: "00000000-0000-4000-8000-000000000902",
        topic: "Write a post preserving exact price Rs 1,200 with zero exaggeration for artisanal espresso beans in Lahore.",
        platform: "instagram",
        tone: "professional",
        goal: "engagement"
      })
    }), keylessEnv);
    assert.equal(cleanRes.status, 200);
    const cleanJson = await cleanRes.json();
    assert.equal(cleanJson.ok, true);
    const hashtags = (cleanJson.data?.hashtags || []).map((t) => String(t).toLowerCase());
    assert.equal(hashtags.includes("#price"), false, "Must never generate #Price meta-hashtag");
    assert.equal(hashtags.includes("#preserve"), false, "Must never generate #Preserve meta-hashtag");
    assert.doesNotMatch(cleanJson.data.post_body || "", /\bWrite a post\b|\bpreserving exact price\b/i);
  } finally {
    restore();
  }

  // Client social.js must render honest retry UI without silent fallback template
  const socialJs = await read("social.js");
  assert.match(await read("social-copy.mjs"), /BANNED_META_HASHTAGS/);
  assert.match(await read("social-copy.mjs"), /function stripPromptInstructions/);
  assert.match(socialJs, /socialRetryAction/);
  assert.match(socialJs, /Retry Generation/);
});

test("#2 & #3 Data Management: rejects impossible calendar dates (31/02/2026) and preserves invalid phones (123) with clear flags", async () => {
  const { env, restore } = createAuthEnv();
  try {
    const csvText = [
      "Name,Phone,JoinDate,Amount",
      "Valid User,03001234567,29/02/2024,1500",
      "Impossible Feb,123,31/02/2026,-500",
      "NonLeap Feb,030012,29/02/2025,200",
      "Iso Bad,abc-bad,2026-02-31,400"
    ].join("\n");

    const res = await worker.fetch(new Request("https://jevexaai.com/api/data/clean", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer unit-jwt",
        "Origin": "https://jevexaai.com"
      },
      body: JSON.stringify({
        requestId: "00000000-0000-4000-8000-000000000903",
        csvText,
        operations: {
          cleanWhitespace: true,
          formatPhones: true,
          normalizeDates: true,
          flagAnomalies: true,
          removeDuplicates: true,
          phoneRegion: "pk",
          dateFormat: "eu"
        }
      })
    }), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.records.length, 4);

    // Valid leap date passes cleanly; PK phone formatted
    assert.equal(data.records[0].JoinDate, "29/02/2024");
    assert.equal(data.records[0].Phone, "+923001234567");

    // Impossible dates preserved & flagged; invalid phones ('123', '030012', 'abc-bad') preserved (never wiped!)
    assert.equal(data.records[1].Phone, "123");
    assert.equal(data.records[1].JoinDate, "31/02/2026");
    assert.equal(data.records[2].Phone, "030012");
    assert.equal(data.records[2].JoinDate, "29/02/2025");
    assert.equal(data.records[3].Phone, "abc-bad");
    assert.equal(data.records[3].JoinDate, "2026-02-31");

    const reasons = (data.anomalies || []).map((a) => `${a.column}:${a.value}:${a.reason}`).join("\n");
    assert.match(reasons, /JoinDate:31\/02\/2026:Impossible or invalid calendar date/i);
    assert.match(reasons, /JoinDate:29\/02\/2025:Impossible or invalid calendar date/i);
    assert.match(reasons, /JoinDate:2026-02-31:Impossible or invalid calendar date/i);
    assert.match(reasons, /Phone:123:Incomplete phone number/i);
    assert.match(reasons, /Phone:abc-bad:Invalid phone number/i);
  } finally {
    restore();
  }

  // Client data-mgmt.js parity check
  const dataMgmtJs = await read("data-mgmt.js");
  // r150 client wording: invalid calendar date under the chosen preset,
  // original preserved for review (never wiped).
  assert.match(dataMgmtJs, /Invalid calendar date/);
  assert.match(dataMgmtJs, /kept original for review/);
});

test("#5, #15, #16, #17, #18, #19: Content history, OCR banner/currency sync, Analytics AOV vs ARPU, Auth title & confirm password", async () => {
  const [contentJs, ocrJs, analyticsJs, scriptJs, indexHtml] = await Promise.all([
    read("content.js"),
    read("ocr.js"),
    read("analytics.js"),
    read("script.js"),
    read("index.html")
  ]);

  // #5 Guest content saves history item reliably
  assert.match(contentJs, /id:\s*`guest_\$\{Date\.now\(\)\}`[\s\S]*?saveContentHistoryItem|saveContentHistoryItem\(\{[\s\S]*?isGuest:\s*true/);

  // #15 & #16 OCR demo banner clears on custom edit/run and syncs #ocrCurrency with PKR detection
  assert.match(ocrJs, /function syncOcrDemoBanner\(/);
  assert.match(ocrJs, /bindSafe\(currencySelect,\s*'change'/);
  assert.match(ocrJs, /if \(code === 'AED'\) return 'AED ';/);
  assert.match(ocrJs, /if \(code === 'SAR'\) return 'SAR ';/);

  // #17 Analytics AOV vs ARPU separation + timeframe horizon matching + zero hardcoded 8.5/5.0 fallback growth
  const fnStart = analyticsJs.indexOf("const PRESETS = {");
  const fnEnd = analyticsJs.indexOf("function renderReport");
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  assert.match(analyticsJs, /getForecastHorizonLabel\(timeframe\)/);
  assert.doesNotMatch(analyticsJs, /\?\s*8\.5\s*:\s*5\.0/);
  assert.match(analyticsJs, /computedArpu/);
  assert.match(analyticsJs, /computedAov/);

  // #18 & #19 Auth dynamic page title per mode + confirm password wrapper & mismatch message
  assert.match(scriptJs, /setAuthDocumentTitle/);
  assert.match(scriptJs, /Forgot Password \| JEVEXA/);
  assert.match(scriptJs, /'Passwords do not match\.'/);
  assert.match(indexHtml, /id="signupConfirmPasswordWrapper"/);
  assert.match(indexHtml, /id="signupConfirmPassword"/);
  assert.match(indexHtml, /id="confirmPasswordToggle"/);
  assert.match(indexHtml, /id="signupConfirmPasswordError"/);
});

test("#7, #8, #10, #11, #12, #20, #21, #22, #23, #24, #25, #27: Copy consistency, entity rules, SSR tool isolation, security & blog cadence", async () => {
  const [
    indexHtml, pricingHtml, aboutHtml, termsHtml, privacyHtml,
    refundHtml, serviceHtml, contactHtml, securityHtml, checkoutHtml,
    blogHtml, sitemapXml, workerJs
  ] = await Promise.all([
    read("index.html"), read("pricing.html"), read("about.html"), read("terms.html"),
    read("privacy-policy.html"), read("refund-policy.html"), read("service-delivery-policy.html"),
    read("contact.html"), read("security.html"), read("checkout.html"),
    read("blog.html"), read("sitemap.xml"), read("worker.js")
  ]);

  // #7 Homepage unified single 10-card tool presentation (no Hero 10-card repetition)
  assert.equal((indexHtml.match(/class="feature-card\b/g) || []).length, 10);
  const heroHtml = indexHtml.match(/<section id="home"[\s\S]*?<\/section>/)?.[0] || "";
  assert.doesNotMatch(heroHtml, /id="toolsLauncherHub"/);

  // #8 SSR /tools/ocr-extractor hides extra homepage sections and sets data-tool-page="true"
  const envMock = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "unit-anon",
    ASSETS: { fetch: async () => new Response(indexHtml, { status: 200, headers: { "Content-Type": "text/html" } }) }
  };
  const ssrRes = await worker.fetch(new Request("https://jevexaai.com/tools/ocr-extractor"), envMock);
  assert.equal(ssrRes.status, 200);
  const ssrHtml = await ssrRes.text();
  assert.match(ssrHtml, /<body[^>]*data-tool-page="true"/);
  assert.match(ssrHtml, /<section hidden id="features"/);
  assert.match(ssrHtml, /<section hidden id="trust"/);

  // #10 & #11 Sole proprietorship entity & prepaid terminology across legal/about pages
  for (const [name, content] of [
    ["about.html", aboutHtml], ["terms.html", termsHtml], ["privacy-policy.html", privacyHtml],
    ["refund-policy.html", refundHtml], ["service-delivery-policy.html", serviceHtml],
    ["contact.html", contactHtml], ["pricing.html", pricingHtml]
  ]) {
    assert.doesNotMatch(content, /founders, directors, or partners/i, `${name} must not mention founders/directors/partners`);
    assert.doesNotMatch(content, /Paid subscriptions|cancel-anytime flexibility|auto-renewing subscription/i, `${name} must align with prepaid packs`);
    assert.doesNotMatch(content, /\bOur team\b/i, `${name} must use sole-proprietorship voice`);
  }
  assert.match(termsHtml, /Muhammad Maaz/);

  // #12 Contact page has single consolidated Business & Support Contact block (no duplicate Direct Email / Response Time cards)
  assert.equal((contactHtml.match(/Business &amp; Support Contact/g) || []).length, 1);
  assert.equal((contactHtml.match(/<h3>[^<]*(?:Direct Email|Response Time)/gi) || []).length, 0);

  // #20 Staggered blog dates (Oct-Dec 2026, not one-week dump)
  const publishedMatches = [...blogHtml.matchAll(/Published ([^·]+) ·/g)].map((m) => m[1].trim());
  assert.equal(publishedMatches.length, 11);
  assert.ok(publishedMatches.some((d) => /^Oct /.test(d)), "Blog should start in October");
  assert.ok(publishedMatches.some((d) => /^Nov /.test(d)), "Blog should span November");
  assert.ok(publishedMatches.some((d) => /^Dec /.test(d)), "Blog should continue in December");
  assert.match(sitemapXml, /<lastmod>2026-12-10<\/lastmod>/); // blog lastmod = dateModified (r54)

  // #21 Security plain-language rewrite + collapsible technical details
  assert.match(securityHtml, /class="security-tech-details"/);
  assert.match(securityHtml, /<summary[^>]*>Technical details \(Authentication &amp; Database Isolation\)<\/summary>/);

  // #22 & #23 currency honesty (r136: live-rate selector replaces the
  // static PKR estimate) & CRM contact tier limits across homepage & pricing
  assert.equal((indexHtml.match(/data-pkr-estimate/g) || []).length, 0);
  assert.match(indexHtml, /data-currency-honesty[^>]*>Prices in USD — charged in USD\./);
  assert.match(indexHtml, /data-currency-select/);
  assert.match(pricingHtml, /data-currency-honesty[^>]*>Prices in USD — charged in USD\./);
  for (const crmText of ["50 CRM contacts", "250 CRM contacts", "1,000 CRM contacts", "5,000 CRM contacts", "25,000 CRM contacts"]) {
    assert.ok(indexHtml.includes(crmText), `Homepage pricing missing ${crmText}`);
    assert.ok(pricingHtml.includes(crmText), `Pricing page missing ${crmText}`);
  }
  assert.match(fs.readFileSync(path.join(rootDir, "checkout.js"), "utf8"), /charged in USD \$/); // r136 USD-charge disclosure in checkout.js

  // #24 Unified footer omits partial redundant <h2>AI Tools</h2> column across all 20 pages
  const rootFiles = fs.readdirSync(rootDir).filter((f) => f.endsWith(".html") && f !== "admin.html");
  const blogFiles = fs.readdirSync(path.join(rootDir, "blog")).filter((f) => f.endsWith(".html")).map((f) => path.join("blog", f));
  const normalizedFooters = new Set();
  for (const rel of [...rootFiles, ...blogFiles].filter(f => f !== "media-kit.html")) { // media-kit own footer
    const html = await read(rel);
    const footer = html.match(/<footer[\s\S]*?<\/footer>/)?.[0] || "";
    assert.ok(footer.includes("Guest Tools (6)"), `${rel} footer missing Guest Tools`);
    assert.ok(footer.includes("Account Tools (4)"), `${rel} footer missing Account Tools`);
    assert.doesNotMatch(footer, /<h2>AI Tools<\/h2>/, `${rel} footer must not duplicate partial AI Tools block`);
    assert.ok(footer.includes("@jevexaai"), `${rel} footer must include the official social handle`);
    normalizedFooters.add(footer.replace(/\s+/g, " ").trim());
  }
  assert.equal(normalizedFooters.size, 1, "All unified HTML footers must match cleanly");

  // #27 Newsletter email normalization & duplicate detection
  assert.match(workerJs, /Prefer": "return=minimal"|Prefer": "resolution=ignore-duplicates"|23505/);
});

test("#6, #8 & #26 E2E (Headless Chrome): Back to Studio clears overlays, hero never clips navbar, and mobile 375px/430px has zero overflow", async (t) => {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    t.skip("No headless Chrome/Edge binary found");
    return;
  }

  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json"
  };

  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/config.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end('window.JEVEXA_SUPABASE_CONFIG={url:"",anonKey:"",paymentsPaused:true};');
      return;
    }
    if (pathname === "/api/guest/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        chat: { triesUsed: 0, limit: 3, remaining: 3 },
        content: { triesUsed: 0, limit: 3, remaining: 3 }
      }));
      return;
    }
    if (pathname.startsWith("/tools/") || pathname === "/signup") {
      const response = await worker.fetch(new Request("https://jevexaai.com" + pathname), {
        ASSETS: { fetch: async () => new Response(await read("dist/index.html"), { headers: {"Content-Type": mimeTypes[".html"]} }) }
      });
      res.writeHead(response.status, {"Content-Type": mimeTypes[".html"]});
      res.end((await response.text()).replace("<head>", '<head><script>window.testErrors=[]; window.addEventListener("error", e => window.testErrors.push(e.message));</script>'));
      return;
    }
    const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const absPath = path.resolve(rootDir, relPath);
    if (!absPath.startsWith(rootDir) || !fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(absPath).toLowerCase();
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    res.end(await readFile(absPath));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-audit-20261214-"));
  const browser = spawn(chromeBin, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let ws;
  try {
    const devToolsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("DevTools timeout")), 20000);
      const onData = (chunk) => {
        const m = chunk.toString("utf8").match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      };
      browser.stdout.on("data", onData);
      browser.stderr.on("data", onData);
      browser.once("exit", (code) => reject(new Error(`Browser exited (${code})`)));
    });

    const targets = await (await fetch(devToolsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
    const pageTarget = targets.find((x) => x.type === "page") || targets[0];
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    let msgId = 1;
    const pending = new Map();
    ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "CDP error"));
        else resolve(msg.result);
      }
    });
    const send = (method, params = {}) => {
      const id = msgId++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    };
    const evalJs = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "Eval error");
      return r.result?.value;
    };

    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 800, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: baseUrl });
    await evalJs(`new Promise(r => { if (document.readyState === 'complete') setTimeout(r, 250); else window.addEventListener('load', () => setTimeout(r, 250), { once: true }); })`);

    // 1. Open AI Chat workspace, then click Back to Studio
    await evalJs(`document.getElementById('tryChatLink').click();`);
    await evalJs(`new Promise(r => setTimeout(r, 150))`);
    const openedState = await evalJs(`({
      path: location.pathname,
      chatOpen: document.getElementById('chatbotWindow').classList.contains('open'),
      chatHidden: document.getElementById('chatbotWindow').hidden
    })`);
    assert.equal(openedState.path, "/tools/ai-chatbot");
    assert.equal(openedState.chatOpen, true);
    assert.equal(openedState.chatHidden, false);

    await evalJs(`document.getElementById('chatBackToStudio').click();`);
    await evalJs(`new Promise(r => setTimeout(r, 200))`);
    const returnedState = await evalJs(`(() => {
      const chat = document.getElementById('chatbotWindow');
      const style = getComputedStyle(chat);
      const portals = document.querySelectorAll('.chat-history-dropdown-menu, .chat-select-menu:not([hidden])').length;
      const heroTitle = document.querySelector('.hero-title')?.textContent?.replace(/\\s+/g, ' ').trim();
      const navRect = document.getElementById('navbar')?.getBoundingClientRect();
      const badgeRect = document.querySelector('.hero-badge')?.getBoundingClientRect();
      const centerHit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
      return {
        path: location.pathname,
        chatOpen: chat.classList.contains('open'),
        chatHidden: chat.hidden,
        chatVis: style.visibility,
        chatPE: style.pointerEvents,
        portals,
        heroTitle,
        heroClearOfNavbar: Boolean(badgeRect && navRect && badgeRect.top >= navRect.bottom - 1),
        hitInsideChat: Boolean(centerHit && centerHit.closest('#chatbotWindow'))
      };
    })()`);
    assert.equal(returnedState.path, "/");
    assert.equal(returnedState.chatOpen, false);
    assert.equal(returnedState.chatHidden, true);
    assert.equal(returnedState.chatVis, "hidden");
    assert.equal(returnedState.chatPE, "none");
    assert.equal(returnedState.portals, 0);
    assert.equal(returnedState.hitInsideChat, false, "Center viewport hit must not land inside hidden #chatbotWindow");
    assert.match(returnedState.heroTitle, /JEVEXA AI Automation\s*&\s*Workflow Studio/i);
    assert.equal(returnedState.heroClearOfNavbar, true, "1024px hero badge must not clip under fixed navbar");

    // 2. Mobile 375px and 430px responsiveness checks
    for (const width of [430, 375]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 2, mobile: true });
      // Wait for reveal/AOS transforms to settle: measuring mid-animation
      // under parallel load reported a scaled 43.34px tab height.
      await evalJs(`new Promise(r => setTimeout(r, 900))`);
      const mob = await evalJs(`(() => {
        const navRect = document.getElementById('navbar')?.getBoundingClientRect();
        const badgeRect = document.querySelector('.hero-badge')?.getBoundingClientRect();
        const firstTab = document.querySelector('.launcher-tab')?.getBoundingClientRect();
        return {
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          heroClear: Boolean(badgeRect && navRect && badgeRect.top >= navRect.bottom - 1),
          tabTouchHeight: firstTab ? firstTab.height : 0
        };
      })()`);
      assert.ok(mob.scrollWidth <= mob.innerWidth + 1, `${width}px viewport horizontal overflow: ${mob.scrollWidth} > ${mob.innerWidth}`);
      assert.equal(mob.heroClear, true, `${width}px hero badge must sit below navbar`);
      assert.ok(mob.tabTouchHeight >= 44, `${width}px launcher filter tab height (${mob.tabTouchHeight}) must meet 44px touch target`);
    }
    // Use the production Worker transformation against the local asset fixture.
    for (const route of ["/signup", "/tools/ocr-extractor", "/tools/business-analytics", "/tools/ai-chatbot"]) {
      await send("Page.navigate", { url: baseUrl + route });
      await evalJs("new Promise(r => { if (document.readyState === 'complete') setTimeout(r, 600); else window.addEventListener('load', () => setTimeout(r, 600), {once:true}); })");
      assert.equal(await evalJs("location.pathname"), route);
      if (route === "/signup") {
        assert.equal(await evalJs('document.querySelectorAll(".tool-workspace, #chatbotWindow, .hero").length'), 0);
        assert.equal(await evalJs('document.querySelector("#loginModal")?.classList.contains("open")'), true);
      } else if (route.endsWith("ocr-extractor")) {
        assert.equal(await evalJs('document.querySelectorAll(".tool-workspace").length'), 1);
        assert.equal(await evalJs('!!document.querySelector("#ocrTool")'), true);
      } else if (route.endsWith("analytics")) {
        assert.deepEqual(await evalJs('({errors:window.testErrors,open:document.getElementById("analyticsWorkspace").classList.contains("open"),loaded:!!window.JEVEXA_ANALYTICS})'),{errors:[], open:true,loaded:true});
        await evalJs('document.querySelector("#analyticsTabManual").click()');
        for (const amount of [1234, 9898]) {
          await evalJs('{ const input = document.querySelector("#analyticsInputRevenue"); input.value = "' + amount + '"; input.dispatchEvent(new Event("input", {bubbles:true})); }');
          await evalJs('new Promise(r => setTimeout(r, 300))');
          assert.deepEqual(await evalJs("window.testErrors"), []);
          const revenue = await evalJs('document.querySelector("#analyticsMetricMrr").textContent');
          assert.ok(revenue.replaceAll(",", "").includes(String(amount)), revenue);
        }
        await evalJs('window.JEVEXA_ANALYTICS.runReport()');
        assert.equal(await evalJs('document.getElementById("analyticsGenerateBtn").disabled'), false);
        assert.equal(await evalJs('document.getElementById("analyticsCreditReceipt").dataset.usedCredits'), "0");
      } else {
        for (const width of [375, 1280]) {
          await send("Emulation.setDeviceMetricsOverride", { width, height: 840, deviceScaleFactor: 1, mobile: width === 375 });
          await evalJs('new Promise(r => setTimeout(r, 350))');
          // Engine picker is the top model button; reasoning (Instant)
          // stays in the composer bar. Both must be uncovered + open.
          for (const sel of [".chat-model-top-btn", "#chatThinkingTrigger", ".chat-model-top-btn"]) {
            const opened = await evalJs('(() => { const el = document.querySelector("' + sel + '"); if (!el) return "missing"; const b = el.getBoundingClientRect(); if (!b.width || !el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))) return "covered"; el.click(); return ("' + sel + '" === ".chat-model-top-btn" ? document.getElementById("chatTierTrigger") : el).getAttribute("aria-expanded"); })()');
            assert.equal(opened, "true", sel + " at " + width + " was " + opened);
          }
          await evalJs('document.querySelector(".chat-model-top-btn").click()');
        }
      }
    }
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { browser.kill("SIGKILL"); } catch { /* ignore */ }
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
