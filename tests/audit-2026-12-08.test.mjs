import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import worker from "../worker.js";
import { JEVEXA_TRUTH, PLANS_TRUTH, TOOLS_TRUTH } from "../studio-truth.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

async function readRepoFile(relPath) {
  return readFile(path.join(rootDir, relPath), "utf8");
}

function makeFakeDomWindow({ initialUrl = "https://jevexaai.com/", scripts = [] } = {}) {
  const noop = () => {};
  const elements = new Map();
  const makeEl = (id = "") => {
    if (id && elements.has(id)) return elements.get(id);
    const listeners = {};
    const classSet = new Set();
    const el = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      checked: true,
      dataset: {},
      style: { setProperty: noop, removeProperty: noop },
      classList: {
        add: (...cls) => cls.forEach(c => classSet.add(c)),
        remove: (...cls) => cls.forEach(c => classSet.delete(c)),
        toggle: (c, force) => (force === undefined ? (classSet.has(c) ? (classSet.delete(c), false) : (classSet.add(c), true)) : (force ? (classSet.add(c), true) : (classSet.delete(c), false))),
        contains: c => classSet.has(c)
      },
      attributes: {},
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      removeAttribute(k) { delete this.attributes[k]; },
      addEventListener(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
      dispatchEvent(evt) { (listeners[evt.type] || []).forEach(fn => fn(evt)); return true; },
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      contains: () => false,
      focus: noop,
      click() { (listeners.click || []).forEach(fn => fn({ preventDefault: noop, stopPropagation: noop, currentTarget: el, target: el })); },
      appendChild: noop,
      remove: noop,
      children: [],
      files: []
    };
    if (id) elements.set(id, el);
    return el;
  };

  const doc = {
    body: makeEl("body"),
    documentElement: { scrollWidth: 1280, clientWidth: 1280 },
    getElementById: id => makeEl(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: tag => makeEl(`${tag}_${Math.random()}`),
    addEventListener: noop,
    readyState: "complete"
  };

  const ctx = {
    window: null,
    document: doc,
    navigator: { onLine: true, clipboard: { writeText: async () => {} } },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    location: new URL(initialUrl),
    URL,
    Blob: class { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } },
    FileReader: class {},
    fetch: async () => new Response(JSON.stringify({}), { status: 200 }),
    setTimeout,
    clearTimeout,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    console,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
    Set,
    Map,
    WeakMap,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    NumberFormat: Intl.NumberFormat,
    Intl,
    encodeURIComponent,
    decodeURIComponent
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return { ctx, doc, makeEl };
}

test("Audit Truth: studio-truth.mjs defines consistent pricing, daily caps, and 6 guest / 4 locked tools", async () => {
  assert.equal(JEVEXA_TRUTH.business.checkoutPausedButtonLabel, "Checkout Paused (Verifying)");
  assert.equal(PLANS_TRUTH.free.welcomeCredits, 100);
  assert.equal(PLANS_TRUTH.lite.annualPrice, 48);
  assert.equal(PLANS_TRUTH.pro.annualPrice, 144);
  assert.equal(PLANS_TRUTH.max.annualPrice, 278.4);
  assert.equal(PLANS_TRUTH.ultra.annualPrice, 470.4);
  assert.equal(JEVEXA_TRUTH.guestToolCount, 6);
  assert.equal(JEVEXA_TRUTH.lockedToolCount, 4);
  assert.equal(TOOLS_TRUTH.length, 10);
});

test("Test B: Document OCR never invents subtotal/tax and flags arithmetic total mismatches", async () => {
  const ocrCode = await readRepoFile("ocr.js");
  const { ctx, makeEl } = makeFakeDomWindow();
  // Seed elements so ocr.js binds without throwing and exposes client behavior cleanly via DOM or test hooks
  const inputText = "ACME TEST STORE, T-100, 2026-12-01, 2 x Blue notebook $3 = $6 total";
  makeEl("ocrTextInput").value = inputText;
  makeEl("ocrDocType").value = "auto";
  makeEl("ocrCurrency").value = "USD";
  vm.runInContext(ocrCode, ctx);

  // Test Worker OCR API (/api/guest/ocr or authenticated deterministic fallback via /api/ocr/extract)
  const origFetch = globalThis.fetch;
  const authEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    JEVEXA_ENVIRONMENT: "production"
  };
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return Response.json({ ok: true, status: "settled", charged_credits: 1, balance: 99 });
    return Response.json({});
  };

  try {
    // 1. Clean receipt with no tax/subtotal
    const cleanRes = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt", "CF-Connecting-IP": "198.51.100.201" },
      body: JSON.stringify({ requestId: "11111111-1111-4111-8111-000000000101", documentText: inputText, documentType: "auto", currency: "USD" })
    }), authEnv);
    assert.equal(cleanRes.status, 200);
    const cleanData = await cleanRes.json();
    const ext = cleanData.data;
    assert.match(ext.vendor_name, /ACME TEST STORE/i);
    assert.equal(ext.invoice_number, "T-100");
    assert.equal(ext.date, "2026-12-01");
    assert.equal(ext.total_amount, 6);
    assert.equal(ext.subtotal, null, "Must never invent subtotal (e.g. $5.40)");
    assert.equal(ext.tax_amount, null, "Must never invent tax (e.g. $0.60 / 11%)");
    assert.equal(ext.due_date, "Not found");
    assert.equal(ext.payment_status, "Not found");
    assert.equal(ext.line_items.length, 1);
    assert.equal(ext.line_items[0].total, 6);
    assert.notEqual(ext.arithmetic_status, "mismatch");

    // 2. Arithmetic mismatch receipt
    const mismatchRes = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt", "CF-Connecting-IP": "198.51.100.202" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000102",
        documentText: "TEST SHOP, INV-55, 2026-12-03, 2 x Blue notebook $3 = $6, 1 x Pen $2 = $2, Total: $12.00",
        documentType: "invoice",
        currency: "USD"
      })
    }), authEnv);
    assert.equal(mismatchRes.status, 200);
    const mismatchData = await mismatchRes.json();
    assert.equal(mismatchData.data.arithmetic_status, "mismatch");
    assert.match(mismatchData.data.verification_warning, /Totals do not match/i);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Trigger local ocr.js click flow on clean receipt and mismatch receipt
  makeEl("ocrExtractBtn").click();
  await new Promise(r => setTimeout(r, 350));
  assert.match(makeEl("ocrVendorName").textContent, /ACME TEST STORE/i);
  assert.equal(makeEl("ocrSubtotal").textContent, "Not found");
  assert.equal(makeEl("ocrTax").textContent, "Not found");
  assert.equal(makeEl("ocrTotal").textContent, "$6.00");
  assert.equal(makeEl("ocrVerificationBanner").hidden, true);

  makeEl("ocrTextInput").value = "TEST SHOP, INV-55, 2026-12-03, 2 x Blue notebook $3 = $6, 1 x Pen $2 = $2, Total: $12.00";
  makeEl("ocrExtractBtn").click();
  await new Promise(r => setTimeout(r, 350));
  assert.equal(makeEl("ocrVerificationBanner").hidden, false);
  assert.match(makeEl("ocrVerificationBanner").textContent, /Totals do not match — please verify/i);
});

