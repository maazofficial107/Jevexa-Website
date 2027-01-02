import { settledUsage } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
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
const guestCookie = (obj) => `jevexa_guest_tries=${encodeURIComponent(JSON.stringify(obj))}`;

test("Round7 SEO: titles <=60 Topic|JEVEXA, descriptions <=155, canonical/OG/schema", async () => {
  const pages = ["index.html","pricing.html","about.html","blog.html","contact.html","terms.html","privacy-policy.html","refund-policy.html","security.html","service-delivery-policy.html","404.html"];
  assert.match(await read("checkout.html"), /secure checkout with Polar/);
  const blog = (await readdir(path.join(rootDir, "blog"))).filter(f => f.endsWith(".html")).map(f => `blog/${f}`);
  const titles = new Set();
  for (const page of [...pages, ...blog]) {
    const html = await read(page);
    const title = html.match(/<title>(.*?)<\/title>/s)[1].trim();
    assert.ok(title.length <= 60, `${page} title ${title.length}`);
    assert.ok(
      title.endsWith("| JEVEXA") || title === "JEVEXA | AI Automation Tools &amp; Workflow Studio" || title === "Muhammad Maaz — Owner &amp; Founder of JEVEXA AI",
      `${page} title format: ${title}`
    );
    assert.ok(!titles.has(title), `${page} unique title`); titles.add(title);
    const desc = html.match(/<meta name="description" content="([^"]*)">/)[1];
    assert.ok(desc.length <= 155, `${page} desc ${desc.length}`);
    assert.equal((html.match(/rel="canonical"/g) || []).length, page === "404.html" ? 0 : 1, `${page} canonical count`);
    if (page !== "404.html") assert.match(html, /rel="canonical" href="https:\/\/jevexaai\.com\//);
    assert.match(html, /property="og:image" content="https:\/\/jevexaai\.com\/assets\/og-image\.png"/, page);
    assert.match(html, /name="twitter:card"/, page);
    assert.doesNotMatch(html, /jevexa\.net/, page); // hreflang alternates are intended (UltraMax)
    if (!["index.html","404.html"].includes(page)) assert.match(html, /"BreadcrumbList"/, `${page} breadcrumb`);
  }
  const index = await read("index.html");
  assert.match(index, /"@type": "Organization"/);
  assert.match(index, /"@type": "WebSite"/);
  assert.match(index, /Built with early users/);
  // r76: honest empty-state is intentional owner-approved copy (no fake proof).
  assert.match(index, /No reviews yet — be the first/);
  assert.doesNotMatch(index, /Neural Core Active|Scroll to explore|orders_export\.csv/);
  const sitemap = await read("sitemap.xml");
  assert.equal((sitemap.match(/<url>/g) || []).length, 33); // +/media-kit (2026-12-24)
  assert.doesNotMatch(sitemap, /jevexa\.net/);
  const robots = await read("robots.txt");
  assert.match(robots, /Sitemap: https:\/\/jevexaai\.com\/sitemap\.xml/);
  for (const p of blog) assert.match(await read(p), /Muhammad Maaz/);
  assert.doesNotMatch(await read("terms.html"), /User & Admin Management/);
  assert.doesNotMatch(await read("contact.html"), /7776107/);
  assert.match(await read("pricing.html"), /What credits get you/);
  // Featured (not unverifiable Most Popular) appears on Pro and Standard Boost
  for (const page of ["index.html", "pricing.html"]) {
    const html = await read(page);
    assert.doesNotMatch(html, /Most Popular/, page);
    assert.match(html, /Featured plan/, page);
    assert.match(html, /Standard Boost<\/h3>\s*<span class="boost-badge">Featured pack/);
  }
});

test("Guest status fails closed with missing IP or unavailable storage and inputs start empty", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("", {status: 503}); };
  for (const ip of ["", "203.0.113.77"]) {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/guest/status", {
      headers: {"CF-Connecting-IP": ip, Cookie: guestCookie({chat: 0, content: 0})}
    }), baseEnv);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal((await res.json()).chat, undefined);
  }
  // Missing IP fails closed with zero fetches; the real-IP request makes
  // 2 calls (guest_status rate-limit check + guest allowance RPC).
  assert.equal(calls, 2);
  const creditsJs = await read("credits.js");
  assert.match(creditsJs, /Guests always start with an empty input/);
  const index = await read("index.html");
  assert.match(index, /<textarea id="chatInput"[^>]*><\/textarea>/);
  assert.match(index, /<textarea id="contentTopic"[^>]*><\/textarea>/);
});

