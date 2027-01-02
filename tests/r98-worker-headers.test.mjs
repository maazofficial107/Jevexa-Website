// r98 Area C regression tests: M1 tool-route shell suppression, M10 single
// payments default, M12 deduped _headers + COOP, M13 annual fallback,
// M14 checkout static selection, S-b brand-icon cache, S-d Boost pins.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import worker, { getAnnualPackagePrice } from "../worker.js";
import { enabledPacks, paymentsActive, polarEnabled } from "../polar.mjs";
import { PLANS_TRUTH } from "../studio-truth.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");

// Fully configured Polar (production + flag + 8 pins + secrets), payments
// switch left unset unless a test overrides it.
function polarEnv(overrides = {}) {
  const products = {};
  for (const plan of ["lite", "pro", "max", "ultra"])
    for (const cycle of ["monthly", "annual"]) products[plan + "_" + cycle] = randomUUID();
  return {
    JEVEXA_ENVIRONMENT: "production",
    POLAR_ENABLED: "true",
    POLAR_PRODUCTS: products,
    POLAR_ACCESS_TOKEN: "fixture-token",
    POLAR_WEBHOOK_SECRET: "fixture-secret",
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    ...overrides
  };
}

const template = `<!DOCTYPE html><html lang="en"><head><title>Home</title>`
  + `<meta name="description" content="home"><link rel="canonical" href="https://jevexaai.com/">`
  + `<meta property="og:title" content="Home"><meta property="og:description" content="home">`
  + `<meta property="og:url" content="https://jevexaai.com/">`
  + `<meta name="twitter:title" content="Home"><meta name="twitter:description" content="home">`
  + `</head><body><nav class="navbar" id="navbar"></nav><main id="main">`
  + `<section id="home" class="hero"><h1 class="hero-title">Home</h1>`
  + `<p class="hero-subtitle">Sub</p></section>`
  + `<section id="automation-studio"></section><section id="features"></section>`
  + `<section id="how"></section><section id="samples"></section>`
  + `<section id="pricing"></section><section id="showcase"></section>`
  + `<section id="trust"></section><section id="guides"></section>`
  + `<section id="faq"></section><section id="contact"></section></main>`
  + `<footer class="footer"></footer></body></html>`;

const assetEnv = {
  ASSETS: {
    fetch: async () => new Response(template, {
      status: 200, headers: { "Content-Type": "text/html; charset=utf-8" }
    })
  }
};

test("M1: tool routes carry the route marker + shell suppression, overview stays in DOM", async () => {
  for (const route of ["/tools/ai-chatbot", "/tools/mini-crm", "/tools/ocr-extractor"]) {
    const res = await worker.fetch(new Request("https://jevexaai.com" + route), assetEnv);
    assert.equal(res.status, 200, route);
    const html = await res.text();
    assert.ok(html.includes(`data-jevexa-tool-route="${route}"`), route + " marker");
    assert.ok(html.includes('id="jevexa-tool-route-shell"'), route + " style");
    assert.ok(html.includes('id="jevexa-tool-route-shell-script"'), route + " script");
    // Suppression covers nav, hero (incl. SEO overview) and footer.
    for (const sel of [".navbar", "#home", "#toolSsrOverview", ".footer"])
      assert.ok(html.includes("html.jevexa-tool-shell-suppressed " + sel), route + " hides " + sel);
    // Overview content is present in the DOM (presentational hiding only).
    assert.ok(html.includes('id="toolSsrOverview"'), route + " overview in DOM");
    assert.match(html, /Tool Overview &amp; Capabilities/);
    // Reveal paths: gated prompt, dialog close, and the no-JS-app timeout.
    assert.ok(html.includes(".gated-tool-prompt"), route + " gated reveal");
    assert.ok(html.includes("12000"), route + " fallback timeout");
    // Style+script are injected in <head>, before </head>.
    assert.ok(html.indexOf("jevexa-tool-route-shell") < html.indexOf("</head>"), route + " in head");
    assert.equal(res.headers.get("Cross-Origin-Opener-Policy"), "same-origin-allow-popups");
  }
});

