import { settledUsage } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const readProjectFile = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function makeAssetsEnv() {
  const indexHtml = readProjectFile("index.html");
  const notFoundHtml = readProjectFile("404.html");
  return {
    ...baseEnv,
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === "/" || p === "/index.html") {
          return new Response(indexHtml, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
        }
        if (p === "/404.html") {
          return new Response(notFoundHtml, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
        }
        return new Response("Not Found", { status: 404 });
      }
    }
  };
}

test("Overhaul 1: Payments are paused by default while keeping backend hooks intact", async () => {
  const cfgRes = await worker.fetch(new Request("https://jevexaai.com/config.js"), baseEnv);
  assert.equal(cfgRes.status, 200);
  const cfgText = await cfgRes.text();
  assert.match(cfgText, /"paymentsPaused":true/);
  assert.match(cfgText, /"cardCheckoutAvailable":false/);

  for (const [route, body, expectedStatus] of [
    ["/api/billing/checkout", { plan: "pro", cycle: "monthly" }, 503],
    ["/api/billing/request-activation", { email: "user@example.com", plan: "pro" }, 404],
    ["/api/legacy-gateway/webhook", { type: "payment.succeeded" }, 404]
  ]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }), baseEnv);
    assert.equal(res.status, expectedStatus, `${route} must return ${expectedStatus} while payments are paused/retired`);
    const payload = await res.json();
    if (route === "/api/billing/request-activation") {
      // Manual activation removed (Polar-only): unified 404, never paused-503.
      assert.equal(payload.code, "not_found");
    } else if (expectedStatus === 503) {
      // B-02: canonical checkout paused is an honest 503, never 410.
      assert.equal(payload.code, "checkout_unavailable");
    } else {
      assert.equal(payload.error, "API endpoint not found");
    }
  }
});

test("Overhaul 2: Branded 404, canonical 301 tool redirects, unique SSR tool pages & auth noindex", async () => {
  const mockEnv = makeAssetsEnv();

  // Unknown route & /404 serve branded 404 HTML with HTTP 404 status
  for (const nfPath of ["/nonexistent-page-xyz", "/404", "/404.html", "/tools/unknown-tool"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${nfPath}`), mockEnv);
    assert.equal(res.status, 404, `${nfPath} must return HTTP 404`);
    const html = await res.text();
    assert.match(html, /404/i);
    assert.match(html, /Page Not Found/i);
    assert.match(html, /<meta name="robots" content="noindex,\s*(?:no)?follow">/);
    assert.equal((html.match(/<h1\b/gi) || []).length, 1, `${nfPath} 404 must have exactly 1 h1`);
  }

  // Canonical 301 redirects for duplicate tool paths
  for (const [alias, target] of [
    ["/tools/ai-chat", "/tools/ai-chatbot"],
    ["/tools/chatbot", "/tools/ai-chatbot"],
    ["/tools/content", "/tools/content-generator"],
    ["/tools/ocr", "/tools/ocr-extractor"],
    ["/tools/social", "/tools/social-media-assistant"],
    ["/tools/analytics", "/tools/business-analytics"],
    ["/tools/admin", "/tools/team-admin"],
    ["/tools/team", "/tools/team-admin"],
    ["/tools/workflows", "/tools/workflow-automation"],
    ["/tools/data", "/tools/data-management"],
    ["/tools/crm", "/tools/mini-crm"],
    ["/tools/outreach", "/tools/outreach-generator"],
    ["/tools/email-outreach", "/tools/outreach-generator"]
  ]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${alias}`), mockEnv);
    assert.equal(res.status, 301, `${alias} must 301 redirect`);
    assert.equal(new URL(res.headers.get("Location")).pathname, target);
  }

  // Canonical tool SSR injects dedicated tool content and hides homepage marketing blocks
  const toolRes = await worker.fetch(new Request("https://jevexaai.com/tools/ocr-extractor"), mockEnv);
  assert.equal(toolRes.status, 200);
  const toolHtml = await toolRes.text();
  assert.match(toolHtml, /id="toolSsrOverview"/);
  assert.match(toolHtml, /<section hidden id="features"/);
  assert.match(toolHtml, /<section hidden id="pricing"/);

  // /login & /signup carry noindex
  for (const authPath of ["/login", "/signup"]) {
    const authRes = await worker.fetch(new Request(`https://jevexaai.com${authPath}`), mockEnv);
    assert.equal(authRes.status, 200);
    const authHtml = await authRes.text();
    assert.match(authHtml, /<meta name="robots" content="noindex, follow">/);
  }
});

