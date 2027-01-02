import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import worker from "../worker.js";
import { navigateLocal, prepareLocalBrowser, findBrowserExecutable} from "./local-browser.mjs";

const projectRoot = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));


class SimpleCdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", evt => {
      const msg = JSON.parse(evt.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Runtime exception");
    }
    return res.result?.value;
  }
  close() {
    this.ws?.close();
  }
}

test("Controlled Credit Pricing Audit: Fast (1.0x) vs Smart (2.5x) quote metadata, settlement & refund release", async () => {
  const baseEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    GEMINI_API_KEY: "test-gemini-key",
    JEVEXA_ENVIRONMENT: "production"
  };

  let walletBalance = 200;
  let currentReservationCredits = 0;
  const reservations = [];
  const settlements = [];
  const releases = [];
  let forceProviderFailure = false;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = typeof url === "string" ? new URL(url) : new URL(url.url);
    if (u.pathname === "/auth/v1/user") {
      return Response.json({ id: "33333333-3333-4333-8333-333333333333", email: "audit@jevexaai.com" });
    }
    if (u.pathname.startsWith("/rest/v1/user_credits")) {
      return Response.json([{ plan: "pro", balance: walletBalance }]);
    }
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      const body = JSON.parse(init.body || "{}");
      currentReservationCredits = Math.max(0.25, Math.round(((body.p_estimated_tokens || 0) / 1000 * ({ ai_chat: 1, ai_chat_pro: 2.5, ai_chat_max: 5, ai_chat_ultra: 8 }[body.p_service] || 1) + (body.p_extra_credits || 0) + (body.p_search_count || 0) * 2) * 100) / 100);
      walletBalance -= currentReservationCredits;
      reservations.push(body);
      return Response.json({
        ok: true,
        duplicate: false,
        status: "reserved",
        reservation_id: "res-1",
        reserved_credits: currentReservationCredits,
        balance: walletBalance
      });
    }
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      const body = JSON.parse(init.body || "{}");
      const totalCharged = body.p_metadata.charged_credits;
      walletBalance = Number((walletBalance + currentReservationCredits - totalCharged).toFixed(2));
      currentReservationCredits = 0;
      settlements.push({ ...body, totalCharged });
      return Response.json({
        ok: true,
        status: "settled",
        charged_credits: totalCharged,
        total_charged_credits: totalCharged,
        balance: walletBalance
      });
    }
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      const body = JSON.parse(init.body || "{}");
      walletBalance += currentReservationCredits;
      currentReservationCredits = 0;
      releases.push(body);
      return Response.json({ ok: true, balance: walletBalance });
    }
    if (u.hostname === "generativelanguage.googleapis.com") {
      if (forceProviderFailure) {
        return Response.json({ error: { message: "Upstream unavailable" } }, { status: 503 });
      }
      return Response.json({
        candidates: [{
          content: { parts: [{ text: "Controlled identical response for Core vs Pro audit." }] },
          finishReason: "STOP"
        }],
        usageMetadata: { promptTokenCount: 1600, candidatesTokenCount: 150, totalTokenCount: 1750 }
      });
    }
    return Response.json({ error: "Unexpected call " + u.pathname }, { status: 404 });
  };

  try {
    let reqCounter = 0;
    const makeReq = (pathname, body) => new Request(`https://jevexaai.com${pathname}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-jwt",
        "Idempotency-Key": `00000000-0000-4000-8000-00000000010${++reqCounter}`
      },
      body: JSON.stringify(body)
    });

    // 1. Pre-send quote keeps backward-compatible minimum reserve AND surfaces typical token-weighted estimate
    const liteQuoteRes = await worker.fetch(makeReq("/api/credits/quote", { message: "Audit identical prompt", tier: "lite" }), baseEnv);
    assert.equal(liteQuoteRes.status, 200);
    const liteQuote = await liteQuoteRes.json();
    assert.equal(liteQuote.estimatedCredits, 0.1);
    assert.equal(liteQuote.minimumCredits, 0.1);
    assert.equal(liteQuote.engineMultiplier, 1);
    assert.equal(liteQuote.estimatedTypicalCredits, 0.1);

    const proQuoteRes = await worker.fetch(makeReq("/api/credits/quote", { message: "Audit identical prompt", tier: "pro" }), baseEnv);
    assert.equal(proQuoteRes.status, 200);
    const proQuote = await proQuoteRes.json();
    assert.equal(proQuote.estimatedCredits, 0.1);
    assert.equal(proQuote.minimumCredits, 0.1);
    assert.equal(proQuote.engineMultiplier, 2.5);
    assert.equal(proQuote.estimatedTypicalCredits, 0.1);

    // Same measured usage, engine-specific fractional charges.
    const liteChat = await worker.fetch(makeReq("/api/chat", { message: "Audit identical prompt", tier: "lite" }), baseEnv);
    assert.equal(liteChat.status, 200);
    const liteData = await liteChat.json();
    assert.equal(liteData.creditsCharged, 0.16); // r183 halal: system free
    assert.equal(liteData.remaining_credits, 199.84);

    const proChat = await worker.fetch(makeReq("/api/chat", { message: "Audit identical prompt", tier: "pro" }), baseEnv);
    assert.equal(proChat.status, 200);
    const proData = await proChat.json();
    assert.equal(proData.creditsCharged, 0.39);
    assert.equal(proData.remaining_credits, 199.45);
    assert.equal(settlements.length, 2);

    // 3. Failed upstream releases hold with zero balance loss
    forceProviderFailure = true;
    const failedChat = await worker.fetch(makeReq("/api/chat", { message: "Audit identical prompt", tier: "lite" }), baseEnv);
    assert.equal(failedChat.status, 502);
    assert.equal(releases.length, 1);
    assert.equal(walletBalance, 199.45);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Persistent Interaction-Only Turnstile UX & Settlement Credits (Browser CDP)", async t => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    t.skip("No Chromium/Edge executable available for headless verification");
    return;
  }

  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-turnstile-credits-"));
  const sentTokens = [];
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

  let server;
  server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/config.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`window.JEVEXA_SUPABASE_CONFIG={url:"http://127.0.0.1:${server.address().port}",anonKey:"e2e-anon",turnstileEnabled:true,turnstileSiteKey:"0x4AAAAAAGttazVeoL1QXHNp"};`);
      return;
    }
    if (pathname === "/mock-supabase.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`
        window.supabase = {
          createClient() {
            return {
              auth: {
                async getSession() {
                  return { data: { session: { access_token: "jwt", user: { id: "44444444-4444-4444-8444-444444444444", email: "ux@jevexaai.com" } } }, error: null };
                },
                async getUser() {
                  return { data: { user: { id: "44444444-4444-4444-8444-444444444444", email: "ux@jevexaai.com" } }, error: null };
                },
                onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }
              },
              from() {
                const chain = {
                  select() { return chain; }, eq() { return chain; }, in() { return chain; }, order() { return chain; }, limit() { return chain; },
                  async maybeSingle() { return { data: { plan: "pro", balance: 150 }, error: null }; },
                  then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); }
                };
                return chain;
              }
            };
          }
        };
      `);
      return;
    }
    if (pathname === "/api/credits/quote") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ estimatedCredits: 0.1, minimumCredits: 0.1, estimatedTypicalCredits: 0.1, engineMultiplier: 1 }));
      return;
    }
    if (pathname === "/api/credits/pricing" || pathname === "/api/memories" || pathname === "/api/chat/sessions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, services: [], memories: [], sessions: [] }));
      return;
    }
    if (pathname === "/api/chat" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      sentTokens.push(body.turnstileToken);
      const count = sentTokens.length;
      const rem = 150 - count * 0.1;
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(`event: token\ndata: ${JSON.stringify({ text: `Reply ${count}` })}\n\n`);
      res.write(`event: done\ndata: ${JSON.stringify({
        reply: `Reply ${count}`,
        tier: "lite",
        creditsCharged: 0.1,
        creditsUsed: 0.1,
        credits_used: 0.1,
        creditsRemaining: rem,
        remaining_credits: rem,
        remainingCredits: rem,
        requestId: `00000000-0000-4000-8000-00000000070${count}`
      })}\n\n`);
      res.end();
      return;
    }

    const relPath = pathname === "/" ? "index.html" : pathname.slice(1);
    const targetPath = path.join(projectRoot, relPath);
    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(targetPath).toLowerCase();
    let content = await readFile(targetPath);
    if (path.basename(targetPath) === "index.html") {
      content = content.toString("utf8")
        .replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2(?:\.\d+\.\d+)?\/dist\/umd\/supabase\.js"(?:\s+integrity="[^"]*")?/, '/mock-supabase.js"');
    }
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    res.end(content);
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
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    browser.stdout.on("data", onData);
    browser.stderr.on("data", onData);
    browser.once("exit", code => reject(new Error(`Browser exited (${code})`)));
  });

  const targets = await (await fetch(devToolsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
  const pageTarget = targets.find(x => x.type === "page") || targets[0];
  const cdp = new SimpleCdp(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("DOM.enable");

  try {
    await prepareLocalBrowser(cdp);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await navigateLocal(cdp, `${baseUrl}/`, "typeof window.JEVEXA_REQUEST_TURNSTILE === 'function'");

    // Install realistic Turnstile stub supporting render, reset, execute, remove, interaction-only & before-interactive
    await cdp.eval(`(() => {
      let widgetSeq = 0;
      let tokenSeq = 0;
      let storedOpts = null;
      let generation = 0;
      window.__tsEvents = { renders: 0, resets: 0, executes: 0, removes: 0, openedInteractively: 0, mode: 'passive' };
      window.turnstile = {
        render(mount, opts) {
          window.__tsEvents.renders++;
          window.__tsEvents.execution = opts.execution;
          window.__tsEvents.appearance = opts.appearance;
          storedOpts = opts;
          if (opts.execution === 'render') {
            // Visible managed widget auto-runs on render (real Turnstile);
            // simulate the user completing it and receiving a token.
            window.__tsEvents.visibleRenders = (window.__tsEvents.visibleRenders || 0) + 1;
            const current = ++tokenSeq;
            const gen = generation;
            setTimeout(() => {
              if (gen !== generation) return;
              opts.callback('fresh-tok-' + current);
            }, window.__tsEvents.delayMs || 15);
          }
          return 'persistent-w-' + (++widgetSeq);
        },
        reset() {
          window.__tsEvents.resets++;
          generation++;
        },
        execute() {
          window.__tsEvents.executes++;
          const current = ++tokenSeq;
          const gen = generation;
          setTimeout(() => {
            if (gen !== generation) return; // reset/remove cancels pending execute
            const dlg = document.getElementById('jevexaTurnstileDialog');
            if (window.__tsEvents.mode === 'interactive') {
              storedOpts['before-interactive-callback']?.();
              if (dlg && dlg.open) window.__tsEvents.openedInteractively++;
              setTimeout(() => {
                storedOpts['after-interactive-callback']?.();
                storedOpts.callback('fresh-tok-' + current);
              }, 20);
            } else if (window.__tsEvents.mode === 'expire') {
              storedOpts['expired-callback']?.();
            } else {
              storedOpts.callback('fresh-tok-' + current);
            }
          }, window.__tsEvents.delayMs || 15);
        },
        remove() {
          window.__tsEvents.removes++;
          generation++;
        }
      };
    })()`);

    const prewarmState = await cdp.eval(`(async () => {
      await window.JEVEXA_PREWARM_TURNSTILE();
      return {
        active: window.JEVEXA_IS_TURNSTILE_ACTIVE(),
        renders: window.__tsEvents.renders,
        executes: window.__tsEvents.executes
      };
    })()`);
    assert.deepEqual(prewarmState, { active: false, renders: 1, executes: 1 },
      "Background prewarm caches a silent single-use token ready for 0ms send");

    // 1. Open chat workspace & verify r125 footer: stable mistake
    // disclaimer exactly once, no draft-estimate line in any state.
    await cdp.eval(`window.openExactServiceWorkspace('ai-chatbot', true)`);
    await cdp.eval(`new Promise((r, rej) => {
      const deadline = Date.now() + 8000;
      const tick = () => {
        if (window.JEVEXA_CHAT_ASSETS_READY?.()) return r();
        if (Date.now() > deadline) return rej(new Error('Chat assets timeout'));
        setTimeout(tick, 25);
      };
      tick();
    })`);
    const footerCheck = await cdp.eval(`(() => {
      const disclaimers = [...document.querySelectorAll('.chat-disclaimer')];
      const inp = document.getElementById('chatInput');
      inp.value = 'a'.repeat(3000);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const whileTyping = document.body.innerText.includes('Draft estimate');
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        count: disclaimers.length,
        text: disclaimers[0]?.textContent?.trim() || '',
        estimateEl: Boolean(document.getElementById('chatCreditEstimate')),
        draftTextWhileTyping: whileTyping,
        draftTextEmpty: document.body.innerText.includes('Draft estimate')
      };
    })()`);
    assert.equal(footerCheck.count, 1, "disclaimer exactly once");
    assert.equal(footerCheck.text, 'JEVEXA can make mistakes. Check important information.');
    assert.equal(footerCheck.estimateEl, false, "estimate element removed");
    assert.equal(footerCheck.draftTextWhileTyping, false);
    assert.equal(footerCheck.draftTextEmpty, false);

    // 2. Send 3 consecutive messages under passive clearance: widget rendered ONCE, modal NEVER opened, 3 distinct single-use tokens sent
    for (let i = 1; i <= 3; i++) {
      await cdp.eval(`new Promise(r => setTimeout(r, 150))`);
      await cdp.eval(`(() => {
        const inp = document.getElementById('chatInput');
        inp.value = 'Consecutive message ${i}';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('chatSend').click();
      })()`);
      // r125 v3 credit surfaces: the footer status is a short transient
      // line only ("Jevexa Fast   Ready" — no Used/Remaining duplication);
      // the exact settlement charge renders once under the reply
      // (.chat-used-credits + data-used-credits/data-remaining-credits
      // from the settlement record only, never a balance delta).
      await cdp.eval(`new Promise((r, rej) => {
        const deadline = Date.now() + 5000;
        const tick = () => {
          const el = document.getElementById('chatCreditStatus');
          const sendBtn = document.getElementById('chatSend');
          const receipts = [...document.querySelectorAll('.message.bot .msg-content[data-used-credits]')];
          const last = receipts[receipts.length - 1];
          if (el && /^Jevexa Fast\\s+Ready$/.test(el.textContent.trim())
            && receipts.length === ${i}
            && last?.dataset.usedCredits === '0.1'
            && last?.dataset.remainingCredits === '${150 - i * 0.1}'
            && last?.querySelector('.chat-used-credits')?.textContent.trim() === '0.1 credits used'
            && last?.textContent.includes('Reply ${i}')
            && sendBtn && !sendBtn.classList.contains('chat-stop-btn')) return r();
          if (Date.now() > deadline) return rej(new Error('Timeout waiting for reply ${i}: status=' + (el?.textContent || '') + ' receipts=' + receipts.length + ' lastUsed=' + (last?.dataset.usedCredits || '') + ' lastRemaining=' + (last?.dataset.remainingCredits || '') + ' lastText=' + (last?.textContent || '').slice(0, 120) + ' events=' + JSON.stringify(window.__tsEvents) + ' active=' + window.JEVEXA_IS_TURNSTILE_ACTIVE?.()));
          setTimeout(tick, 25);
        };
        tick();
      })`);
    }

    const afterThree = await cdp.eval(`({
      events: window.__tsEvents,
      dialogOpen: Boolean(document.getElementById('jevexaTurnstileDialog')?.open),
      isStealth: Boolean(document.getElementById('jevexaTurnstileDialog')?.classList.contains('is-turnstile-stealth')),
      statusText: document.getElementById('chatCreditStatus')?.textContent.trim() || '',
      receipts: [...document.querySelectorAll('.message.bot .msg-content[data-used-credits]')].map(el => ({
        used: el.dataset.usedCredits,
        remaining: el.dataset.remainingCredits,
        label: el.querySelector('.chat-used-credits')?.textContent.trim() || ''
      }))
    })`);
    assert.equal(afterThree.events.renders, 1, "Persistent widget renders once instead of tearing down on every chat turn");
    assert.equal(afterThree.events.execution, "execute");
    assert.equal(afterThree.events.appearance, "interaction-only");
    assert.ok(afterThree.events.resets >= 2, "reset() clears consumed single-use state between turns");
    assert.ok(afterThree.events.executes >= 3, "each turn receives a fresh single-use token (plus silent background refill)");
    assert.equal(afterThree.events.openedInteractively, 0, "Passive checks never trigger interactive security modal");
    assert.equal(afterThree.dialogOpen, false);
    assert.equal(afterThree.isStealth, true);
    // Footer stays the short Ready line (credits are not duplicated
    // there); exact settlement figures live once under each reply.
    assert.match(afterThree.statusText, /^Jevexa Fast\s+Ready$/);
    assert.doesNotMatch(afterThree.statusText, /Used credit|Remaining credit/);
    assert.deepEqual(afterThree.receipts, [
      { used: "0.1", remaining: "149.9", label: "0.1 credits used" },
      { used: "0.1", remaining: "149.8", label: "0.1 credits used" },
      { used: "0.1", remaining: "149.7", label: "0.1 credits used" }
    ]);
    assert.deepEqual(sentTokens, ["fresh-tok-1", "fresh-tok-2", "fresh-tok-3"]);

    const delayedToken = await cdp.eval(`(async () => {
      window.JEVEXA_RESET_TURNSTILE();
      window.__tsEvents.mode = 'delayed';
      window.__tsEvents.delayMs = 3250;
      const started = Date.now();
      const token = await window.JEVEXA_REQUEST_TURNSTILE('chat');
      return { token, elapsed: Date.now() - started };
    })()`);
    assert.match(delayedToken.token, /^fresh-tok-\d+$/, "A valid challenge taking longer than 3 seconds remains usable");
    assert.ok(delayedToken.elapsed >= 3000);
    await cdp.eval(`window.__tsEvents.delayMs = 15`);

    // 3. Trigger genuine interactive challenge via before-interactive-callback -> opens modal, then closes on completion
    const interactiveRes = await cdp.eval(`(async () => {
      window.JEVEXA_RESET_TURNSTILE();
      window.__tsEvents.mode = 'interactive';
      const tok = await window.JEVEXA_REQUEST_TURNSTILE('chat');
      const dlg = document.getElementById('jevexaTurnstileDialog');
      return {
        tok,
        openedInteractively: window.__tsEvents.openedInteractively,
        closedAfter: !dlg.open && dlg.classList.contains('is-turnstile-stealth')
      };
    })()`);
    assert.match(interactiveRes.tok, /^fresh-tok-\d+$/);
    assert.equal(interactiveRes.openedInteractively, 1);
    assert.equal(interactiveRes.closedAfter, true);

    // 4. Expired invisible check escalates to the visible completable
    // check (round 4: never a dead-end), completes, closes, never leaks
    // a token to storage, then passive mode recovers cleanly.
    const recoveryRes = await cdp.eval(`(async () => {
      window.JEVEXA_RESET_TURNSTILE();
      const deadline = Date.now() + 5000;
      while (window.JEVEXA_IS_TURNSTILE_ACTIVE() && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 25));
      }
      window.__tsEvents.mode = 'expire';
      const visibleBefore = window.__tsEvents.visibleRenders || 0;
      const tok = await window.JEVEXA_REQUEST_TURNSTILE('chat');
      const dlg = document.getElementById('jevexaTurnstileDialog');
      const closedAfter = !dlg.open && dlg.classList.contains('is-turnstile-stealth');
      window.__tsEvents.mode = 'passive';
      window.JEVEXA_RESET_TURNSTILE();
      const nextTok = await window.JEVEXA_REQUEST_TURNSTILE('chat');
      const storageDump = JSON.stringify(localStorage) + JSON.stringify(sessionStorage);
      return {
        tok,
        visibleRenders: (window.__tsEvents.visibleRenders || 0) - visibleBefore,
        closedAfter,
        nextTok,
        tokenLeaked: storageDump.includes('fresh-tok-')
      };
    })()`);
    assert.match(recoveryRes.tok, /^fresh-tok-\d+$/, "Expired invisible check must complete via visible escalation, not dead-end");
    assert.equal(recoveryRes.visibleRenders, 1, "Expiry must escalate to exactly one visible widget");
    assert.equal(recoveryRes.closedAfter, true);
    assert.match(recoveryRes.nextTok, /^fresh-tok-\d+$/);
    assert.notEqual(recoveryRes.nextTok, recoveryRes.tok, "Each turn gets a fresh single-use token");
    assert.equal(recoveryRes.tokenLeaked, false);
  } finally {
    cdp.close();
    browser.kill();
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