test("M1: non-tool pages get no route marker or shell suppression", async () => {
  const res = await worker.fetch(new Request("https://jevexaai.com/"), assetEnv);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.doesNotMatch(html, /data-jevexa-tool-route|jevexa-tool-shell-suppressed/);
  assert.equal(res.headers.get("Cross-Origin-Opener-Policy"), "same-origin-allow-popups");
});

test("M10: one payments default — unset is active only when Polar is configured", () => {
  const configured = polarEnv();
  // Live state today: Polar configured, switch unset -> active, unchanged.
  assert.equal(paymentsActive(configured), true);
  assert.equal(polarEnabled(configured), true);
  // Unconfigured + unset -> paused everywhere (no accidental selling).
  assert.equal(paymentsActive({}), false);
  assert.equal(polarEnabled({}), false);
  assert.equal(paymentsActive(polarEnv({ POLAR_ENABLED: "false" })), false);
  assert.equal(paymentsActive(polarEnv({ POLAR_PRODUCTS: {} })), false);
  assert.equal(paymentsActive(polarEnv({ JEVEXA_ENVIRONMENT: "staging" })), false);
  // Explicit kill switch wins even when configured.
  assert.equal(paymentsActive(polarEnv({ JEVEXA_PAYMENTS_ACTIVE: "false" })), false);
  assert.equal(polarEnabled(polarEnv({ JEVEXA_PAYMENTS_ACTIVE: "false" })), false);
  assert.equal(paymentsActive(polarEnv({ JEVEXA_PAYMENTS_ACTIVE: "yes" })), false);
  // Explicit opt-in activates the legacy path but cannot enable Polar alone.
  assert.equal(paymentsActive({ JEVEXA_PAYMENTS_ACTIVE: "true" }), true);
  assert.equal(polarEnabled({ JEVEXA_PAYMENTS_ACTIVE: "true" }), false);
  assert.equal(polarEnabled(polarEnv({ JEVEXA_PAYMENTS_ACTIVE: "true" })), true);
  // Empty/whitespace counts as unset.
  assert.equal(paymentsActive(polarEnv({ JEVEXA_PAYMENTS_ACTIVE: "  " })), true);
  assert.equal(paymentsActive({ JEVEXA_PAYMENTS_ACTIVE: "" }), false);
});

test("M10: manual activation endpoint gone in every env; /config.js default unchanged", async t => {
  // activation is a fail-closed rate bucket (audit 13).
  t.mock.method(globalThis, "fetch", async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    throw new Error("unexpected fetch " + parsed.pathname);
  });
  const activation = env => worker.fetch(new Request(
    "https://jevexaai.com/api/billing/request-activation", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2." + Math.floor(Math.random() * 200 + 1) },
      body: JSON.stringify({ email: "buyer@example.test", plan: "nope", cycle: "monthly" })
    }), env);
  // Removed endpoint: unified 404 regardless of payments env/config.
  assert.equal((await activation({})).status, 404);
  assert.equal((await activation(polarEnv({ JEVEXA_PAYMENTS_ACTIVE: "false" }))).status, 404);
  assert.equal((await activation(polarEnv())).status, 404);

  const config = async env => {
    const res = await worker.fetch(new Request("https://jevexaai.com/config.js"), env);
    assert.equal(res.status, 200);
    return JSON.parse((await res.text()).replace(/^window\.JEVEXA_SUPABASE_CONFIG=/, "").replace(/;$/, ""));
  };
  const live = await config(polarEnv());
  assert.equal(live.paymentsPaused, false);
  assert.equal(live.cardCheckoutAvailable, true);
  assert.deepEqual(live.boostPacks, []); // S-d: no pins -> honestly unavailable
  const killed = await config(polarEnv({ JEVEXA_PAYMENTS_ACTIVE: "false" }));
  assert.equal(killed.paymentsPaused, true);
  assert.equal(killed.cardCheckoutAvailable, false);
  const unconfigured = await config(polarEnv({ POLAR_ENABLED: "false" }));
  assert.equal(unconfigured.paymentsPaused, true);
  assert.equal(unconfigured.cardCheckoutAvailable, false);
});

