import { settledUsage, verification, guestGuard } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(rootDir, rel), "utf8");
const baseEnv = {
  GROQ_API_KEY: "unit-groq",
  GEMINI_API_KEY: "unit-gemini",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

test("Round3 cache: versioned assets and revalidating JS/CSS/sitemap", async () => {
  const index = await read("index.html");
  const modules = await read("script.js");
  const refs = [...(index + modules).matchAll(/\/assets\/(?:js\/[\w.-]+\.min\.js|bundle\.min\.css)([^"']*)/g)];
  assert.ok(refs.length >= 10);
  for (const [, suffix] of refs) assert.match(suffix, /^\?v=/);
  const headers = await read("_headers");
  assert.match(headers, /\/assets\/\*[\s\S]*?max-age=3600, must-revalidate/);
  assert.doesNotMatch(headers, /\/assets\/\*[\s\S]*?max-age=2592000/);

  const env = { ...baseEnv, ASSETS: { fetch: async () => new Response("asset", { status: 200 }) } };
  for (const p of ["/assets/js/content.min.js", "/assets/bundle.min.css"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${p}`), env);
    assert.match(res.headers.get("Cache-Control") || "", /max-age=0, must-revalidate/, p);
  }
  // r98j: robots/sitemap cache publicly for an hour.
  for (const p of ["/sitemap.xml", "/robots.txt"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${p}`), env);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=3600, must-revalidate", p);
  }
  const logo = await worker.fetch(new Request("https://jevexaai.com/assets/logo.svg"), env);
  assert.match(logo.headers.get("Cache-Control") || "", /max-age=3600, must-revalidate/); // r98 aligned brand-icon cache
});

test("Round3 content: guest output strips raw ** marks, facts preserved", async () => {
  const originalFetch = globalThis.fetch;
  const guard = guestGuard();
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    const guarded = guard(url, options);
    if (guarded) return guarded;
    if (url.hostname === "api.groq.com") {
      return Response.json({
        choices: [{ message: { content: "**Announcement – Noor Bakery, Multan**\n**20 December 2026**\n**25% off sourdough**" } }],
        usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 }
      });
    }
    return Response.json({}, { status: 500 });
  };
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/guest/content", {
      method: "POST",
      headers: { "cf-turnstile-response": "token-content", "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.201" },
      body: JSON.stringify({ topic: "Noor Bakery Multan 20 December 2026 25% off sourdough", type: "social", tone: "friendly", length: "short" })
    }), { ...baseEnv, ...verification });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.doesNotMatch(data.content, /\*\*/);
    assert.match(data.content, /Noor Bakery, Multan/);
    assert.match(data.content, /20 December 2026/);
    assert.match(data.content, /25% off sourdough/);
    assert.equal(data.triesUsed, 1);
    assert.equal(data.remainingTries, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test("Round3 guest counter: same IP cannot reset tries by clearing storage", async () => {
  const originalFetch = globalThis.fetch;
  const guard = guestGuard();
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    const guarded = guard(url, options);
    if (guarded) return guarded;
    if (url.hostname === "api.groq.com") {
      return Response.json({
        choices: [{ message: { content: "Guest preview response" } }],
        usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 }
      });
    }
    return Response.json({}, { status: 500 });
  };
  const ip = { "cf-turnstile-response": "token", "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.202" };
  try {
    const first = await worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
      method: "POST", headers: ip, body: JSON.stringify({ message: "Try 1" })
    }), { ...baseEnv, ...verification });
    assert.equal((await first.json()).triesUsed, 1);
    // r150: a signed HttpOnly device cookie is issued on success; it is
    // an allowance key only, and clearing it must not reset the IP count.
    const setCookie = first.headers.get("Set-Cookie") || "";
    assert.match(setCookie, /jevexa_guest_device=v1\.[0-9a-f-]{36}\.[0-9a-f]{64}/);
    assert.match(setCookie, /HttpOnly/);
    const cookie = setCookie.split(";")[0];
    const second = await worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
      method: "POST", headers: { ...ip, Cookie: cookie }, body: JSON.stringify({ message: "Try 2" })
    }), { ...baseEnv, ...verification });
    assert.equal((await second.json()).triesUsed, 2);
    // A new browser on this IP uses the same server quota.
    const fresh = await worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
      method: "POST", headers: ip, body: JSON.stringify({ message: "Fresh browser" })
    }), { ...baseEnv, ...verification });
    const freshData = await fresh.json();
    assert.equal(freshData.triesUsed, 3);
    assert.equal(freshData.remainingTries, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("Round3 OCR: exact single-line audit input extracts vendor and items", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (url.pathname === "/rest/v1/credit_transactions" || url.pathname === "/rest/v1/credit_reservations") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1000, balance: 99 });
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") return Response.json({ok: true, balance: 100});
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options);
    return Response.json({});
  };
  try {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit", "CF-Connecting-IP": "198.51.100.203" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000301",
        documentText: "Noor Bakery Invoice INV-99 Date: 2026-12-20 Items: Sourdough loaf Qty 2 x 500 = 1000, Croissant Qty 4 x 250 = 1000 Grand Total: 2000",
        documentType: "auto", currency: "USD"
      })
    }), baseEnv);
    assert.equal(res.status, 200);
    const ext = (await res.json()).data;
    assert.equal(ext.vendor_name, "Noor Bakery");
    assert.equal(ext.invoice_number, "INV-99");
    assert.equal(ext.date, "2026-12-20");
    assert.equal(ext.total_amount, 2000);
    assert.equal(ext.subtotal, null);
    assert.equal(ext.tax_amount, null);
    assert.equal(ext.line_items.length, 2);
    assert.match(ext.line_items[0].description, /Sourdough loaf/i);
    assert.equal(ext.line_items[0].quantity, 2);
    assert.equal(ext.line_items[0].unit_price, 500);
    assert.equal(ext.line_items[0].total, 1000);
    assert.match(ext.line_items[1].description, /Croissant/i);
    assert.equal(ext.line_items[1].quantity, 4);
    assert.equal(ext.line_items[1].unit_price, 250);
  } finally { globalThis.fetch = originalFetch; }
});

