import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { guestGuard, verification } from "./credit-fixtures.mjs";

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const index = read("index.html"), pricing = read("pricing.html"), workerJs = read("worker.js");

const baseEnv = {
  GROQ_API_KEY: "fixture",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  ...verification
};

test("r54 F1: Lite never advertised with Jevexa Deep/Expert; usage examples truthful", () => {
  for (const html of [index, pricing]) {
    assert.doesNotMatch(html, /Deep Reasoning/);
    assert.match(html, /system instructions are never charged/);
    assert.match(html, /100 welcome credits \(100,000 counted Fast tokens\) cover roughly 500 such short Fast turns/);
  }
});

test("r54 F2: annual credits monthly-reset wording everywhere", () => {
  const blog = read("blog/understanding-jevexa-credits.html");
  for (const s of ["1,000 credits/month, reset monthly (12,000 over a year, not upfront)",
    "3,500 credits/month, reset monthly (42,000 over a year, not upfront)",
    "7,500 credits/month, reset monthly (90,000 over a year, not upfront)",
    "15,000 credits/month, reset monthly (180,000 over a year, not upfront)"])
    assert.ok(blog.includes(s), s);
  assert.doesNotMatch(workerJs, /annual (package )?\$48 = 12,000 credits/);
  assert.match(workerJs, /1,000 credits\/month reset monthly, 12,000 over a year not upfront/);
});

test("r54 F3: analytics demo margin 40.7% and worker subtracts growth+fees, no invented business", () => {
  assert.match(index, /id="analyticsMetricMargin">40\.7%/);
  assert.doesNotMatch(index, /58\.1%/);
  assert.match(workerJs, /const netProfit = totalRevenue - totalCosts;/);
  assert.match(workerJs, /growth_spend: growthSpend/);
  assert.doesNotMatch(workerJs, /mrr: 48500, revenue: 145500/);
  assert.doesNotMatch(workerJs, /totalRevenue \* 0\.42/);
  assert.doesNotMatch(workerJs, /totalRevenue > 0 \? 12\.8/);
  // demo maths: 48500 - 20370 - 8400 = 19730; 19730/48500 = 40.7%
  assert.equal(Math.round(((48500 - 20370 - 8400) / 48500) * 1000) / 10, 40.7);
  const analytics = read("analytics.js");
  assert.match(analytics, /49\.7% net profit margin after growth spend/);
  assert.doesNotMatch(analytics, /Math\.round\(rev \* 0\.45\)/);
  assert.doesNotMatch(analytics, /Math\.round\(baseRev \* 0\.45\)/);
});

test("r54 F5: 10 parallel guest chats yield exactly 3 answers", async () => {
  const originalFetch = globalThis.fetch;
  const guard = guestGuard();
  let providerCalls = 0;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    const guarded = guard(url, options);
    if (guarded) return guarded;
    if (url.hostname === "api.groq.com") {
      providerCalls++;
      await new Promise(r => setTimeout(r, 30));
      return Response.json({
        choices: [{ message: { content: "Guest reply" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      });
    }
    return Response.json({}, { status: 500 });
  };
  try {
    const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.201" };
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
        method: "POST", headers,
        body: JSON.stringify({ message: `parallel ${i}`, turnstileToken: "valid-token" })
      }), baseEnv)
    ));
    const statuses = results.map(r => r.status);
    assert.equal(statuses.filter(s => s === 200).length, 3, `statuses ${statuses}`);
    assert.equal(statuses.filter(s => s === 403).length, 7, `statuses ${statuses}`);
    assert.equal(providerCalls, 3, "provider must only be called for claimed tries");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("r54 F6: fetch-url requires sign-in, https-only, port 443", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname.endsWith("/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if (url.pathname === "/auth/v1/user") return Response.json({ error: "no" }, { status: 401 });
    return Response.json({}, { status: 500 });
  };
  try {
    const post = body => worker.fetch(new Request("https://jevexaai.com/api/analytics/fetch-url", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.202" },
      body: JSON.stringify(body)
    }), baseEnv);
    let res = await post({ url: "https://example.com/data" });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, "sign_in_required");
    res = await post({ url: "http://example.com/data" });
    assert.equal(res.status, 400);
    res = await post({ url: "https://example.com:8443/data" });
    assert.equal(res.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("r54 F7/F9/F10: no invented outreach proof, honest support + newsletter copy", () => {
  const outreach = read("outreach.js");
  assert.doesNotMatch(outreach, /typically see measurable efficiency gains/);
  assert.doesNotMatch(outreach, /growing SaaS team recently automated/);
  assert.match(workerJs, /Do not invent metrics, clients, results or social proof/);
  assert.match(read("support.js"), /result\.notified === true/);
  assert.match(workerJs, /notified/);
  assert.match(index, /Unsubscribe anytime by emailing support@jevexaai\.com/);
  assert.match(workerJs, /\/api\/newsletter\/unsubscribe/);
});

test("r54 F8/F11/F13/F14: migration guards, data flags, admin revenue, CSP", () => {
  const migration = read("supabase/migrations/20261224000100_polar_pending_and_guest_release.sql");
  for (const s of ["jevexa_guest_release", "pending_plan", "out_of_order", "dedupe_key", "20261224000100"])
    assert.ok(migration.includes(s), s);
  assert.match(read("polar.mjs"), /pending_monthly_credits/);
  assert.match(read("data-mgmt.js"), /Ambiguous phone number/);
  assert.match(workerJs, /Ambiguous phone number/);
  assert.match(workerJs, /\/api\/admin\/revenue/);
  assert.match(read("admin.html"), /Revenue \(Polar\)/);
  // A-06: unpkg only as the pinned Supabase fallback, never AOS/other.
  assert.doesNotMatch(workerJs, /unpkg\.com\/(?!@supabase\/supabase-js@2\.120\.1\/)/);
  assert.doesNotMatch(read("_headers"), /unpkg\.com\/(?!@supabase\/supabase-js@2\.120\.1\/)/);
  assert.match(workerJs, /unpkg\.com\/@supabase\/supabase-js@2\.120\.1\/dist\/umd\/supabase\.js/);
  assert.match(pricing, /favicon-16x16\.png/);
  assert.match(pricing, /Prices in USD — charged in USD\./);
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r184-20270102"/);
});