test("M12: _headers has one CSP pair + COOP, exact policy, no COEP", () => {
  const headers = read("_headers");
  assert.equal((headers.match(/^\s+Content-Security-Policy:/gm) || []).length, 3); // split: Cloudflare _headers 2000-char line limit
  assert.equal((headers.match(/^\s+Content-Security-Policy-Report-Only:/gm) || []).length, 3);
  for (const line of headers.split("\n")) assert.ok(line.length <= 2000, `header line too long: ${line.length}`);
  assert.equal((headers.match(/Cross-Origin-Opener-Policy: same-origin-allow-popups/g) || []).length, 1);
  assert.doesNotMatch(headers, /Cross-Origin-Embedder-Policy/);
  // Batch B (audit 12): script-src/style-src hash-allowlisted;
  // script-src-attr is 'unsafe-hashes' + fixed handler hashes (no
  // 'unsafe-inline'); style-src-attr keeps it for style="" attributes;
  // jsDelivr narrowed to the pinned Supabase UMD path.
  assert.match(headers, /Content-Security-Policy: default-src 'self'; script-src 'self' 'sha256-[^']+'( 'sha256-[^']+')* https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\.120\.1\/dist\/umd\/supabase\.js https:\/\/unpkg\.com\/@supabase\/supabase-js@2\.120\.1\/dist\/umd\/supabase\.js https:\/\/challenges\.cloudflare\.com https:\/\/static\.cloudflareinsights\.com\n  Content-Security-Policy: script-src-attr 'unsafe-hashes'( 'sha256-[^']+')+\n  Content-Security-Policy: style-src 'self' 'sha256-[^']+'( 'sha256-[^']+')* https:\/\/fonts\.googleapis\.com; style-src-attr 'unsafe-inline';/);
  assert.doesNotMatch(headers, /cdnjs/);
  assert.doesNotMatch(headers, /script-src-attr 'unsafe-inline'/);
  assert.match(headers, /img-src 'self' data: blob: https:\/\/byopcuspgnhwsrmsxqvm\.supabase\.co https:\/\/qibnzlmgewlwzdrihcrs\.supabase\.co;/);
  assert.match(headers, /Reporting-Endpoints: jevexa-csp="\/api\/csp-report"/);
  assert.match(headers, /frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; manifest-src 'self'; report-to jevexa-csp; report-uri \/api\/csp-report; upgrade-insecure-requests/);
  // Report-only twin measures removing style="" only.
  const csp = [...headers.matchAll(/^\s+Content-Security-Policy: (.+)$/gm)].map((m) => m[1]).join("; ");
  const reportOnly = [...headers.matchAll(/^\s+Content-Security-Policy-Report-Only: (.+)$/gm)].map((m) => m[1]).join("; ");
  assert.equal(reportOnly, csp
    .replace("style-src-attr 'unsafe-inline'", "style-src-attr 'none'")
    .replace("; upgrade-insecure-requests", "")); // A-09: ignored in report-only
  // Every HTML route keeps its no-cache rule.
  for (const route of ["/", "/pricing", "/checkout", "/tools/*", "/login",
    "/disclaimer", "/forgot-password", "/reset-password", "/media-kit"])
    assert.ok(headers.includes("\n" + route + "\n  Cache-Control: public, max-age=0, must-revalidate"), route);
  // Worker sends the same COOP and the stage-2 hash policy.
  const workerSrc = read("worker.js");
  assert.match(workerSrc, /"Cross-Origin-Opener-Policy", "same-origin-allow-popups"/);
  assert.doesNotMatch(workerSrc, /Cross-Origin-Embedder-Policy/);
});

test("M13: annual fallback is exact whole dollars, never .40 cents", () => {
  for (const key of ["lite", "pro", "max", "ultra"]) {
    const plan = PLANS_TRUTH[key];
    assert.equal(getAnnualPackagePrice(plan), plan.annualPrice, key);
    // Same plan with annualPrice missing (dormant fallback path).
    const { annualPrice, ...withoutAnnual } = plan;
    assert.equal(getAnnualPackagePrice(withoutAnnual), plan.annualPrice, key + " fallback");
  }
  assert.equal(getAnnualPackagePrice({ monthlyPrice: 29 }), 278);
  assert.equal(getAnnualPackagePrice({ monthlyPrice: 49 }), 470);
});

test("M14: checkout static HTML pre-selects no plan or cycle", () => {
  const html = read("checkout.html");
  assert.doesNotMatch(html, /checkout-plan-tab active/);
  assert.doesNotMatch(html, /data-checkout-plan="[a-z]+" aria-pressed="true"/);
  for (const plan of ["free", "lite", "pro", "max", "ultra"])
    assert.ok(html.includes(`data-checkout-plan="${plan}" aria-pressed="false"`), plan);
  assert.doesNotMatch(html, /data-checkout-cycle="(monthly|annual)"[^>]*btn-primary|btn-primary[^>]*data-checkout-cycle/);
  // No-JS state stays readable and honest.
  assert.match(html, /<noscript><p[^>]*>JavaScript is required to choose a plan/);
  assert.match(html, /No payment can be taken on this page without JavaScript/);
});

test("S-b: brand logo/icon cache is hourly in worker and _headers", async () => {
  const env = {
    ASSETS: {
      fetch: async () => new Response("asset", {
        status: 200, headers: { "Content-Type": "image/png" }
      })
    }
  };
  for (const path of ["/assets/logo.svg", "/assets/icon-192.png", "/assets/favicon.ico"]) {
    const res = await worker.fetch(new Request("https://jevexaai.com" + path), env);
    assert.equal(res.headers.get("Cache-Control"),
      "public, max-age=3600, must-revalidate", path);
  }
  // Other unversioned media keeps the 30-day SWR cache.
  const og = await worker.fetch(new Request("https://jevexaai.com/assets/og-image.png"), env);
  assert.equal(og.headers.get("Cache-Control"),
    "public, max-age=2592000, stale-while-revalidate=604800");
  assert.match(read("_headers"), /\/assets\/\*\n {2}Cache-Control: public, max-age=3600, must-revalidate/);
});

test("S-d: Boost packs list only with valid unique pins, never invented", () => {
  // Pins absent (current repo state): no pack is offered for purchase.
  assert.deepEqual(enabledPacks(polarEnv()), []);
  // A valid unique pin enables exactly that pack.
  const mini = randomUUID();
  assert.deepEqual(enabledPacks(polarEnv({ POLAR_PRODUCT_PACK_MINI: mini })), ["mini"]);
  // A pin colliding with a subscription product is rejected.
  const env = polarEnv();
  env.POLAR_PRODUCT_PACK_MINI = env.POLAR_PRODUCTS.lite_monthly;
  assert.deepEqual(enabledPacks(env), []);
  // The same pin reused for two packs enables neither.
  const shared = randomUUID();
  assert.deepEqual(enabledPacks(polarEnv({
    POLAR_PRODUCT_PACK_MINI: shared, POLAR_PRODUCT_PACK_POWER: shared
  })), []);
  // Polar off/paused: nothing is offered.
  assert.deepEqual(enabledPacks(polarEnv({
    POLAR_PRODUCT_PACK_MINI: mini, JEVEXA_PAYMENTS_ACTIVE: "false"
  })), []);
  // Repo config still carries no pack pins (owner copies them from Polar).
  assert.doesNotMatch(read("wrangler.jsonc"), /POLAR_PRODUCT_PACK/);
  assert.doesNotMatch(read("wrangler.jsonc"), /IMAGE_GENERATION_ENABLED/);
});