test("Test C: Social Media and Content Generation preserve exact facts without 3x filler or altered days", async () => {
  const authEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    JEVEXA_ENVIRONMENT: "production"
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return Response.json({ ok: true, status: "settled", charged_credits: 1, balance: 99 });
    return Response.json({});
  };

  try {
    // Social deterministic output when no LLM key configured
    const socRes = await worker.fetch(new Request("https://jevexaai.com/api/social/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt", "CF-Connecting-IP": "198.51.100.203" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000201",
        platform: "instagram",
        topic: "small bakery in Lahore launching fresh sourdough on Fridays for office workers",
        tone: "friendly",
        goal: "awareness",
        cta: "Reserve your Friday loaf in DM"
      })
    }), authEnv);
    assert.equal(socRes.status, 200);
    const socData = await socRes.json();
    const postText = JSON.stringify(socData.data);
    assert.match(postText, /Lahore/i);
    assert.match(postText, /Friday/i);
    assert.match(postText, /office workers/i);
    assert.doesNotMatch(postText, /3x output|delivered daily|#SaaS/i);

    // Content guest generation fact preservation (mock Groq verifies FACT PRESERVATION prompt & temperature 0.45)
    let capturedPrompt = "";
    let capturedTemp = null;
    globalThis.fetch = async (input, init) => {
      const u = typeof input === "string" ? new URL(input) : new URL(input.url);
      if (u.hostname === "api.groq.com") {
        const parsed = JSON.parse(init.body);
        capturedTemp = parsed.temperature;
        capturedPrompt = JSON.stringify(parsed.messages);
        return Response.json({
          choices: [{ message: { content: "Fresh sourdough loaves from our Lahore bakery launch every Friday morning for local office workers!" } }],
          usage: { total_tokens: 90 }
        });
      }
      return Response.json({});
    };
    const contRes = await worker.fetch(new Request("https://jevexaai.com/api/guest/content", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.204" },
      body: JSON.stringify({
        topic: "small bakery in Lahore launching fresh sourdough on Fridays for office workers",
        type: "social",
        tone: "friendly",
        length: "medium"
      })
    }), { GROQ_API_KEY: "mock-groq-key" });
    assert.equal(contRes.status, 200);
    assert.equal(capturedTemp, 0.45);
    assert.match(capturedPrompt, /small bakery in Lahore/);
    const contData = await contRes.json();
    assert.match(contData.content, /Lahore/i);
    assert.match(contData.content, /Friday/i);
    assert.doesNotMatch(contData.content, /delivered daily/i);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Verify LLM prompts enforce zero alteration & zero fabricated claims
  const workerSrc = await readRepoFile("worker.js");
  assert.match(workerSrc, /STRICT FACT PRESERVATION RULES/);
  assert.match(workerSrc, /NEVER invent statistics|Never invent prices|never invent facts/i);
});