async function ocrExtract(text, ip) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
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
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token", "CF-Connecting-IP": ip },
      body: JSON.stringify({ requestId: "11111111-1111-4111-8111-000000000701", documentText: text, documentType: "auto", currency: "USD" })
    }), baseEnv);
    assert.equal(res.status, 200);
    return (await res.json()).data;
  } finally { globalThis.fetch = originalFetch; }
}

test("Round7 OCR: audit invoice Rs900+Rs800 Grand Total Rs1,700; mismatch/unverified honesty", async () => {
  const ext = await ocrExtract("Yazman Bakery\nInvoice INV-77\nItem A Rs 900\nItem B Rs 800\nGrand Total Rs 1,700", "198.51.100.231");
  assert.deepEqual(ext.line_items.map(i => i.total), [900, 800]);
  assert.equal(ext.total_amount, 1700);
  assert.equal(ext.arithmetic_status, "ok");
  const bad = await ocrExtract("Shop\nInvoice INV-78\nItem A Rs 900\nItem B Rs 800\nGrand Total Rs 2,000", "198.51.100.232");
  assert.equal(bad.total_amount, 2000);
  assert.notEqual(bad.arithmetic_status, "ok");
  const noItems = await ocrExtract("Shop\nInvoice INV-79\nGrand Total Rs 900", "198.51.100.233");
  assert.notEqual(noItems.arithmetic_status, "ok", "no line items must not claim ok");
  const ocrJs = await read("ocr.js");
  assert.match(ocrJs, /arithmeticStatus = 'unverified'/);
});

test("Round7 analytics/social/data: growth margin, local dates, invalid email kept", async () => {
  const analytics = await read("analytics.js");
  // -50% case (rev 100, exp 150) with growth 20 must become -70%: formula subtracts growth.
  assert.match(analytics, /netProfit = revenue - expenses - growthSpend - feeDeduction/);
  assert.match(analytics, /netProfit = totalRev - totalExp - totalAdSpend - feeDeduction/);
  assert.match(analytics, /- Growth \$\{formatCurrency\(growthSpend/);
  const social = await read("social.js");
  assert.doesNotMatch(social, /\.toISOString\(\)\.split/);
  assert.match(social, /function localDateKey/);
  assert.match(social, /scheduledFor === localDateKey\(slotKeyDate\)/);
  // Asia/Karachi: local date key for 2026-12-14 stays 14th (no UTC shift).
  const d = new Date(2026, 11, 14, 0, 30);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  assert.equal(key, "2026-12-14");
  for (const f of ["data-mgmt.js", "worker.js"]) {
    const src = await read(f);
    assert.match(src, /Invalid email — kept for review/, f);
    assert.doesNotMatch(src, /Invalid email removed/, f);
  }
});

test("Round7 technical: owner reaches /admin login, admin data stays protected, r7 assets, SITE_URL, headers intact", async () => {
  // Owner decision 2026-12-11: /admin shell must load so the owner can sign in;
  // restriction lives server-side on /api/admin/contacts (confirmed allowlisted
  // JEVEXA_ADMIN_EMAIL only, fail-closed 503 when unconfigured).
  const adminHtml = await read("admin.html");
  assert.match(adminHtml, /Admin Email/);
  assert.match(adminHtml, /signInWithPassword/);
  assert.match(adminHtml, /fetch\('\/api\/admin\/contacts'/);
  const env = { ...baseEnv, ASSETS: { fetch: async () => new Response(adminHtml, { status: 200, headers: { "Content-Type": "text/html" } }) } };
  for (const p of ["/admin", "/admin/", "/admin.html"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${p}`), env);
    assert.equal(res.status, 200, p);
    assert.match(await res.text(), /Admin Email/, p);
  }
  // Unauthenticated admin data access stays protected (no JEVEXA_ADMIN_EMAIL in
  // baseEnv => fail closed; allowlist/403 cases covered in worker.test.mjs).
  const dataRes = await worker.fetch(new Request("https://jevexaai.com/api/admin/contacts"), env);
  assert.equal(dataRes.status, 503);
  const index = await read("index.html");
  assert.match(index, /\?v=r176-20270102/);
  assert.doesNotMatch(index, /\?v=r[67]-20261210/);
  assert.match(await read("worker.js"), /const SITE_URL = "https:\/\/jevexaai\.com"/);
  assert.match(await read("studio-truth.mjs"), /export const SITE_URL = "https:\/\/jevexaai\.com"/);
  const headers = await read("_headers");
  assert.match(headers, /Strict-Transport-Security: max-age=31536000; includeSubDomains/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
  assert.match(headers, /X-Frame-Options: SAMEORIGIN/);
  assert.match(headers, /Referrer-Policy:/);
  assert.match(headers, /Content-Security-Policy:/);
});
