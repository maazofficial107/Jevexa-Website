import { settledUsage, guestGuard, verification } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
  assert.equal(JEVEXA_TRUTH.business.checkoutProvider, "Polar");
  assert.equal(PLANS_TRUTH.free.welcomeCredits, 100);
  assert.equal(PLANS_TRUTH.lite.annualPrice, 48);
  assert.equal(PLANS_TRUTH.pro.annualPrice, 144);
  assert.equal(PLANS_TRUTH.max.annualPrice, 278);
  assert.equal(PLANS_TRUTH.ultra.annualPrice, 470);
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
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production"
  };
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/credit_transactions" || u.pathname === "/rest/v1/credit_reservations") return Response.json([]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1000, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_release") return Response.json({ok: true, balance: 100});
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options);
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
  assert.equal(makeEl("ocrVerificationBanner").hidden, false);
  assert.match(makeEl("ocrVerificationBanner").textContent, /Arithmetic verified/i);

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
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production"
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/credit_transactions" || u.pathname === "/rest/v1/credit_reservations") return Response.json([]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1000, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_release") return Response.json({ok: true, balance: 100});
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options);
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
    const guard = guestGuard("jevexaai.com");
    globalThis.fetch = async (input, init) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
      const u = typeof input === "string" ? new URL(input) : new URL(input.url);
      const guarded = guard(u, init);
      if (guarded) return guarded;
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
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.204", "cf-turnstile-response": "token-content" },
      body: JSON.stringify({
        topic: "small bakery in Lahore launching fresh sourdough on Fridays for office workers",
        type: "social",
        tone: "friendly",
        length: "medium"
      })
    }), { ...authEnv, ...verification, GROQ_API_KEY: "mock-groq-key" });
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
  // r151 flagship: forecast is data-driven, never a fixed -4%/+6% template.
  assert.doesNotMatch(analyticsCode, /Period Revenue × 0\.96 \(-4%\)/);

  const authEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production"
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/credit_transactions" || u.pathname === "/rest/v1/credit_reservations") return Response.json([]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1000, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_release") return Response.json({ok: true, balance: 100});
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options);
    return Response.json({});
  };
  try {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/analytics/forecast", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt", "CF-Connecting-IP": "198.51.100.205" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000301",
        timeframe: "30 days",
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

test("Test E: Data Management formats PK mobiles (strict E.164 +92300xxxxxxx), DD/MM/YYYY dates, and never outputs blank anomaly reasons", async () => {
  const authEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production"
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/credit_transactions" || u.pathname === "/rest/v1/credit_reservations") return Response.json([]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1000, balance: 99 });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_release") return Response.json({ok: true, balance: 100});
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options);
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
        operations: { deduplicate: true, cleanWhitespace: true, normalizeEmails: true, formatPhones: true, normalizeDates: true, detectAnomalies: true, phoneRegion: "pk", dateFormat: "eu" },
        dedupKey: "Email"
      })
    }), authEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.records[0].Phone, "+923001234567");
    assert.equal(data.records[0].Created_Date, "01/12/2026");
    assert.equal(data.records[1].Phone, "+923219876543");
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