test("Round3 social/analytics/chat source and built-asset markers", async () => {
  const [social, analytics, credits, styles, socialMin, analyticsMin, ocrMin, scriptMin] = await Promise.all([
    read("social-copy.mjs"), read("analytics.js"), read("credits.js"), read("styles.css"),
    read("assets/js/social.min.js"), read("assets/js/analytics.min.js"),
    read("assets/js/ocr.min.js"), read("assets/js/script.min.js")
  ]);
  // Social: months/offering/off are stopwords, singles before pairs, one full-topic hook.
  assert.match(social, /'offering', 'offer', 'offers', 'off'/);
  assert.match(social, /'january', 'february'/);
  assert.ok(social.indexOf("Single meaningful nouns first") < social.indexOf("Adjacent meaningful pairs only"));
  assert.match(socialMin, /offering/);
  // Analytics: manual MoM unknown, no synthetic manual history, hidden trap fixed.
  assert.match(analytics, /const growth = null;/);
  assert.match(analytics, /no prior-month input/);
  assert.match(analytics, /isManualMode/);
  assert.match(analyticsMin, /no prior-month input/);
  assert.match(styles, /\.demo-preview-banner\[hidden\], \.analytics-table-notice\[hidden\] \{ display: none !important; \}/);
  // Chat guest fact, never unlimited.
  assert.match(credits, /Guest preview is limited to 3 free AI Chat tries/);
  assert.doesNotMatch(credits, /unlimited guest tries/i);
  // OCR qty fallback present in built asset.
  assert.match(ocrMin, /Items/);
  // Homepage promise removed everywhere.
  assert.doesNotMatch(scriptMin, /1–2 days/);
});

test("Round3 homepage wording, sitemap blog routes", async () => {
  const [index, script, sitemap] = await Promise.all([read("index.html"), read("script.js"), read("sitemap.xml")]);
  assert.doesNotMatch(index + script, /1–2 days/);
  // V16 hero: guest CTA primary, 100 welcome credits kept below hero.
  assert.match(index, /Try 6 Free Tools — No Sign-up/);
  assert.match(index, /100 welcome credits/);
  assert.doesNotMatch(index, /Launch Free Workspace/);
  const blogLocs = [...sitemap.matchAll(/<loc>https:\/\/jevexaai\.com\/blog\/[^<]+<\/loc>/g)];
  assert.equal(blogLocs.length, 11);
  const env = { ...baseEnv, ASSETS: { fetch: async () => new Response("<html><head><title>Guide</title></head><body>ok</body></html>", { status: 200, headers: { "Content-Type": "text/html" } }) } };
  for (const slug of ["pakistan-csv-data-cleanup-phone-dates", "understanding-jevexa-credits", "fact-preserving-content-generation-workflow"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com/blog/${slug}`), env);
    assert.equal(res.status, 200, slug);
  }
});
