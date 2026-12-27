import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

const requestId = "00000000-0000-4000-8000-000000000099";
const userId = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";

const baseEnv = {
  GEMINI_API_KEY: "unit-test-gemini",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "unit-test",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function makeChatReq(body, extraHeaders = {}) {
  return new Request("https://jevexa.test/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer unit-token",
      "Idempotency-Key": requestId,
      ...extraHeaders
    },
    body: JSON.stringify(body)
  });
}

test("FinOps: Free plan enforces zero artificial daily credit spend cap when balance is available", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 85 }]);
    if (url.pathname === "/rest/v1/credit_transactions") {
      return Response.json([{ amount: -10 }, { amount: -5 }]);
    }
    if (url.hostname.includes("groq.com") || url.hostname.includes("openrouter.ai")) {
      return Response.json({
        choices: [{ message: { content: "Zero daily cap reply" } }],
        usage: { total_tokens: 40 }
      });
    }
    return Response.json([], { status: 200 });
  };
  try {
    const res = await worker.fetch(makeChatReq({ message: "Hello" }), baseEnv);
    assert.notEqual(res.status, 429);
    const data = await res.json();
    assert.notEqual(data.code, "daily_burn_limit_reached");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("FinOps: Web Search disabled on Free/Lite (403) and capped on Pro (15/day) with +2 surcharge", async () => {
  const originalFetch = globalThis.fetch;
  let geminiPayload = null;

  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "lite", balance: 1000 }]);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json([]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") return Response.json([]);
    return Response.json({}, { status: 404 });
  };

  try {
    const liteRes = await worker.fetch(makeChatReq({ message: "Search news", tier: "lite", webSearch: true }), baseEnv);
    assert.equal(liteRes.status, 403);
    const liteData = await liteRes.json();
    assert.equal(liteData.code, "web_search_tier_required");

    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(input);
      if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
      if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
      if (url.pathname === "/rest/v1/credit_transactions") return Response.json([]);
      if (url.pathname === "/rest/v1/jevexa_service_pricing") return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
      if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
        return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 9997 });
      }
      if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
        assert.equal(JSON.parse(options.body).p_metadata.charged_credits, 3.25);
        return Response.json({ ok: true, charged_credits: 3.25, balance: 9996.75 });
      }
      if (url.hostname === "generativelanguage.googleapis.com") {
        geminiPayload = JSON.parse(options.body);
        return Response.json({
          candidates: [{ groundingMetadata: {webSearchQueries: ["query"], groundingChunks: [{ web: { uri: "https://example.com/live-result", title: "Live result" } }]}, content: { parts: [{ text: "Live search result" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 300, totalTokenCount: 500 }
        });
      }
      return Response.json({}, { status: 200 });
    };

    const proRes = await worker.fetch(makeChatReq({ message: "Search news", tier: "pro", thinkingLevel: "standard", webSearch: true }), baseEnv);
    assert.equal(proRes.status, 200);
    const proData = await proRes.json();
    assert.deepEqual(geminiPayload?.tools, [{ googleSearch: {} }]);
    assert.equal(proData.webSearch, true);
    assert.equal(proData.webSearchSurcharge, 2);
    assert.equal(proData.modelMultiplier, 2.5);
    assert.equal(proData.thinkingTokens, 300);
    assert.equal(proData.creditsCharged, 3.25);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("FinOps: Jevexa Max 5.0x multiplier & Maximum locked below Ultra, High allowed on Max", async () => {
  const originalFetch = globalThis.fetch;
  let capturedModel = "";
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    return Response.json({});
  };
  try {
    // r69: Pro plan unlocks Jevexa Max tier, but Maximum reasoning stays
    // Ultra-only; a forged Jevexa Ultra tier from Pro is still rejected.
    const blockedRes = await worker.fetch(makeChatReq({ message: "Deep reasoning", tier: "max", thinkingLevel: "max" }, { "Idempotency-Key": "00000000-0000-4000-8000-000000000097" }), baseEnv);
    assert.equal(blockedRes.status, 403);
    const blockedData = await blockedRes.json();
    assert.equal(blockedData.code, "thinking_level_required");
    const forgedRes = await worker.fetch(makeChatReq({ message: "Deep reasoning", tier: "ultra", thinkingLevel: "high" }, { "Idempotency-Key": "00000000-0000-4000-8000-000000000098" }), baseEnv);
    assert.equal(forgedRes.status, 403);
    assert.equal((await forgedRes.json()).code, "tier_required");

    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(input);
      if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
      if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "max", balance: 8000 }]);
      if (url.pathname === "/rest/v1/jevexa_service_pricing") return Response.json([{ fixed_credits: 18, enabled: true, integration_status: "available" }]);
      if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
        return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 21982 });
      }
      if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
        assert.equal(JSON.parse(options.body).p_metadata.charged_credits, 5);
        return Response.json({ ok: true, charged_credits: 5, balance: 21992 });
      }
      if (url.hostname === "generativelanguage.googleapis.com") {
        capturedModel = url.pathname;
        return Response.json({
          candidates: [{ content: { parts: [{ text: "Flagship answer" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 250, thoughtsTokenCount: 500, totalTokenCount: 1000 }
        });
      }
      return Response.json({});
    };

    const maxRes = await worker.fetch(makeChatReq({ message: "Deep reasoning", tier: "max", thinkingLevel: "high" }, { "Idempotency-Key": "00000000-0000-4000-8000-000000000096" }), baseEnv);
    assert.equal(maxRes.status, 200);
    const maxData = await maxRes.json();
    assert.match(capturedModel, /gemini-4-carbon/);
    assert.equal(maxData.modelMultiplier, 5.0);
    assert.equal(maxData.thinkingTokens, 500);
    assert.equal(maxData.creditsCharged, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Hardening & Keepalive: /api/health runs Supabase LIMIT 1 query & /api/billing/request-activation succeeds", async () => {
  const originalFetch = globalThis.fetch;
  let healthQueryUrl = "";
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      healthQueryUrl = url.search;
      return Response.json([{ service_key: "ai_chat" }]);
    }
    if (url.pathname === "/rest/v1/contact_messages") {
      return Response.json([{ id: "1" }], { status: 201 });
    }
    return Response.json([]);
  };

  try {
    const healthRes = await worker.fetch(new Request("https://jevexaai.com/api/health"), baseEnv);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.status, "ok");
    assert.deepEqual(Object.keys(healthJson).sort(), ["ok", "status", "time"]);
    assert.match(healthQueryUrl, /limit=1/i);

    // Paused by default unless JEVEXA_PAYMENTS_ACTIVE="true"
    const pausedActRes = await worker.fetch(new Request("https://jevexaai.com/api/billing/request-activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "founder@example.com", plan: "pro", cycle: "monthly" })
    }), baseEnv);
    assert.equal(pausedActRes.status, 503);
    const pausedJson = await pausedActRes.json();
    assert.equal(pausedJson.paused, true);

    const actRes = await worker.fetch(new Request("https://jevexaai.com/api/billing/request-activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "founder@example.com", plan: "pro", cycle: "monthly" })
    }), { ...baseEnv, JEVEXA_PAYMENTS_ACTIVE: "true" });
    assert.equal(actRes.status, 201);
    const actJson = await actRes.json();
    assert.equal(actJson.ok, true);
    assert.equal(actJson.amountUsd, 15);
    assert.equal(actJson.credits, 3500);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SEO & Trust Cleanup: zero href=# links, zero dev leaks, demo labels present, standalone pages & SSR tool routes", async () => {
  for (const file of ["../index.html", "../about.html", "../contact.html", "../privacy-policy.html", "../terms.html", "../refund-policy.html", "../pricing.html"]) {
    const html = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(html, /href=["']#["']/, `${file} must have zero dead href="#" links`);
  }

  const indexHtml = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const scriptJs = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const pricingHtml = await readFile(new URL("../pricing.html", import.meta.url), "utf8");
  const refundHtml = await readFile(new URL("../refund-policy.html", import.meta.url), "utf8");
  const sitemapXml = await readFile(new URL("../sitemap.xml", import.meta.url), "utf8");

  const combined = `${indexHtml}\n${scriptJs}`;
  assert.doesNotMatch(combined, /Production behavior must be verified against the live database/);
  assert.doesNotMatch(combined, /Email confirmation may be required by the configured Supabase project/);
  assert.doesNotMatch(combined, /missing its environment-specific public Supabase configuration/);
  assert.doesNotMatch(combined, /Response Time:\s*Not guaranteed|Not guaranteed|24\/7 VIP Concierge|Reply in 2–4 hrs/);

  assert.match(indexHtml, /id="ocrDemoBanner"[\s\S]*?SAMPLE DATA/);
  assert.match(indexHtml, /id="analyticsDemoBanner"[\s\S]*?DEMO PREVIEW/);
  assert.match(indexHtml, /id="teamDemoBanner"[\s\S]*?SAMPLE DATA/);
  assert.match(indexHtml, /Email Support: Response within 24 hours \(Mon–Sat\)/);
  assert.match(pricingHtml, /1,000/);
  assert.match(pricingHtml, /3,500/);
  assert.match(pricingHtml, /7,500/);
  assert.match(pricingHtml, /15,000/);
  assert.match(refundHtml, /7-day|7 Days/i);
  assert.match(refundHtml, /10%/);

  for (const slug of [
    "/pricing", "/refund-policy",
    "/tools/ai-chatbot", "/tools/content-generator", "/tools/ocr-extractor",
    "/tools/social-media-assistant", "/tools/business-analytics", "/tools/team-admin",
    "/tools/workflow-automation", "/tools/data-management", "/tools/mini-crm", "/tools/outreach-generator"
  ]) {
    assert.ok(sitemapXml.includes(`https://jevexaai.com${slug}`), `sitemap.xml must include ${slug}`);
  }

  const mockAssetsEnv = {
    ASSETS: {
      fetch: async () => new Response(indexHtml, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } })
    }
  };
  const seoRes = await worker.fetch(new Request("https://jevexaai.com/tools/ocr-extractor"), mockAssetsEnv);
  const seoHtml = await seoRes.text();
  assert.match(seoHtml, /<title>Invoice OCR Extractor \| JEVEXA<\/title>/);
  assert.match(seoHtml, /<link rel="canonical" href="https:\/\/jevexaai\.com\/tools\/ocr-extractor">/);
});

