import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, "dist");

const SERVICES = [
  { num: "01", id: "chatbot", name: "AI Chat", workspace: "chatbotWindow", route: "/tools/ai-chatbot", backBtn: "chatBackToStudio", guestOpen: true },
  { num: "02", id: "content", name: "Content Generation", workspace: "contentWorkspace", route: "/tools/content-generator", backBtn: "contentBackToStudio", guestOpen: true },
  { num: "03", id: "ocr", name: "Document OCR", workspace: "ocrWorkspace", route: "/tools/ocr-extractor", backBtn: "ocrBackToStudio", guestOpen: true },
  { num: "04", id: "social", name: "Social Media Assistant", workspace: "socialWorkspace", route: "/tools/social-media-assistant", backBtn: "socialBackToStudio", guestOpen: true },
  { num: "05", id: "analytics", name: "Business Analytics", workspace: "analyticsWorkspace", route: "/tools/business-analytics", backBtn: "analyticsBackToStudio", guestOpen: true },
  { num: "06", id: "admin", name: "Team Admin", workspace: "teamAdminWorkspace", route: "/tools/team-admin", backBtn: "teamAdminBackToStudio", guestOpen: false },
  { num: "07", id: "workflows", name: "Workflow Automation", workspace: "workflowsWorkspace", route: "/tools/workflow-automation", backBtn: "workflowsBackToStudio", guestOpen: false },
  { num: "08", id: "data", name: "Data Management", workspace: "dataWorkspace", route: "/tools/data-management", backBtn: "dataBackToStudio", guestOpen: true },
  { num: "09", id: "crm", name: "Mini CRM", workspace: "crmWorkspace", route: "/tools/mini-crm", backBtn: "crmBackToStudio", guestOpen: false },
  { num: "10", id: "outreach", name: "Email & Outreach AI", workspace: "outreachWorkspace", route: "/tools/outreach-generator", backBtn: "outreachBackToStudio", guestOpen: false },
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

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

function startStaticServer({ signedIn = false } = {}) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = reqUrl.pathname;

      if (pathname === "/config.js") {
        // Production-like flags ensure the Polar-enabled checkout branch in script.js runs
        // (this is the exact branch that triggered ReferenceError: sandboxCheckoutAvailable).
        const sessionExpr = signedIn
          ? `{
      access_token: 'test-access-token',
      token_type: 'bearer',
      user: {
        id: '00000000-0000-0000-0000-000000000123',
        email: 'e2e-user@jevexaai.com',
        app_metadata: { provider: 'email' },
        user_metadata: { full_name: 'E2E User', name: 'E2E User' },
        created_at: '2026-01-01T00:00:00Z'
      }
    }`
          : "null";
        const authConfig = `
window.__JEVEXA_TEST_SIGNED_IN = ${signedIn ? "true" : "false"};
window.supabase = {
  createClient: () => {
    const fakeSession = ${sessionExpr};
    const listeners = [];
    return {
      auth: {
        getSession: async () => ({ data: { session: fakeSession }, error: null }),
        getUser: async () => ({ data: { user: fakeSession ? fakeSession.user : null }, error: null }),
        onAuthStateChange: (cb) => {
          listeners.push(cb);
          setTimeout(() => cb('INITIAL_SESSION', fakeSession), 0);
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
        signOut: async () => ({ error: null })
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
            single: async () => ({ data: null, error: null }),
            order: () => ({ limit: async () => ({ data: [], error: null }) })
          }),
          order: () => ({ limit: async () => ({ data: [], error: null }) }),
          limit: async () => ({ data: [], error: null })
        }),
        upsert: async () => ({ data: null, error: null }),
        insert: async () => ({ data: null, error: null }),
        update: () => ({ eq: async () => ({ data: null, error: null }) }),
        delete: () => ({ eq: async () => ({ data: null, error: null }) })
      }),
      rpc: async () => ({ data: null, error: null })
    };
  }
};`;
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(`window.JEVEXA_SUPABASE_CONFIG = {
  url: "https://test-project.supabase.co",
  anonKey: "test-anon-key-placeholder",
  paymentsPaused: false,
  cardCheckoutAvailable: true,
  paymentProviders: { polar: true },
  turnstileEnabled: false,
  turnstileAuthEnabled: false
};${authConfig}`);
        return;
      }

      if (pathname.startsWith("/api/")) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        if (pathname === "/api/health") {
          res.end(JSON.stringify({ ok: true, database: "ok" }));
        } else if (pathname === "/api/credits" || pathname.includes("credits")) {
          res.end(JSON.stringify({ ok: true, balance: 100, plan: "free", monthlyCredits: 100 }));
        } else if (pathname.includes("/crm/contacts")) {
          res.end(JSON.stringify({ ok: true, contacts: [] }));
        } else {
          res.end(JSON.stringify({ ok: true, items: [], data: [], contacts: [], history: [], members: [], workflows: [], runs: [] }));
        }
        return;
      }

      let filePath = path.join(DIST_DIR, pathname === "/" ? "index.html" : pathname);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (pathname.startsWith("/tools/") || pathname === "/pricing" || pathname === "/login" || pathname === "/signup") {
          filePath = path.join(DIST_DIR, "index.html");
        } else {
          const htmlCandidate = path.join(DIST_DIR, `${pathname}.html`);
          filePath = fs.existsSync(htmlCandidate) ? htmlCandidate : path.join(DIST_DIR, "404.html");
        }
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function createCdpSession(browserBin) {
  const port = 9400 + Math.floor(Math.random() * 500);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jevexa-e2e-"));
  const proc = spawn(
    browserBin,
    [
      "--headless=new",
      "--no-sandbox",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let target;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) {
        const list = await r.json();
        target = list.find((t) => t.type === "page") || list[0];
        if (target) break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!target) throw new Error("CDP target did not start");

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });

  let nextId = 1;
  const pending = new Map();
  const errors = [];

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method === "Runtime.exceptionThrown") {
      errors.push(`PAGEERROR: ${msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text}`);
    } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ");
      // Ignore external font/CDN network blocks inside offline/test environments
      if (!/supabase\.co|fonts\.googleapis|fonts\.gstatic|cdnjs\.cloudflare|challenges\.cloudflare|cloudflareinsights/i.test(text)) {
        errors.push(`CONSOLE.ERROR: ${text}`);
      }
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  // Block external CDN/font/supabase network calls so local E2E runs fast and deterministically
  await send("Network.setBlockedURLs", {
    urls: [
      "*://cdn.jsdelivr.net/*",
      "*://fonts.googleapis.com/*",
      "*://fonts.gstatic.com/*",
      "*://cdnjs.cloudflare.com/*",
      "*://unpkg.com/*",
      "*://challenges.cloudflare.com/*",
      "*://static.cloudflareinsights.com/*",
      "*://*.supabase.co/*",
    ],
  });

  const evalJs = async (expression) => {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error(`Eval failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result?.value;
  };

  const cleanup = () => {
    try { ws.close(); } catch {}
    try { proc.kill(); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  };

  return { send, evalJs, errors, cleanup };
}

async function waitForLauncherReady(evalJs) {
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs("typeof window.openExactServiceWorkspace === 'function' && document.querySelectorAll('.tool-launcher-card').length === 10");
    if (ready) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Launcher did not hydrate window.openExactServiceWorkspace within timeout");
}

test("Launcher E2E: All 10 service cards & CTAs work for Guest (Polar checkout enabled)", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    t.skip("No Chromium/Edge binary available");
    return;
  }

  const { server, baseUrl } = await startStaticServer({ signedIn: false });
  const cdp = await createCdpSession(browserBin);

  try {
    await cdp.send("Page.navigate", { url: `${baseUrl}/` });
    await waitForLauncherReady(cdp.evalJs);

    // 1. Pointer hit-testing across desktop, tablet, and mobile viewports
    for (const vp of [
      { name: "desktop", width: 1440, height: 900 },
      { name: "tablet", width: 768, height: 1024 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.name === "mobile",
      });
      await new Promise((r) => setTimeout(r, 120));
      const blocked = await cdp.evalJs(`(() => {
        const problems = [];
        for (const card of document.querySelectorAll('.tool-launcher-card')) {
          card.scrollIntoView({ behavior: 'instant', block: 'center' });
          const cta = card.querySelector('.feature-try-link');
          const r = cta.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const hit = document.elementFromPoint(cx, cy);
          if (!hit || !card.contains(hit)) {
            problems.push({ id: card.dataset.serviceId, hit: hit ? hit.outerHTML.slice(0, 120) : null });
          }
          if (!/^\\/tools\\//.test(cta.getAttribute('href') || '')) {
            problems.push({ id: card.dataset.serviceId, badHref: cta.getAttribute('href') });
          }
        }
        return problems;
      })()`);
      assert.deepEqual(blocked, [], `Launcher cards/CTAs blocked or missing /tools/* href on ${vp.name}`);
    }

    // Reset to desktop for click tests
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 100));

    // 2. Test BOTH clicking the card body AND clicking the CTA link for all 10 services
    for (const clickMode of ["cta", "card"]) {
      for (const svc of SERVICES) {
        const res = await cdp.evalJs(`(async () => {
          const card = document.querySelector('.tool-launcher-card[data-service-id="${svc.id}"]');
          const target = ${clickMode === "cta" ? "card.querySelector('.feature-try-link')" : "card.querySelector('.tool-card-title')"};
          card.scrollIntoView({ behavior: 'instant', block: 'center' });
          target.click();
          await new Promise(r => setTimeout(r, 180));
          const ws = document.getElementById('${svc.workspace}');
          const prompt = document.querySelector('.gated-tool-prompt');
          const loginModal = document.getElementById('loginModal');
          const promptVisible = Boolean(prompt && !prompt.hidden && getComputedStyle(prompt).display !== 'none');
          const loginVisible = Boolean(loginModal && !loginModal.hidden && loginModal.classList.contains('open'));
          return {
            pathname: location.pathname,
            wsOpen: Boolean(ws && ws.classList.contains('open') && !ws.hidden && getComputedStyle(ws).display !== 'none'),
            promptVisible,
            loginVisible
          };
        })()`);

        if (svc.guestOpen) {
          assert.equal(res.wsOpen, true, `[Guest ${clickMode}] ${svc.name} (#${svc.workspace}) must visibly open`);
          assert.equal(res.pathname, svc.route, `[Guest ${clickMode}] ${svc.name} must sync route to ${svc.route}`);
          const closed = await cdp.evalJs(`(async () => {
            document.getElementById('${svc.backBtn}')?.click();
            await new Promise(r => setTimeout(r, 120));
            const ws = document.getElementById('${svc.workspace}');
            return { pathname: location.pathname, wsOpen: Boolean(ws && ws.classList.contains('open')) };
          })()`);
          assert.equal(closed.wsOpen, false, `[Guest ${clickMode}] ${svc.name} Back to Studio must close workspace`);
          assert.equal(closed.pathname, "/", `[Guest ${clickMode}] ${svc.name} Back to Studio must restore /`);
        } else {
          assert.equal(
            res.promptVisible || res.loginVisible,
            true,
            `[Guest ${clickMode}] Auth-gated ${svc.name} must visibly show sign-in prompt/modal`
          );
          await cdp.evalJs(`(() => {
            document.querySelectorAll('.gated-tool-prompt').forEach(el => el.remove());
            document.getElementById('loginModal')?.classList.remove('open');
          })()`);
        }
      }
    }

    // 3. Verify deep-link reload works directly for all 6 guest-open /tools/* routes
    for (const svc of SERVICES.filter((s) => s.guestOpen)) {
      await cdp.send("Page.navigate", { url: `${baseUrl}${svc.route}` });
      await waitForLauncherReady(cdp.evalJs);
      await new Promise((r) => setTimeout(r, 200));
      const openState = await cdp.evalJs(`(() => {
        const ws = document.getElementById('${svc.workspace}');
        return Boolean(ws && ws.classList.contains('open') && !ws.hidden && getComputedStyle(ws).display !== 'none');
      })()`);
      assert.equal(openState, true, `Deep-link reload ${svc.route} must open #${svc.workspace}`);
    }

    assert.deepEqual(cdp.errors, [], `Zero console/page errors expected as Guest, got: ${cdp.errors.join(" | ")}`);
  } finally {
    cdp.cleanup();
    server.close();
  }
});

test("Launcher E2E: All 10 service cards & CTAs work for Signed-In User", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    t.skip("No Chromium/Edge binary available");
    return;
  }

  const { server, baseUrl } = await startStaticServer({ signedIn: true });
  const cdp = await createCdpSession(browserBin);

  try {
    await cdp.send("Page.navigate", { url: `${baseUrl}/` });
    await waitForLauncherReady(cdp.evalJs);
    // Allow fake auth INITIAL_SESSION callback to update currentUser
    await new Promise((r) => setTimeout(r, 350));

    for (const clickMode of ["cta", "card"]) {
      for (const svc of SERVICES) {
        const res = await cdp.evalJs(`(async () => {
          const card = document.querySelector('.tool-launcher-card[data-service-id="${svc.id}"]');
          const target = ${clickMode === "cta" ? "card.querySelector('.feature-try-link')" : "card.querySelector('.tool-card-title')"};
          card.scrollIntoView({ behavior: 'instant', block: 'center' });
          target.click();
          await new Promise(r => setTimeout(r, 220));
          const ws = document.getElementById('${svc.workspace}');
          return {
            pathname: location.pathname,
            wsOpen: Boolean(ws && ws.classList.contains('open') && !ws.hidden && getComputedStyle(ws).display !== 'none'),
            hasInteractive: Boolean(ws && ws.querySelector('button, input, textarea, select'))
          };
        })()`);
        assert.equal(res.wsOpen, true, `[Signed-In ${clickMode}] ${svc.name} (#${svc.workspace}) must visibly open`);
        assert.equal(res.hasInteractive, true, `[Signed-In ${clickMode}] ${svc.name} must contain interactive controls`);
        assert.equal(res.pathname, svc.route, `[Signed-In ${clickMode}] ${svc.name} must sync route to ${svc.route}`);

        const closed = await cdp.evalJs(`(async () => {
          document.getElementById('${svc.backBtn}')?.click();
          await new Promise(r => setTimeout(r, 150));
          const ws = document.getElementById('${svc.workspace}');
          return { pathname: location.pathname, wsOpen: Boolean(ws && ws.classList.contains('open')) };
        })()`);
        assert.equal(closed.wsOpen, false, `[Signed-In ${clickMode}] ${svc.name} Back to Studio must close workspace`);
        assert.equal(closed.pathname, "/", `[Signed-In ${clickMode}] ${svc.name} Back to Studio must restore /`);
      }
    }

    assert.deepEqual(cdp.errors, [], `Zero console/page errors expected as Signed-In User, got: ${cdp.errors.join(" | ")}`);
  } finally {
    cdp.cleanup();
    server.close();
  }
});