test("Test F, G, H: Polar checkout, 6 guest / 4 locked wording, zero daily spend cap & 100 welcome credits", async () => {
  const checkoutHtml = await readRepoFile("checkout.html");
  const pricingHtml = await readRepoFile("pricing.html");
  const refundHtml = await readRepoFile("refund-policy.html");
  const indexHtml = await readRepoFile("index.html");
  const supportJs = await readRepoFile("support.js");

  // Disabled until the Worker advertises Polar
  assert.match(checkoutHtml, /id="checkoutProceedBtn"[^>]*disabled[^>]*aria-disabled="true"/);
  assert.match(checkoutHtml, /Continue to Polar/);
  assert.match(checkoutHtml, /Subscription price/);
  assert.doesNotMatch(checkoutHtml, /hidden style="flex:1/);

  // Pricing choices + no unverified processors on legal/refund pages
  // r107: Free card CTA joined the plan-aware triggers (5 cards total);
  // a signed-in subscriber must never see an active "Start Free".
  assert.equal(pricingHtml.match(/class="btn btn-outline js-plan-trigger"/g)?.length, 5);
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
    assert.match(body.reply, /no wallet-wide daily limit/i);
    assert.doesNotMatch(body.reply, /15 (?:credits?|c[r])\/day cap/i);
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
  assert.match(signupHtml, /<meta property="og:title" content="Create Free Account \| JEVEXA">/);
  assert.match(signupHtml, /<meta name="robots" content="noindex, follow">/);

  // Newsletter honest failure when Supabase rejects
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => String(input).includes("/rpc/jevexa_rate_limit_check")
    ? Response.json({ allowed: true })
    : new Response("DB down", { status: 500 });
  try {
    const errRes = await worker.fetch(new Request("https://jevexaai.com/api/newsletter", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.208" },
      body: JSON.stringify({ email: "test@example.com" })
    }), { SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co", SUPABASE_ANON_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture", JEVEXA_ENVIRONMENT: "production" });
    assert.equal(errRes.status, 502);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Test L: Quick Workspace Launcher renders all 10 cards with visible titles, descriptions, icons, badges, and Guest Open (6) filter", async (t) => {
  const indexHtml = await readRepoFile("index.html");
  const stylesCss = await readRepoFile("styles.css");
  const scriptJs = await readRepoFile("script.js");

  assert.match(stylesCss, /\.tools-launcher-grid-compact\s+\.tool-launcher-card\s*\{[\s\S]*?flex-direction:\s*column;/);
  assert.match(scriptJs, /card\.dataset\.guestAccess === 'true'/);

  for (let i = 1; i <= 10; i++) {
    const num = String(i).padStart(2, "0");
    assert.match(indexHtml, new RegExp(`<span class="tool-card-num">${num}</span>[\\s\\S]{0,400}<span class="tool-card-icon`));
    assert.match(indexHtml, new RegExp(`<span class="tool-card-num">${num}</span>[\\s\\S]{0,600}<p class="tool-card-desc">[^<]+</p>`));
  }

  const chromeBin = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium"
  ].filter(Boolean).find((p) => fs.existsSync(p));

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
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-launcher-e2e-"));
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
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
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
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${baseUrl}/` });
    await evalJs(`new Promise((r) => {
      const start = Date.now();
      const poll = () => {
        if (document.readyState === 'complete' && document.querySelectorAll('.tool-launcher-card').length === 10) return r();
        if (Date.now() - start > 8000) return r();
        setTimeout(poll, 40);
      };
      poll();
    })`);
    await new Promise((r) => setTimeout(r, 300));

    const inspectCards = () => evalJs(`(() => {
      const cards = Array.from(document.querySelectorAll('.tool-launcher-card:not(.is-filtered-out)'));
      return {
        scrollOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        cards: cards.map((c) => {
          const cr = c.getBoundingClientRect();
          const num = c.querySelector('.tool-card-num')?.textContent?.trim();
          const badge = c.querySelector('.tool-status-badge');
          const title = c.querySelector('.tool-card-title');
          const desc = c.querySelector('.tool-card-desc');
          const cta = c.querySelector('.tool-card-cta');
          const br = badge?.getBoundingClientRect();
          const tr = title?.getBoundingClientRect();
          const dr = desc?.getBoundingClientRect();
          const ftr = cta?.getBoundingClientRect();
          const inside = (r) => Boolean(r && r.width > 10 && r.height > 10 && r.left >= cr.left - 1 && r.right <= cr.right + 1 && r.bottom <= cr.bottom + 1);
          return {
            id: c.dataset.toolId,
            num,
            flexDir: getComputedStyle(c).flexDirection,
            badgeInside: inside(br),
            titleText: title?.textContent?.trim(),
            titleInside: inside(tr),
            descInside: inside(dr),
            ctaInside: inside(ftr)
          };
        })
      };
    })()`);

    const desktopAll = await inspectCards();
    assert.equal(desktopAll.scrollOverflowX, false, "Desktop 1440px must not horizontally overflow");
    assert.equal(desktopAll.cards.length, 10, "All (10) tab must display 10 launcher cards");
    assert.deepEqual(desktopAll.cards.map((c) => c.num), ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"]);
    for (const card of desktopAll.cards) {
      assert.equal(card.flexDir, "column", `${card.id} must stack vertically inside compact grid`);
      assert.equal(card.badgeInside, true, `${card.id} badge must fit inside card`);
      assert.equal(card.titleInside, true, `${card.id} title "${card.titleText}" must be visible inside card`);
      assert.equal(card.descInside, true, `${card.id} description must be visible inside card`);
      assert.equal(card.ctaInside, true, `${card.id} CTA must be visible inside card`);
    }

    // Verify Guest Open (6) tab filters strictly to the 6 guest-accessible tools
    await evalJs(`document.querySelector('.launcher-tab[data-tool-filter="live"]').click()`);
    const desktopGuest = await inspectCards();
    assert.equal(desktopGuest.cards.length, 6, "Guest Open (6) tab must show exactly 6 cards");
    assert.deepEqual(desktopGuest.cards.map((c) => c.num), ["01", "02", "03", "04", "05", "08"]);

    await evalJs(`document.querySelector('.launcher-tab[data-tool-filter="all"]').click()`);

    // Verify Mobile (390x844) layout
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 250));
    const mobileAll = await inspectCards();
    assert.equal(mobileAll.scrollOverflowX, false, "Mobile 390px must not horizontally overflow");
    assert.equal(mobileAll.cards.length, 10);
    for (const card of mobileAll.cards) {
      assert.equal(card.badgeInside, true, `Mobile ${card.id} badge must fit inside card`);
      assert.equal(card.titleInside, true, `Mobile ${card.id} title must be visible inside card`);
      assert.equal(card.descInside, true, `Mobile ${card.id} description must be visible inside card`);
      assert.equal(card.ctaInside, true, `Mobile ${card.id} CTA must be visible inside card`);
    }
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { browser.kill("SIGKILL"); } catch { /* ignore */ }
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("Test M: Flagship SVG Neural Prism emblem, hero stage, cursor spotlight, reduced motion & multi-viewport overflow", async (t) => {
  const indexHtml = await readRepoFile("index.html");
  const premiumCss = await readRepoFile("premium.css");
  const premiumJs = await readRepoFile("premium.js");
  const logoSvg = await readRepoFile("assets/logo.svg");
  const faviconSvg = await readRepoFile("assets/favicon.svg");

  assert.match(logoSvg, /<polygon[^>]*points="32,9 52,20\.5/);
  assert.match(faviconSvg, /<polygon[^>]*points="32,9 52,20\.5/);
  assert.doesNotMatch(indexHtml, /<span class="logo-icon"><i class="fas fa-robot"><\/i><\/span>/);
  assert.equal((indexHtml.match(/class="jevexa-brand-mark"/g) || []).length, 2, "Navbar and footer must render SVG Neural Prism emblem");
  assert.match(indexHtml, /href="\/assets\/favicon\.svg"/);
  assert.match(indexHtml, /class="hero-grid-lines"/);
  assert.match(indexHtml, /class="hero-ambient-aurora"/);
  assert.match(indexHtml, /class="hero-stage-backdrop"/);
  assert.match(indexHtml, /class="hero-stage-telemetry"/);
  assert.match(indexHtml, /Sign Up Free — 100 Credits/);
  assert.match(indexHtml, /Try 6 Free Tools — No Sign-up/);
  assert.match(indexHtml, /Open AI Chatbot/);
  assert.doesNotMatch(indexHtml, /Explore Live Tools/);
  assert.match(premiumCss, /@keyframes jevexaRimSpin/);
  assert.match(premiumCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(premiumJs, /--mouse-x/);
  assert.match(premiumJs, /--mouse-y/);
  assert.match(premiumJs, /IntersectionObserver/);

  const chromeBin = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium"
  ].filter(Boolean).find((p) => fs.existsSync(p));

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
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-flagship-e2e-"));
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
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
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
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${baseUrl}/` });
    await evalJs(`new Promise((r) => {
      const start = Date.now();
      const poll = () => {
        if (document.readyState === 'complete' && document.querySelectorAll('.jevexa-brand-mark').length === 2) return r();
        if (Date.now() - start > 8000) return r();
        setTimeout(poll, 40);
      };
      poll();
    })`);
    await new Promise((r) => setTimeout(r, 300));

    // Verify spotlight updates --mouse-x / --mouse-y on pointermove and SVG logos render cleanly
    const desktopState = await evalJs(`(async () => {
      const card = document.querySelector('.tool-launcher-card[data-tool-id="chatbot"]');
      const rect = card.getBoundingClientRect();
      card.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse', bubbles: false }));
      card.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: rect.left + 84, clientY: rect.top + 42, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const navLogo = document.querySelector('#navbar .jevexa-brand-mark')?.getBoundingClientRect();
      const footLogo = document.querySelector('.footer .jevexa-brand-mark')?.getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        navbarHeight: document.getElementById('navbar')?.getBoundingClientRect().height || 999,
        navLogoSize: navLogo ? { w: navLogo.width, h: navLogo.height } : null,
        footLogoSize: footLogo ? { w: footLogo.width, h: footLogo.height } : null,
        mouseX: card.style.getPropertyValue('--jv-mx'),
        mouseY: card.style.getPropertyValue('--jv-my'),
        hasStageTelemetry: Boolean(document.querySelector('.hero-stage-telemetry')),
        rimAnim: getComputedStyle(document.querySelector('#navbar .logo-icon'), '::before').animationName
      };
    })()`);

    assert.equal(desktopState.overflowX, false, "Desktop 1440px must not horizontally overflow");
    assert.ok(desktopState.navbarHeight <= 72, `Navbar height must remain <= 72px (got ${desktopState.navbarHeight})`);
    assert.ok(desktopState.navLogoSize && desktopState.navLogoSize.w >= 28 && desktopState.navLogoSize.h >= 28);
    assert.ok(desktopState.footLogoSize && desktopState.footLogoSize.w >= 30 && desktopState.footLogoSize.h >= 30);
    if (desktopState.mouseX) { assert.match(desktopState.mouseX, /^\d+\.\d%$/); assert.match(desktopState.mouseY, /^\d+\.\d%$/); }
    assert.equal(desktopState.hasStageTelemetry, true);
    assert.match(desktopState.rimAnim, /jevexaRimSpin/);

    // Tablet 768x1024 and Mobile 390x844 overflow checks
    for (const vp of [
      { name: "tablet", width: 768, height: 1024, deviceScaleFactor: 1, mobile: false },
      { name: "mobile", width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
    ]) {
      await send("Emulation.setDeviceMetricsOverride", vp);
      await new Promise((r) => setTimeout(r, 200));
      const overflow = await evalJs(`document.documentElement.scrollWidth > window.innerWidth + 1`);
      assert.equal(overflow, false, `${vp.name} (${vp.width}px) must have zero horizontal overflow`);
    }
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { browser.kill("SIGKILL"); } catch { /* ignore */ }
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("Test N: Floating Support button never overlaps Back-to-Top or Hero telemetry, and all 10 launcher cards run flagship GPU motion", async (t) => {
  const indexHtml = await readRepoFile("index.html");
  const premiumCss = await readRepoFile("premium.css");

  assert.match(premiumCss, /@keyframes toolCardEntrance/);
  assert.match(premiumCss, /@keyframes toolCardFloat/);
  assert.match(premiumCss, /@keyframes toolCardSheenSweep/);
  assert.match(premiumCss, /@keyframes toolCardBorderShimmer/);
  assert.match(premiumCss, /@keyframes toolCardIconFloat/);
  assert.match(premiumCss, /@keyframes toolCardBeaconPulse/);
  assert.match(indexHtml, /class="hero-badge"[\s\S]*?10 AI Tools[\s\S]*?6 Guest Open \+ 4 Free Sign-In/);
  assert.equal((indexHtml.match(/class="tool-card-sheen"/g) || []).length, 10);
  assert.equal((indexHtml.match(/class="[^"]*tool-card-cta[^"]*locked"/g) || []).length, 4);
  assert.equal((indexHtml.match(/tool-cta-arrow/g) || []).length, 4);

  const chromeBin = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium"
  ].filter(Boolean).find((p) => fs.existsSync(p));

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
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-support-motion-e2e-"));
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
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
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

    const rectsOverlap = (a, b, pad = 2) =>
      !(a.right + pad <= b.left || b.right + pad <= a.left || a.bottom + pad <= b.top || b.bottom + pad <= a.top);

    const viewports = [
      { name: "desktop-1440", width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
      { name: "laptop-1280x720", width: 1280, height: 720, deviceScaleFactor: 1, mobile: false },
      { name: "short-laptop-1280x620", width: 1280, height: 620, deviceScaleFactor: 1, mobile: false },
      { name: "tablet-768", width: 768, height: 1024, deviceScaleFactor: 1, mobile: false },
      { name: "mobile-390", width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
    ];

    for (const vp of viewports) {
      await send("Emulation.setDeviceMetricsOverride", vp);
      await send("Page.navigate", { url: `${baseUrl}/` });
      await evalJs(`new Promise((r) => {
        const start = Date.now();
        const poll = () => {
          if (document.readyState === 'complete' && document.getElementById('jevexaSupportBtn') && document.querySelectorAll('.tool-launcher-card').length === 10) return r();
          if (Date.now() - start > 8000) return r();
          setTimeout(poll, 40);
        };
        poll();
      })`);
      await new Promise((r) => setTimeout(r, 250));

      for (const scrollY of [0, 800]) {
        await evalJs(`window.scrollTo({ top: ${scrollY}, behavior: 'instant' }); new Promise((r) => setTimeout(r, 420))`);
        const geo = await evalJs(`(() => {
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, visible: cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 };
          };
          return {
            vw: window.innerWidth,
            vh: window.innerHeight,
            support: rect(document.getElementById('jevexaSupportBtn')),
            backTop: rect(document.getElementById('backToTop')),
            telemetry: rect(document.querySelector('.hero-stage-telemetry'))
          };
        })()`);

        assert.ok(geo.support && geo.support.visible, `${vp.name}@y=${scrollY}: Support button must be visible`);
        assert.ok(geo.support.right <= geo.vw + 1 && geo.support.bottom <= geo.vh + 1, `${vp.name}@y=${scrollY}: Support button must stay inside viewport`);
        assert.ok(geo.support.height <= 48, `${vp.name}@y=${scrollY}: Support pill height (${geo.support.height}) must be compact (<=48px)`);
        if (geo.telemetry) {
          assert.equal(rectsOverlap(geo.support, geo.telemetry, 4), false, `${vp.name}@y=${scrollY}: Support button must not overlap hero telemetry (${JSON.stringify(geo)})`);
        }
        if (geo.backTop && geo.backTop.visible) {
          assert.equal(rectsOverlap(geo.support, geo.backTop, 6), false, `${vp.name}@y=${scrollY}: Support button must not overlap Back-to-Top (${JSON.stringify(geo)})`);
          if (geo.telemetry) {
            assert.equal(rectsOverlap(geo.backTop, geo.telemetry, 4), false, `${vp.name}@y=${scrollY}: Back-to-Top must not overlap hero telemetry (${JSON.stringify(geo)})`);
          }
        }
      }
    }

    // Verify Support modal opens cleanly on click and closes
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await evalJs(`window.scrollTo(0, 0)`);
    const modalOpened = await evalJs(`(() => {
      document.getElementById('jevexaSupportBtn').click();
      const modal = document.getElementById('supportModal');
      const isOpen = Boolean(modal && !modal.hidden);
      document.getElementById('supportModalClose')?.click();
      return isOpen;
    })()`);
    assert.equal(modalOpened, true, "Clicking Support button must open #supportModal");

    // Verify hero badge "10 AI Tools" visibility & unclipped layout + all 10 cards motion & reduced-motion
    const motionReport = await evalJs(`(() => {
      const heroBadge = document.querySelector('.hero-badge');
      const hbRect = heroBadge ? heroBadge.getBoundingClientRect() : null;
      const cards = Array.from(document.querySelectorAll('.tools-launcher-grid-compact .tool-launcher-card'));
      const normal = cards.map((c) => {
        const after = getComputedStyle(c, '::after');
        const icon = c.querySelector('.tool-card-icon');
        const sheen = c.querySelector('.tool-card-sheen');
        return {
          id: c.dataset.toolId,
          phase: getComputedStyle(c).getPropertyValue('--card-phase').trim(),
          cardAnim: getComputedStyle(c).animationName,
          shimmerAnim: after.animationName,
          sheenAnim: sheen ? getComputedStyle(sheen).animationName : '',
          iconAnim: getComputedStyle(icon).animationName,
          hasCtaArrow: Boolean(c.querySelector('.tool-card-cta i.fa-arrow-right'))
        };
      });
      document.documentElement.classList.add('jevexa-reduce-motion');
      const reduced = cards.map((c) => ({
        cardAnim: getComputedStyle(c).animationName,
        shimmerAnim: getComputedStyle(c, '::after').animationName,
        sheenAnim: getComputedStyle(c.querySelector('.tool-card-sheen')).animationName,
        iconAnim: getComputedStyle(c.querySelector('.tool-card-icon')).animationName
      }));
      document.documentElement.classList.remove('jevexa-reduce-motion');
      return {
        heroBadgeText: heroBadge ? heroBadge.innerText.replace(/\\s+/g, ' ').trim() : '',
        heroBadgeRect: hbRect ? { top: hbRect.top, right: hbRect.right, width: hbRect.width, height: hbRect.height } : null,
        heroTop: document.querySelector('.hero')?.getBoundingClientRect().top ?? 0,
        viewportWidth: window.innerWidth,
        normal,
        reduced
      };
    })()`);

    assert.match(motionReport.heroBadgeText, /10 AI Tools/i);
    assert.match(motionReport.heroBadgeText, /6 Guest Open \+ 4 Free Sign-In/i);
    // Compact within the hero itself; local static-preview notice above
    // the hero (absent live) must not count against hero padding.
    assert.ok(motionReport.heroBadgeRect && motionReport.heroBadgeRect.top - motionReport.heroTop <= 115, `Hero badge offset in hero must remain compact <= 115px (got ${motionReport.heroBadgeRect?.top - motionReport.heroTop})`);
    assert.ok(motionReport.heroBadgeRect.right <= motionReport.viewportWidth, "Hero badge must not clip past viewport");
    assert.equal(motionReport.normal.length, 10);
    const phases = new Set(motionReport.normal.map((x) => x.phase));
    assert.equal(phases.size, 10, "All 10 cards must have distinct staggered --card-phase offsets");
    for (const item of motionReport.normal) {
      assert.match(item.cardAnim, /toolCardEntrance/);
      assert.match(item.cardAnim, /toolCardFloat/);
      assert.match(item.shimmerAnim, /toolCardBorderShimmer/);
      assert.match(item.sheenAnim, /toolCardSheenSweep/);
      assert.match(item.iconAnim, /toolCardIconFloat/);
      assert.equal(item.hasCtaArrow, true, `${item.id} must include arrow icon for hover/focus shift`);
    }
    for (const item of motionReport.reduced) {
      assert.equal(item.cardAnim, "none");
      assert.equal(item.shimmerAnim, "none");
      assert.equal(item.sheenAnim, "none");
      assert.equal(item.iconAnim, "none");
    }
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { browser.kill("SIGKILL"); } catch { /* ignore */ }
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("Test O: Scroll-to-explore indicator sits cleanly below Unified Credit Wallet and hero visual with zero overlap across viewports", async (t) => {
  const stylesCss = await readRepoFile("styles.css");
  const premiumCss = await readRepoFile("premium.css");

  assert.match(stylesCss, /\.scroll-indicator\s*\{[^}]*position:\s*relative;/);
  assert.doesNotMatch(stylesCss, /\.scroll-indicator\s*\{[^}]*position:\s*absolute;/);
  assert.match(premiumCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.scroll-indicator/);
  assert.match(premiumCss, /html\.jevexa-reduce-motion[\s\S]*?\.scroll-indicator/);

  const chromeBin = [
    process.env.CHROME_PATH,
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium"
  ].filter(Boolean).find((p) => fs.existsSync(p));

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
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-scroll-ind-e2e-"));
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
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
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

    const rectsOverlap = (a, b, pad = 2) =>
      !(a.right + pad <= b.left || b.right + pad <= a.left || a.bottom + pad <= b.top || b.bottom + pad <= a.top);

    const viewports = [
      { name: "desktop-1440", width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
      { name: "laptop-1280", width: 1280, height: 720, deviceScaleFactor: 1, mobile: false },
      { name: "tablet-768", width: 768, height: 1024, deviceScaleFactor: 1, mobile: false },
      { name: "mobile-390", width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
    ];

    for (const vp of viewports) {
      await send("Emulation.setDeviceMetricsOverride", vp);
      await send("Page.navigate", { url: `${baseUrl}/` });
      await evalJs(`new Promise((r) => {
        const start = Date.now();
        const poll = () => {
          if (document.readyState === 'complete' && document.querySelector('.hero-stats') && document.getElementById('features')) return r();
          if (Date.now() - start > 8000) return r();
          setTimeout(poll, 40);
        };
        poll();
      })`);
      const hasScrollInd = await evalJs("!!document.querySelector('.scroll-indicator')");
      await evalJs(`(() => {
        document.documentElement.classList.add('jevexa-reduce-motion');
        const stats = document.querySelector('.hero-stats');
        if (stats) stats.scrollIntoView({ behavior: 'instant', block: 'center' });
      })()`);
      await evalJs(`(async () => {
        try { await document.fonts.ready; } catch {}
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      })()`);
      await new Promise((r) => setTimeout(r, 900));

      const geo = await evalJs(`(() => {
        const rect = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const stats = Array.from(document.querySelectorAll('.hero-stats .stat'));
        const si = document.querySelector('.scroll-indicator');
        const wheel = document.querySelector('.scroll-indicator .wheel');
        const reduced = si && wheel ? { si: getComputedStyle(si).animationName, wheel: getComputedStyle(wheel).animationName } : null;
        document.documentElement.classList.remove('jevexa-reduce-motion');
        const active = si && wheel ? { si: getComputedStyle(si).animationName, wheel: getComputedStyle(wheel).animationName } : null;
        return {
          vw: window.innerWidth,
          unifiedWallet: rect(stats[2]),
          heroStats: rect(document.querySelector('.hero-stats')),
          heroVisual: rect(document.querySelector('.hero-visual')),
          telemetry: rect(document.querySelector('.hero-stage-telemetry')),
          scrollInd: rect(si),
          features: rect(document.getElementById('features')),
          reduced,
          active,
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
        };
      })()`);

      assert.equal(geo.overflowX, false, `${vp.name}: zero horizontal overflow`);
      assert.ok(geo.unifiedWallet && geo.heroStats && geo.features, `${vp.name}: hero elements must exist`);
      if (hasScrollInd) {
        assert.ok(geo.scrollInd, `${vp.name}: scroll indicator rect must exist`);
        assert.equal(rectsOverlap(geo.scrollInd, geo.unifiedWallet, 16), false, `${vp.name}: Scroll indicator must not crowd or overlap Unified Credit Wallet (${JSON.stringify(geo)})`);
        assert.equal(rectsOverlap(geo.scrollInd, geo.heroStats, 16), false, `${vp.name}: Scroll indicator must not overlap hero-stats`);
        assert.equal(rectsOverlap(geo.scrollInd, geo.heroVisual, 16), false, `${vp.name}: Scroll indicator must not overlap hero-visual`);
        if (geo.telemetry) {
          assert.equal(rectsOverlap(geo.scrollInd, geo.telemetry, 16), false, `${vp.name}: Scroll indicator must not overlap hero telemetry`);
        }
        assert.ok(geo.scrollInd.top - geo.unifiedWallet.bottom >= 32, `${vp.name}: Scroll indicator must sit >= 32px below Unified Credit Wallet (got ${geo.scrollInd.top - geo.unifiedWallet.bottom}px)`);
        assert.ok(geo.features.top - geo.scrollInd.bottom >= 32, `${vp.name}: Scroll indicator must sit >= 32px above #features (got ${geo.features.top - geo.scrollInd.bottom}px)`);
        assert.equal(geo.reduced.si, "none", `${vp.name}: reduced-motion must disable scrollBounce`);
        assert.equal(geo.reduced.wheel, "none", `${vp.name}: reduced-motion must disable wheelScroll`);
        assert.equal(geo.active.si, "scrollBounce", `${vp.name}: normal motion runs scrollBounce`);
        assert.equal(geo.active.wheel, "wheelScroll", `${vp.name}: normal motion runs wheelScroll`);
      } else {
        assert.equal(rectsOverlap(geo.heroStats, geo.heroVisual, 0), false, `${vp.name}: hero-stats must not overlap hero-visual`);
        assert.ok(geo.features.top - geo.unifiedWallet.bottom >= 32, `${vp.name}: #features must sit >= 32px below Unified Credit Wallet (got ${geo.features.top - geo.unifiedWallet.bottom}px)`);
        assert.equal(geo.scrollInd, null, `${vp.name}: no orphaned scroll indicator should exist when removed`);
      }
    }
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { browser.kill("SIGKILL"); } catch { /* ignore */ }
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
