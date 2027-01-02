import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

const shellEnv = {
  JEVEXA_ENVIRONMENT: "production",
  ASSETS: {
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/" || path === "/index.html") {
        return new Response("<html><head><title>JEVEXA</title></head><body>shell</body></html>", {
          headers: { "Content-Type": "text/html" }
        });
      }
      return new Response("not found", { status: 404, headers: { "Content-Type": "text/html" } });
    }
  }
};

const call = (path, { method = "GET", env = shellEnv, headers, body } = {}) =>
  worker.fetch(new Request(`https://jevexaai.com${path}`, { method, headers, body }), env);

// 1. Overlay deep links serve the shell, never 404.
test("flexa: overlay deep links serve shell with noindex, variants canonicalise", async () => {
  for (const path of ["/app", "/dashboard", "/account", "/profile", "/settings"]) {
    const res = await call(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, follow", path);
    assert.match(await res.text(), /shell/, path);
  }
  for (const [path, target] of [
    ["/Settings", "/settings"], ["/settings/", "/settings"],
    ["/profile.html", "/profile"], ["/APP", "/app"], ["/dashboard/", "/dashboard"]
  ]) {
    const res = await call(path);
    assert.equal(res.status, 301, path);
    assert.equal(new URL(res.headers.get("Location")).pathname, target, path);
  }
  // Existing redirects intact.
  for (const [path, target] of [
    ["/support", "/contact"], ["/faq", "/"], ["/features", "/"],
    ["/sign-in", "/login"], ["/chat", "/tools/ai-chatbot"]
  ]) {
    const res = await call(path);
    assert.equal(res.status, 301, path);
    assert.equal(new URL(res.headers.get("Location")).pathname, target, path);
  }
});

test("flexa: nav-auth deep-link helpers allowlist views and return paths", () => {
  const src = read("nav-auth.js");
  const block = src.slice(src.indexOf("// [flexa:deep-link:start]"), src.indexOf("// [flexa:deep-link:end]"));
  const { overlayViewForPath, safeReturnPath } = new Function(
    `${block}; return { overlayViewForPath, safeReturnPath };`)();
  assert.equal(overlayViewForPath("/settings"), "settings");
  assert.equal(overlayViewForPath("/profile/"), "profile");
  assert.equal(overlayViewForPath("/account"), "profile");
  assert.equal(overlayViewForPath("/dashboard"), "home");
  assert.equal(overlayViewForPath("/pricing"), null);
  assert.equal(safeReturnPath("/settings"), "/settings");
  assert.equal(safeReturnPath("%2Fprofile"), "/profile");
  assert.equal(safeReturnPath("https://evil.example/settings"), null);
  assert.equal(safeReturnPath("//evil.example"), null);
  assert.equal(safeReturnPath("/admin"), null);
  assert.equal(safeReturnPath(null), null);
  // Signed-out flow + return preservation is wired in nav-auth.
  assert.match(src, /\/login\?next=' \+ encodeURIComponent\(path\)/);
  assert.match(src, /jevexa_return_to/);
});

// 2. CSP residuals.
test("flexa: CSP narrowed to exact Supabase hosts, worker == _headers, CORP on HTML", async () => {
  const headers = read("_headers");
  assert.doesNotMatch(headers, /\*\.supabase\.co/);
  assert.doesNotMatch(read("worker.js"), /\*\.supabase\.co/);
  const csp = [...headers.matchAll(/^\s+Content-Security-Policy: (.+)$/gm)].map((m) => m[1]).join("; ");
  assert.match(csp, /img-src 'self' data: blob: https:\/\/byopcuspgnhwsrmsxqvm\.supabase\.co https:\/\/qibnzlmgewlwzdrihcrs\.supabase\.co;/);
  assert.match(csp, /connect-src 'self' https:\/\/byopcuspgnhwsrmsxqvm\.supabase\.co https:\/\/qibnzlmgewlwzdrihcrs\.supabase\.co wss:\/\/byopcuspgnhwsrmsxqvm\.supabase\.co wss:\/\/qibnzlmgewlwzdrihcrs\.supabase\.co /);
  assert.match(csp, /script-src-attr 'unsafe-hashes'( 'sha256-[^']+')+;/);
  assert.doesNotMatch(csp, /script-src-attr 'unsafe-inline'/);
  // style-src-attr stays unsafe-inline in enforcing policy (gated, see docs);
  // report-only twin still measures 'none'.
  assert.match(csp, /style-src-attr 'unsafe-inline'/);
  const reportOnly = [...headers.matchAll(/^\s+Content-Security-Policy-Report-Only: (.+)$/gm)].map((m) => m[1]).join("; ");
  // A-09: upgrade-insecure-requests is ignored in report-only, so the twin drops it.
  assert.equal(reportOnly, csp.replace("style-src-attr 'unsafe-inline'", "style-src-attr 'none'").replace("; upgrade-insecure-requests", ""));
  assert.doesNotMatch(headers, /^\s+Cross-Origin-Embedder-Policy:/m);
  assert.doesNotMatch(headers, /^\s+Strict-Transport-Security:[^\n]*preload/m);
  for (const line of headers.split("\n")) assert.ok(line.length <= 2000, `header line too long: ${line.length}`);
  for (const route of ["/app", "/dashboard", "/account", "/profile", "/settings"]) {
    assert.ok(headers.includes(`\n${route}\n  Cache-Control: public, max-age=0, must-revalidate\n  X-Robots-Tag: noindex, follow`), route);
  }
  const res = await call("/settings");
  assert.equal(res.headers.get("Content-Security-Policy"), csp);
  assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(res.headers.get("Cross-Origin-Embedder-Policy"), null);
  assert.doesNotMatch(res.headers.get("Strict-Transport-Security") || "", /preload/);
});

// 3. OPTIONS accuracy + unified error shape.
test("flexa: OPTIONS advertises real methods for routed API paths", async () => {
  const cases = [
    ["/api/chat", "POST, OPTIONS"],
    ["/api/guest/status", "GET, HEAD, OPTIONS"],
    ["/api/chat/sessions", "GET, HEAD, POST, PUT, DELETE, OPTIONS"],
    ["/api/crm/contacts", "GET, HEAD, POST, PATCH, DELETE, OPTIONS"],
    ["/api/crm/contacts/abc", "GET, HEAD, POST, PATCH, DELETE, OPTIONS"],
    ["/api/crm/activities", "GET, POST, PATCH, DELETE, OPTIONS"],
    ["/api/outreach/sequences", "GET, HEAD, POST, PATCH, DELETE, OPTIONS"],
    ["/api/files", "GET, HEAD, POST, DELETE, OPTIONS"],
    ["/api/files/abc", "GET, HEAD, DELETE, OPTIONS"],
    ["/api/team/members", "GET, HEAD, PATCH, DELETE, OPTIONS"],
    ["/api/memories", "GET, HEAD, POST, PUT, DELETE, OPTIONS"],
    ["/api/newsletter/unsubscribe", "GET, POST, OPTIONS"],
    ["/api/admin/mfa/status", "GET, HEAD, OPTIONS"],
    ["/api/admin/mfa/recovery", "POST, OPTIONS"],
    ["/api/admin/billing-alerts", "GET, OPTIONS"],
    ["/api/notifications/email-status", "GET, HEAD, OPTIONS"],
    ["/api/notifications/test-email", "POST, OPTIONS"],
    ["/api/webhooks/endpoints", "GET, POST, PATCH, DELETE, OPTIONS"],
    ["/api/billing/plans", "GET, OPTIONS"],
    ["/api/health", "GET, HEAD, OPTIONS"]
  ];
  for (const [path, methods] of cases) {
    const res = await call(path, { method: "OPTIONS", env: { JEVEXA_ENVIRONMENT: "production" } });
    assert.equal(res.status, 204, path);
    assert.equal(res.headers.get("Access-Control-Allow-Methods"), methods, path);
    assert.equal(res.headers.get("Allow"), methods, path);
  }
});

test("flexa: admin MFA 405s carry Allow + unified shape", async () => {
  for (const [path, method, allow] of [
    ["/api/admin/mfa/status", "POST", "GET, HEAD, OPTIONS"],
    ["/api/admin/mfa/recovery-codes", "GET", "POST, OPTIONS"],
    ["/api/admin/mfa/recovery", "GET", "POST, OPTIONS"]
  ]) {
    const res = await call(path, {
      method, env: { JEVEXA_ENVIRONMENT: "production" },
      headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
      body: method === "POST" ? "{}" : undefined
    });
    assert.equal(res.status, 405, path);
    assert.equal(res.headers.get("Allow"), allow, path);
    const body = await res.json();
    assert.deepEqual({ ok: body.ok, code: body.code, error: body.error },
      { ok: false, code: "method_not_allowed", error: "Method not allowed." }, path);
  }
});

// 4. Billing plans minimisation (worker strips product_id; polar.mjs untouched).
test("flexa: public billing plans response carries no Polar product IDs", async (t) => {
  const productId = "11111111-2222-4333-8444-555555555555";
  const plans = [
    ["lite", 500, 4800, "month"], ["pro", 1500, 14400, "month"],
    ["max", 2900, 27800, "month"], ["ultra", 4900, 47000, "month"]
  ];
  const products = [];
  const pins = {};
  let n = 0;
  for (const [key, monthly, annual] of plans) {
    for (const [cycle, cents, interval] of [["monthly", monthly, "month"], ["annual", annual, "year"]]) {
      n += 1;
      const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      pins[`${key}_${cycle}`] = id;
      products.push({
        id, is_archived: false, is_recurring: true,
        recurring_interval: interval, recurring_interval_count: 1,
        prices: [{ is_archived: false, amount_type: "fixed", price_currency: "usd", price_amount: cents }]
      });
    }
  }
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input?.url || input);
    // r136: /api/billing/plans is behind the fail-closed billing_plans
    // rate limiter; allow it so the plans handler itself is exercised.
    if (url.includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if (url.includes("polar.sh")) return Response.json({ items: products });
    throw new Error(`unexpected fetch ${url}`);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = {
    JEVEXA_ENVIRONMENT: "production",
    POLAR_ENABLED: "true",
    POLAR_ACCESS_TOKEN: "test-token",
    POLAR_WEBHOOK_SECRET: "test-webhook-secret",
    POLAR_PRODUCTS: pins,
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture"
  };
  const res = await call("/api/billing/plans", { env });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ready, true);
  assert.deepEqual(body.products.lite_monthly, { available: true, cents: 500 });
  assert.equal(Object.keys(body.products).length, 8);
  const raw = JSON.stringify(body);
  assert.doesNotMatch(raw, /product_id/);
  for (const id of Object.values(pins)) assert.ok(!raw.includes(id), `leaked ${id}`);
  assert.ok(!raw.includes(productId));
});

// 5. Email notifications OFF = no send + honest status.
test("flexa: email notifications OFF sends nothing and says so", async (t) => {
  let fetchCalls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("must not fetch while OFF"); };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { JEVEXA_ENVIRONMENT: "production", RESEND_API_KEY: "re_test" };

  const status = await call("/api/notifications/email-status", { env });
  assert.equal(status.status, 200);
  assert.deepEqual((await status.json()).emailNotifications, {
    enabled: false, providerConfigured: true, sendsEmail: false, status: "not_enabled"
  });

  const testRes = await call("/api/notifications/test-email", {
    method: "POST", env, headers: { "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(testRes.status, 503);
  const testBody = await testRes.json();
  assert.equal(testBody.ok, false);
  assert.equal(testBody.sent, false);
  assert.equal(testBody.code, "email_notifications_not_enabled");
  assert.equal(fetchCalls, 0, "no provider contact while OFF");

  // Flag on but no provider key: still honest, still no send.
  const noProvider = await call("/api/notifications/email-status", {
    env: { JEVEXA_ENVIRONMENT: "production", EMAIL_NOTIFICATIONS_ENABLED: "true" }
  });
  assert.deepEqual((await noProvider.json()).emailNotifications, {
    enabled: true, providerConfigured: false, sendsEmail: false, status: "provider_not_configured"
  });
  assert.equal(fetchCalls, 0);
});

// 6. Token model: hint exposes no token; docs carry the residual + unlock.
test("flexa: session hint is token-free and residual is documented", () => {
  const nav = read("nav-auth.js");
  const hint = nav.slice(nav.indexOf("function getSessionHint"), nav.indexOf("function getPersistedPlanHint"));
  assert.doesNotMatch(hint, /accessToken|access_token|refresh_token/);
  assert.doesNotMatch(nav, /window\.[A-Z_]*\s*=\s*\{[^}]*accessToken/);
  const doc = read("docs/flexa-complete-security.md");
  assert.match(doc, /httpOnly/);
  assert.match(doc, /localStorage/);
  assert.match(doc, /EMAIL_NOTIFICATIONS_ENABLED/);
});

// Limits: RapidGateway 410 preserved, image/MFA flags untouched in owned files.
test("flexa: RapidGateway still 410 and limits unchanged", async () => {
  for (const path of ["/api/rapidgateway/status", "/api/rapidgateway/checkout", "/api/rapidgateway/webhook"]) {
    const res = await call(path, { env: {} });
    assert.equal(res.status, 410, path);
  }
  const src = read("worker.js");
  assert.doesNotMatch(src, /IMAGE_GENERATION_ENABLED\s*=\s*["']true["']/);
  assert.doesNotMatch(src, /JEVEXA_ADMIN_REQUIRE_AAL2[^"\n]*["']enforce["']\s*\)\s*return true/);
});