test("Test D: Business Analytics shows explicit formulas next to derived KPIs and detects losses", async () => {
  const analyticsCode = await readRepoFile("analytics.js");
  assert.match(analyticsCode, /Formula:/);
  assert.match(analyticsCode, /Deficit score:/);
  assert.match(analyticsCode, /Period Revenue × 0\.96 \(-4%\)/);

  const authEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    JEVEXA_ENVIRONMENT: "production"
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return Response.json({ ok: true, status: "settled", charged_credits: 1, balance: 99 });
    return Response.json({});
  };
  try {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/analytics/forecast", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt", "CF-Connecting-IP": "198.51.100.205" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000301",
        timeframe: "90 days",
        metrics: { revenue: 10000, expenses: 14000, customers: 50 }
      })
    }), authEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.kpis.net_profit, -4000);
    assert.equal(data.kpis.net_margin, -40);
    assert.match(data.report.executive_summary, /net deficit of \$4,000 \(-40% net margin\)/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Test E: Data Management formats PK mobiles (+92 300 xxxxxxx), DD/MM/YYYY dates, and never outputs blank anomaly reasons", async () => {
  const authEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    JEVEXA_ENVIRONMENT: "production"
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return Response.json({ ok: true, status: "settled", charged_credits: 1, balance: 99 });
    return Response.json({});
  };
  try {
    const csvInput = [
      "Name,Email,Phone,Created_Date,Budget",
      "Ali,ali@lahore.pk,03001234567,01/12/2026,5000",
      "Sara,sara@karachi.pk,923219876543,2026-12-05,$1200",
      "Invalid,bad-email,030012,99/99/2026,-500",
      "Quote,quote@pk.com,03331112233,15/12/2026,TBD"
    ].join("\n");

    const res = await worker.fetch(new Request("https://jevexaai.com/api/data/clean", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt", "CF-Connecting-IP": "198.51.100.206" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000401",
        csvText: csvInput,
        operations: { deduplicate: true, cleanWhitespace: true, normalizeEmails: true, formatPhones: true, normalizeDates: true, detectAnomalies: true },
        dedupKey: "Email"
      })
    }), authEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.records[0].Phone, "+92 300 1234567");
    assert.equal(data.records[0].Created_Date, "01/12/2026");
    assert.equal(data.records[1].Phone, "+92 321 9876543");
    assert.equal(data.records[1].Created_Date, "05/12/2026");
    assert.doesNotMatch(JSON.stringify(data.records), /\+0300/);
    assert.ok(data.anomalies.length >= 4);
    for (const item of data.anomalies) {
      assert.equal(typeof item.reason, "string");
      assert.ok(item.reason.trim().length > 0, `Anomaly must have non-empty reason: ${JSON.stringify(item)}`);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Test F, G, H: Paused checkout, 6 guest / 4 locked wording, zero daily spend cap & 100 welcome credits", async () => {
  const checkoutHtml = await readRepoFile("checkout.html");
  const pricingHtml = await readRepoFile("pricing.html");
  const refundHtml = await readRepoFile("refund-policy.html");
  const indexHtml = await readRepoFile("index.html");
  const supportJs = await readRepoFile("support.js");

  // Checkout paused Proceed button visible + disabled + paused label
  assert.match(checkoutHtml, /id="checkoutProceedBtn"[^>]*disabled[^>]*aria-disabled="true"/);
  assert.match(checkoutHtml, /Checkout Paused \(Verifying\)/);
  assert.match(checkoutHtml, /Amount after verification/);
  assert.doesNotMatch(checkoutHtml, /hidden style="flex:1/);

  // Pricing and Checkout paused labels + no unverified processors on legal/refund pages
  assert.equal((pricingHtml.match(/Checkout Paused \(Verifying\)/g) || []).length >= 5, true);
  assert.doesNotMatch(refundHtml, /Safepay|PayFast/i);

  // Prohibited filler & stale phrases removed
  assert.doesNotMatch(indexHtml, /no inflated metrics or fabricated reviews/i);
  assert.doesNotMatch(indexHtml, /security and privacy details are available on request/i);
  assert.doesNotMatch(indexHtml, /test guest previews in Chat &amp; Content/i);

  // Welcome credits + daily spend cap consistency in Support AI
  for (const q of ["How many welcome credits do new accounts get?", "What is the daily spend cap?"]) {
    const r = await worker.fetch(new Request("https://jevexaai.com/api/support/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.207" },
      body: JSON.stringify({ message: q })
    }), {});
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.match(body.reply, /100 free welcome credits/i);
    assert.match(body.reply, /Zero overall daily/i);
    assert.doesNotMatch(body.reply, /15 cr\/day cap/i);
  }
  assert.match(supportJs, /100 free welcome credits/);
  assert.match(supportJs, /Zero daily credit spend cap/i);
});

