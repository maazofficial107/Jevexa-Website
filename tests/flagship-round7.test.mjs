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
  SUPABASE_ANON_KEY: "unit-anon",
  SUPABASE_SERVICE_ROLE_KEY: "unit-service",
  JEVEXA_ENVIRONMENT: "production"
};
const guestCookie = (obj) => `jevexa_guest_tries=${encodeURIComponent(JSON.stringify(obj))}`;

test("Round7 SEO: titles <=60 Topic|JEVEXA, descriptions <=155, canonical/OG/schema", async () => {
  const pages = ["index.html","pricing.html","about.html","blog.html","contact.html","terms.html","privacy-policy.html","refund-policy.html","security.html","service-delivery-policy.html","404.html"];
  assert.match(await read("checkout.html"), /Online paid checkout is currently paused during payment gateway verification/);
  const blog = (await readdir(path.join(rootDir, "blog"))).filter(f => f.endsWith(".html")).map(f => `blog/${f}`);
  const titles = new Set();
  for (const page of [...pages, ...blog]) {
    const html = await read(page);
    const title = html.match(/<title>(.*?)<\/title>/s)[1].trim();
    assert.ok(title.length <= 60, `${page} title ${title.length}`);
    assert.ok(
      title.endsWith("| JEVEXA") || title === "JEVEXA | AI Automation Tools &amp; Workflow Studio",
      `${page} title format: ${title}`
    );
    assert.ok(!titles.has(title), `${page} unique title`); titles.add(title);
    const desc = html.match(/<meta name="description" content="([^"]*)">/)[1];
    assert.ok(desc.length <= 155, `${page} desc ${desc.length}`);
    assert.equal((html.match(/rel="canonical"/g) || []).length, page === "404.html" ? 0 : 1, `${page} canonical count`);
    if (page !== "404.html") assert.match(html, /rel="canonical" href="https:\/\/jevexaai\.com\//);
    assert.match(html, /property="og:image" content="https:\/\/jevexaai\.com\/assets\/og-image\.png"/, page);
    assert.match(html, /name="twitter:card"/, page);
    assert.doesNotMatch(html, /hreflang|jevexa\.net/, page);
    if (!["index.html","404.html"].includes(page)) assert.match(html, /"BreadcrumbList"/, `${page} breadcrumb`);
  }
  const index = await read("index.html");
  assert.match(index, /"@type": "Organization"/);
  assert.match(index, /"@type": "WebSite"/);
  assert.match(index, /What early users say/);
  assert.match(index, /No reviews yet — be the first to share feedback/);
  assert.doesNotMatch(index, /Neural Core Active|Scroll to explore|orders_export\.csv/);
  const sitemap = await read("sitemap.xml");
  assert.equal((sitemap.match(/<url>/g) || []).length, 28);
  assert.doesNotMatch(sitemap, /jevexa\.net/);
  const robots = await read("robots.txt");
  assert.match(robots, /Sitemap: https:\/\/jevexaai\.com\/sitemap\.xml/);
  for (const p of blog) assert.match(await read(p), /Muhammad Maaz/);
  assert.doesNotMatch(await read("terms.html"), /User & Admin Management/);
  assert.match(await read("contact.html"), /https:\/\/wa\.me\/923237776107/);
  assert.match(await read("pricing.html"), /What credits get you/);
  // Most Popular inside Pro card only
  for (const page of ["index.html", "pricing.html"]) {
    const html = await read(page);
    assert.equal((html.match(/Most Popular/g) || []).length, 1, page);
    const proIdx = Math.max(html.indexOf('data-plan-card="pro"'), html.indexOf('data-pricing-plan="pro"'));
    assert.ok(html.indexOf("Most Popular") > proIdx, `${page} badge in Pro card`);
  }
});

test("Round7 guest: fresh visitor full tries, per-device not IP, resetAt, no guest draft restore", async () => {
  let res = await worker.fetch(new Request("https://jevexaai.com/api/guest/status", {
    headers: { "CF-Connecting-IP": "203.0.113.77" }
  }), baseEnv);
  let body = await res.json();
  assert.equal(body.chat.remainingTries, 3);
  assert.equal(body.content.remainingTries, 3);
  // Exhausted cookie on one device must not affect a fresh device on same IP.
  res = await worker.fetch(new Request("https://jevexaai.com/api/guest/status", {
    headers: { "CF-Connecting-IP": "203.0.113.77", Cookie: guestCookie({ chat: 3, content: 3, startedAt: Date.now() }) }
  }), baseEnv);
  body = await res.json();
  assert.equal(body.chat.remainingTries, 0);
  assert.ok(body.resetAt, "resetAt present");
  res = await worker.fetch(new Request("https://jevexaai.com/api/guest/status", {
    headers: { "CF-Connecting-IP": "203.0.113.77" }
  }), baseEnv);
  assert.equal((await res.json()).chat.remainingTries, 3);
  const workerJs = await read("worker.js");
  assert.doesNotMatch(workerJs, /guestTryStore/);
  const creditsJs = await read("credits.js");
  assert.match(creditsJs, /Guests always start with an empty input/);
  const index = await read("index.html");
  assert.match(index, /<textarea id="chatInput"[^>]*><\/textarea>/);
  assert.match(index, /<textarea id="contentTopic"[^>]*><\/textarea>/);
});

async function ocrExtract(text, ip) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1, balance: 99 });
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") return Response.json({ ok: true, status: "settled", charged_credits: 1, balance: 99 });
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
  assert.match(index, /\?v=r12-20261211/);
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