test("Jevexa AI Branding & Web Search UX: zero raw model names, aligned 5-tier pricing, and interactive Web Search toggle", async () => {
  const frontendFiles = [
    "../index.html",
    "../pricing.html",
    "../about.html",
    "../privacy-policy.html",
    "../terms.html",
    "../refund-policy.html",
    "../contact.html",
    "../credits.js",
    "../script.js",
    "../support.js"
  ];
  const rawModelPattern = /gemini-|llama-|argon|carbon|flash-lite|Economy Tier|Standard Tier|Flagship Reasoning|Ultra Flagship|Max 15\/day/i;
  for (const file of frontendFiles) {
    const content = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(content, rawModelPattern, `${file} must not expose raw model IDs or legacy engine labels`);
  }

  const indexHtml = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const pricingHtml = await readFile(new URL("../pricing.html", import.meta.url), "utf8");
  const creditsJs = await readFile(new URL("../credits.js", import.meta.url), "utf8");
  const stylesCss = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const scriptJs = await readFile(new URL("../script.js", import.meta.url), "utf8");

  // 5 tiers & exact credit allocations on both index.html and pricing.html
  for (const html of [indexHtml, pricingHtml]) {
    assert.match(html, /100/);
    assert.match(html, /1,000/);
    assert.match(html, /3,500/);
    assert.match(html, /7,500/);
    assert.match(html, /15,000/);
    assert.match(html, /20%/);
    assert.match(html, /Jevexa Core/);
    assert.match(html, /Jevexa Pro/);
    assert.match(html, /Jevexa Max \(5\.0x\)/);
  }

  // Four-engine selector: Jevexa Max 5.0x (Pro+) vs Jevexa Ultra 8.0x (Max+)
  assert.match(indexHtml, /data-value="max"[^>]*data-label="Max 5\.0x"/);
  assert.match(indexHtml, /data-value="ultra"[^>]*data-label="Ultra 8\.0x"/);

  // Interactive Web Search toggle wiring, clean label, lock/active pill, composer dock, and upgrade modal gating
  assert.match(indexHtml, /id="chatWebSearchBtn"[^>]*aria-pressed="false"[^>]*aria-disabled="true"[^>]*data-locked="true"/); // Batch C: locked state is truthful
  assert.match(indexHtml, /class="chat-web-search-label">Web Search<\/span>/);
  assert.doesNotMatch(indexHtml, /class="chat-web-search-label">Web Search \(\+\d+ c[r]\)<\/span>/);
  assert.match(indexHtml, /class="chat-composer-dock"/);
  assert.match(indexHtml, /id="chatComposerWebBadge"/);
  assert.match(creditsJs, /function isWebSearchAllowed\(\)/);
  assert.match(creditsJs, /function syncWebSearchUI\(\)/);
  assert.match(creditsJs, /labelEl\.textContent = 'Web Search';/);
  assert.match(creditsJs, /pillEl\.textContent = 'Live';/);
  assert.match(creditsJs, /saveWebSearchPref/);
  assert.match(creditsJs, /chat-web-grounded-badge/);
  assert.match(creditsJs, /msg-bot-col/);
  assert.match(creditsJs, /window\.JEVEXA_SHOW_UPGRADE_MODAL\('Pro', 'Live Web Search', btn\)/);
  assert.match(scriptJs, /\/web\\s\*search\/i\.test\(feature/);

  // CSS specificity fix, unified composer dock, ghost actions, & dropdown layering
  assert.doesNotMatch(stylesCss, /\.chat-tier-controls button\s*\{/);
  assert.match(stylesCss, /\.chat-composer-dock\s*\{/);
  assert.match(stylesCss, /\.chat-tier-controls \.chat-web-search-btn/);
  assert.match(stylesCss, /\.chat-tier-controls \.chat-web-search-btn\[aria-pressed="true"\]/);
  assert.match(stylesCss, /\.chat-select-menu\s*\{[^}]*z-index:\s*100005;/);
});

test("Audit Fix 1: Web Search & extraCredits ledger sync (extended RPC and 3-arg RPC fallback)", async () => {
  const originalFetch = globalThis.fetch;

  // Case A: Extended 5-arg jevexa_credit_settle RPC handles extra_credits and metadata atomically
  let capturedSettleArgs = null;
  let extraLedgerPosted = false;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    if (url.pathname === "/rest/v1/credit_transactions" && (!options.method || options.method === "GET")) {
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/credit_transactions" && options.method === "POST") {
      extraLedgerPosted = true;
      return Response.json([{}], { status: 201 });
    }
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 9997 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      capturedSettleArgs = JSON.parse(options.body);
      return Response.json({
        ok: true,
        duplicate: false,
        charged_credits: 3.25, balance: 9996.75
      });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return Response.json({
        candidates: [{ groundingMetadata: {webSearchQueries: ["query"], groundingChunks: [{ web: { uri: "https://example.com/live-result", title: "Live result" } }]}, content: { parts: [{ text: "Grounded answer" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 250, totalTokenCount: 500 }
      });
    }
    return Response.json({});
  };

  try {
    const res = await worker.fetch(makeChatReq({ message: "Latest news", tier: "pro", webSearch: true }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.creditsCharged, 3.25);
    assert.equal(data.creditsRemaining, 9996.75);
    assert.equal(data.webSearch, true);
    assert.equal(capturedSettleArgs.p_metadata.charged_credits, 3.25);
    assert.equal(capturedSettleArgs.p_metadata?.web_search, true);
    assert.equal(capturedSettleArgs.p_metadata?.web_search_surcharge, 2);
    assert.equal(extraLedgerPosted, false, "Extended RPC already writes unified ledger row");
  } finally {
    globalThis.fetch = originalFetch;
  }

  // A legacy RPC cannot settle a surcharge atomically. Retain the hold for review.
  let postedLedgerBody = null;
  let settleAttempts = 0;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    if (url.pathname === "/rest/v1/credit_transactions" && (!options.method || options.method === "GET")) {
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/credit_transactions" && options.method === "POST") {
      postedLedgerBody = JSON.parse(options.body);
      return Response.json([postedLedgerBody], { status: 201 });
    }
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 9997 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      settleAttempts++;
      const args = JSON.parse(options.body);
      if ("p_extra_credits" in args || "p_metadata" in args) {
        return Response.json({ code: "PGRST202", message: "Could not find the function" }, { status: 404 });
      }
      return Response.json({ ok: true, duplicate: false, charged_credits: 3, balance: 9997 });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return Response.json({
        candidates: [{ groundingMetadata: {webSearchQueries: ["query"], groundingChunks: [{ web: { uri: "https://example.com/live-result", title: "Live result" } }]}, content: { parts: [{ text: "Grounded answer" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 400, totalTokenCount: 800 }
      });
    }
    return Response.json({});
  };

  try {
    const res = await worker.fetch(makeChatReq({ message: "Latest news", tier: "pro", webSearch: true }), baseEnv);
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.unconfirmedSettlement, true);
    assert.equal(settleAttempts, 1);
    assert.equal(postedLedgerBody, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Audit Fix 2: Grounded Search Surcharge Guard skips +2 surcharge & web_search flag on retry-strip or Groq/OpenRouter failover", async () => {
  const originalFetch = globalThis.fetch;

  // Scenario 1: Gemini 400 strips googleSearch tool on retry -> ungrounded -> no +2 surcharge
  let geminiCallCount = 0;
  let retrySettleArgs = null;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    if (url.pathname === "/rest/v1/credit_transactions" && (!options.method || options.method === "GET")) {
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 9997 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      retrySettleArgs = JSON.parse(options.body);
      return Response.json({
        ok: true,
        duplicate: false,
        charged_credits: 0.5, balance: 9999.5
      });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      geminiCallCount++;
      const reqBody = JSON.parse(options.body);
      if (geminiCallCount === 1 && reqBody.tools) {
        return Response.json({ error: { message: "googleSearch tool grounding unsupported" } }, { status: 400 });
      }
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Ungrounded retry answer" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100, totalTokenCount: 200 }
      });
    }
    return Response.json({});
  };

  try {
    const res = await worker.fetch(makeChatReq({ message: "Search stripped", tier: "pro", webSearch: true }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(geminiCallCount, 2);
    assert.equal(data.webSearch, false);
    assert.equal(data.webSearchSurcharge, 0);
    assert.equal(data.creditsCharged, 0.5);
    assert.equal(retrySettleArgs.p_metadata.web_search_surcharge, 0);
    assert.equal(retrySettleArgs.p_metadata.web_search, false);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Scenario 2: Gemini fails -> falls back to Groq -> ungrounded -> no +2 surcharge
  let groqSettleArgs = null;
  const multiEnv = { ...baseEnv, GROQ_API_KEY: "unit-groq" };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    if (url.pathname === "/rest/v1/credit_transactions" && (!options.method || options.method === "GET")) {
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 9997 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      groqSettleArgs = JSON.parse(options.body);
      return Response.json({
        ok: true,
        duplicate: false,
        charged_credits: 0.5, balance: 9999.5
      });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return Response.json({ error: { message: "Upstream unavailable" } }, { status: 503 });
    }
    if (url.hostname === "api.groq.com") {
      return Response.json({
        choices: [{ message: { content: "Groq failover answer" } }],
        usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 }
      });
    }
    return Response.json({});
  };

  try {
    const res = await worker.fetch(makeChatReq({ message: "Search failover", tier: "pro", webSearch: true }), multiEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.providerUsed, "Groq");
    assert.equal(data.webSearch, false);
    assert.equal(data.webSearchSurcharge, 0);
    assert.equal(data.creditsCharged, 0.5);
    assert.equal(groqSettleArgs.p_metadata.web_search_surcharge, 0);
    assert.equal(groqSettleArgs.p_metadata.web_search, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Audit Fixes 3 & 4: billing_orders ultra constraint, chat_tiers weights (1/3/18/18), and legacy pricing/multiplier cleanup", async () => {
  const masterSql = await readFile(new URL("../supabase/complete_credit_and_saas_schema.sql", import.meta.url), "utf8");
  const creditSql = await readFile(new URL("../supabase/credit_system_migration.sql", import.meta.url), "utf8");
  const safepaySql = await readFile(new URL("../supabase/safepay_billing_migration.sql", import.meta.url), "utf8");
  const saasSql = await readFile(new URL("../supabase/jevexa_saas_setup.sql", import.meta.url), "utf8");
  const tiersSql = await readFile(new URL("../supabase/chat_tiers_migration.sql", import.meta.url), "utf8");
  const cleanupSql = await readFile(new URL("../supabase/monetization_ledger_cleanup_migration.sql", import.meta.url), "utf8");
  const creditsJs = await readFile(new URL("../credits.js", import.meta.url), "utf8");
  const aboutHtml = await readFile(new URL("../about.html", import.meta.url), "utf8");

  // billing_orders.plan includes 'ultra' across all SQL schemas/migrations
  for (const sql of [masterSql, creditSql, safepaySql, saasSql, cleanupSql]) {
    assert.match(sql, /'starter'\s*,\s*'pro'\s*,\s*'business'\s*,\s*'ultra'/i);
  }

  // chat_tiers_migration.sql aligns with production weights 1, 3, 18, 18
  assert.match(tiersSql, /\('ai_chat',\s*'AI Chat — Lite',\s*'available',\s*1,\s*null,\s*true\)/);
  assert.match(tiersSql, /\('ai_chat_pro',\s*'AI Chat — Pro',\s*'available',\s*3,\s*null,\s*true\)/);
  assert.match(tiersSql, /\('ai_chat_max',\s*'AI Chat — Max',\s*'available',\s*18,\s*null,\s*true\)/);
  assert.match(tiersSql, /\('ai_chat_ultra',\s*'AI Chat — Ultra',\s*'available',\s*18,\s*null,\s*true\)/);

  // complete_credit_and_saas_schema.sql and cleanup SQL retire legacy disabled keys
  for (const key of ["document_ai", "social_media", "analytics", "user_admin"]) {
    assert.match(masterSql, new RegExp(`'${key}'`));
    assert.match(cleanupSql, new RegExp(`'${key}'`));
  }

  // /api/credits/pricing filters out legacy retired rows
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([
        { service_key: "ai_chat", display_name: "AI Chat — Lite", integration_status: "available", fixed_credits: 1, credits_per_1000_tokens: null, enabled: true },
        { service_key: "ai_chat_pro", display_name: "AI Chat — Pro", integration_status: "available", fixed_credits: 3, credits_per_1000_tokens: null, enabled: true },
        { service_key: "document_ai", display_name: "Document AI & OCR", integration_status: "unavailable", fixed_credits: null, credits_per_1000_tokens: null, enabled: false },
        { service_key: "social_media", display_name: "Social Media Assistant", integration_status: "unavailable", fixed_credits: null, credits_per_1000_tokens: null, enabled: false },
        { service_key: "analytics", display_name: "Business Analytics", integration_status: "unavailable", fixed_credits: null, credits_per_1000_tokens: null, enabled: false },
        { service_key: "user_admin", display_name: "User & Admin Management", integration_status: "unavailable", fixed_credits: null, credits_per_1000_tokens: null, enabled: false }
      ]);
    }
    return Response.json([]);
  };
  try {
    const pricingRes = await worker.fetch(new Request("https://jevexa.test/api/credits/pricing", {
      method: "GET",
      headers: { Authorization: "Bearer unit-token" }
    }), baseEnv);
    assert.equal(pricingRes.status, 200);
    const pricingData = await pricingRes.json();
    assert.deepEqual(pricingData.services.map(s => s.service_key), ["ai_chat", "ai_chat_pro"]);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // credits.js and about.html show accurate 1.0x / 2.5x / 8.0x multipliers
  assert.doesNotMatch(creditsJs, /Unavailable — provider integration not connected/);
  assert.doesNotMatch(creditsJs, /credit baseline \(1 c[r] \/ 500\s+tokens\)/);
  assert.match(creditsJs, /JEVEXA_CREDIT_POLICY/);
  assert.match(aboutHtml, /1\.0x.*2\.5x.*8\.0x/);
  assert.doesNotMatch(aboutHtml, /\(1 credit per 500\s+tokens\)/);
});