test("Test I, J, K: Auth 8-char passwords, Back-to-Studio title reset, /blog routes, 10 footer links & honest /api/newsletter", async () => {
  const indexHtml = await readRepoFile("index.html");
  const scriptJs = await readRepoFile("script.js");
  const sitemapXml = await readRepoFile("sitemap.xml");

  // Password length >= 8 across UI & client checks
  assert.match(indexHtml, /id="loginPassword"[^>]*minlength="8"/);
  assert.doesNotMatch(indexHtml, /minlength="6"/);
  assert.match(scriptJs, /val\.length < 8/);
  assert.match(scriptJs, /Password must be at least 8 characters\./);
  assert.match(scriptJs, /updateClientSeoForRoute\('\/'\)/);

  // All 10 tools linked in footer
  for (const href of TOOLS_TRUTH.map(t => t.route)) {
    assert.ok(indexHtml.includes(`href="${href}"`), `Footer must link ${href}`);
  }
  assert.ok(indexHtml.includes('href="/blog"'));

  // Blog files + sitemap + routing
  for (const rel of [
    "blog.html",
    "blog/invoice-ocr-without-invented-totals.html",
    "blog/small-business-social-content-workflow.html",
    "blog/loss-aware-kpi-analytics-csv.html"
  ]) {
    const content = await readRepoFile(rel);
    assert.equal((content.match(/<h1\b/gi) || []).length, 1, `${rel} must have exactly 1 <h1>`);
    assert.match(content, /JEVEXA \(Individual \/ Sole Proprietorship\)/);
  }
  assert.ok(sitemapXml.includes("https://jevexaai.com/blog"));
  assert.ok(sitemapXml.includes("https://jevexaai.com/blog/invoice-ocr-without-invented-totals"));

  // Auth SSR og:title metadata on /signup
  const mockAssets = {
    ASSETS: {
      fetch: async () => new Response(indexHtml, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } })
    }
  };
  const signupRes = await worker.fetch(new Request("https://jevexaai.com/signup"), mockAssets);
  assert.equal(signupRes.status, 200);
  const signupHtml = await signupRes.text();
  assert.match(signupHtml, /<meta property="og:title" content="Create Free Account — 100 Welcome Credits \| JEVEXA">/);
  assert.match(signupHtml, /<meta name="robots" content="noindex, follow">/);

  // Newsletter honest failure when Supabase rejects
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("DB down", { status: 500 });
  try {
    const errRes = await worker.fetch(new Request("https://jevexaai.com/api/newsletter", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.208" },
      body: JSON.stringify({ email: "test@example.com" })
    }), { SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co", SUPABASE_ANON_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "s", JEVEXA_ENVIRONMENT: "production" });
    assert.equal(errRes.status, 502);
  } finally {
    globalThis.fetch = origFetch;
  }
});