test("Overhaul 3: Legal docs, sole proprietorship footer, Terms Pakistan law, and HTML structural invariants", () => {
  const htmlFiles = [
    "index.html", "about.html", "security.html", "privacy-policy.html",
    "terms.html", "refund-policy.html", "service-delivery-policy.html",
    "contact.html", "pricing.html", "checkout.html", "404.html"
  ];

  for (const rel of htmlFiles) {
    const content = readProjectFile(rel);
    const h1Count = (content.match(/<h1\b/gi) || []).length;
    assert.equal(h1Count, 1, `${rel} must have exactly one <h1>, found ${h1Count}`);
    assert.match(content, /JEVEXA · Operated by <a href="\/about#founder"[^>]*><strong>Muhammad Maaz<\/strong><\/a> \(Sole Proprietorship\), Yazman, Punjab, Pakistan\./, `${rel} footer entity mismatch`);
    assert.match(content, /href="\/assets\/bundle\.min\.css(\?v=[^"]+)?"/, `${rel} must load /assets/bundle.min.css`);
    assert.doesNotMatch(content, /99\.9%\s*uptime|sub-50ms\s*TTFB|zero-delay\s*failover|ACID-compliant|bank-grade\s*encryption/i, `${rel} contains unverifiable claim`);
    assert.doesNotMatch(content, /SUPABASE_SERVICE_ROLE_KEY|SAFEPAY_SECRET_KEY|OPENROUTER_API_KEY|GEMINI_API_KEY|GROQ_API_KEY/, `${rel} leaked secret name/value pattern`);
  }

  const terms = readProjectFile("terms.html");
  assert.match(terms, /laws of Pakistan/i);
  assert.match(terms, /<li>Do not attempt adversarial prompt injection/i);

  const privacy = readProjectFile("privacy-policy.html");
  assert.match(privacy, /Supabase/i);
  assert.match(privacy, /Cloudflare/i);
  assert.match(privacy, /Google Gemini|Groq/i);
  assert.match(privacy, /30 days|1 month/i);
});

test("Overhaul 4: Zero fake OCR/Social/Analytics/Workflow artifacts and single source of truth for plan limits", async () => {
  const jsFiles = [
    "script.js", "credits.js", "content.js", "support.js", "crm.js", "outreach.js",
    "ocr.js", "social.js", "analytics.js", "team.js", "workflows.js", "data-mgmt.js", "premium.js"
  ];
  for (const rel of jsFiles) {
    const code = readProjectFile(rel);
    assert.doesNotMatch(code, /ch_3P92k|Jevexa Operations LLC|Executive Intelligence|sub-50ms/i, `${rel} contains removed fake placeholder/claim`);
    assert.doesNotMatch(code, /SERVICE_ROLE_KEY|GROQ_API_KEY|SAFEPAY_SECRET_KEY/, `${rel} references server secret`);
  }

  const indexHtml = readProjectFile("index.html");
  const pricingHtml = readProjectFile("pricing.html");
  for (const html of [indexHtml, pricingHtml]) {
    assert.match(html, /15(?:<\/strong>)? team seats \(owner included\)/i);
    assert.match(html, /50(?:<\/strong>)? team seats \(owner included\)/i);
    assert.match(html, /250(?:<\/strong>)? roster entries \(not 250 login accounts/i);
    assert.doesNotMatch(html, /250\s*(?:team|Team Admin) seats/i);
  }

  // Minified bundles exist and are smaller than raw source
  const bundleCss = path.join(rootDir, "assets", "bundle.min.css");
  assert.equal(fs.existsSync(bundleCss), true, "assets/bundle.min.css must be built");
  assert.ok(fs.statSync(bundleCss).size > 10000);
  for (const rel of jsFiles) {
    const minJs = path.join(rootDir, "assets", "js", rel.replace(/\.js$/, ".min.js"));
    assert.equal(fs.existsSync(minJs), true, `${minJs} must be built`);
  }
});

test("Overhaul 5: Analytics API respects 0/loss inputs without fake strengths or reinvest-profit advice", async () => {
  const lossReq = new Request("https://jevexaai.com/api/analytics/report", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer test-jwt",
      "Idempotency-Key": "00000000-0000-4000-8000-000000000909"
    },
    body: JSON.stringify({
      requestId: "00000000-0000-4000-8000-000000000909",
      businessType: "saas",
      timeframe: "30d",
      metrics: { mrr: 1000, revenue: 1000, expenses: 2500, customers: 10 }
    })
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const u = typeof input === "string" ? new URL(input) : new URL(input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "user@example.com" });
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 100 }]);
    if (u.pathname === "/rest/v1/profiles") return Response.json([{ plan: "pro", credits: 100 }]);
    if (u.pathname === "/rest/v1/jevexa_service_pricing") return Response.json([{ fixed_credits: 1, enabled: true }]);
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 99, account_tier: "pro" });
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_release") return Response.json({ok: true, balance: 100});
    if (u.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options);
    return Response.json([]);
  };

  try {
    const res = await worker.fetch(lossReq, baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.kpis.net_profit, -1500);
    assert.equal(data.kpis.net_margin, -150);
    assert.ok(data.report.health_score < 50, "Health score in loss should be < 50");
    assert.doesNotMatch(data.report.top_strengths.join(" "), /-\d+%|loss|deficit/i, "Negative margin/loss must not appear inside top_strengths");
    assert.doesNotMatch(data.report.strategic_actions.join(" "), /reinvest/i, "Must never advise reinvesting profit while losing money");
  } finally {
    globalThis.fetch = origFetch;
  }
});
