import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import worker, { resolveOpenRouterTierRouting } from "../worker.js";
import { buildActivityRow, buildTelemetryRow } from "../d1-archive.mjs";

test("Phase 3 Model Routing: paid tiers have distinct models/fallbacks and honor OPENROUTER_PAID_TIERS_ENABLED", () => {
  const freeEnv = { OPENROUTER_FREE_ONLY: "true", OPENROUTER_PAID_TIERS_ENABLED: "false" };
  const paidEnv = { OPENROUTER_FREE_ONLY: "true", OPENROUTER_PAID_TIERS_ENABLED: "true" };

  // When paid flag is off and OPENROUTER_FREE_ONLY=true, paid tiers explicitly flag freeOnlyFallbackActive
  assert.equal(resolveOpenRouterTierRouting("lite", freeEnv).freeOnly, true);
  assert.equal(resolveOpenRouterTierRouting("pro", freeEnv).freeOnlyFallbackActive, true);

  // When paid flag is on, Lite/guest remain free-only while Pro/Max/Ultra unlock distinct paid models & fallbacks
  const lite = resolveOpenRouterTierRouting("lite", paidEnv);
  const pro = resolveOpenRouterTierRouting("pro", paidEnv);
  const max = resolveOpenRouterTierRouting("max", paidEnv);
  const ultra = resolveOpenRouterTierRouting("ultra", paidEnv);

  assert.equal(lite.freeOnly, true);
  assert.equal(pro.freeOnly, false);
  assert.equal(max.freeOnly, false);
  assert.equal(ultra.freeOnly, false);

  assert.notEqual(pro.model, max.model);
  assert.notEqual(pro.fallbackModel, max.fallbackModel);
  assert.notEqual(max.fallbackModel, ultra.fallbackModel);
  assert.equal(pro.freeOnlyFallbackActive, false);
  assert.equal(max.freeOnlyFallbackActive, false);
  assert.equal(ultra.freeOnlyFallbackActive, false);
});

test("Phase 3 Bundle Hygiene: dead RapidGateway CSS and unused .fa-user icon removed", () => {
  const styles = readFileSync("styles.css", "utf8");
  assert.doesNotMatch(styles, /\.rapidgateway-/);
  const bundle = readFileSync("assets/bundle.min.css", "utf8");
  assert.doesNotMatch(bundle, /\.rapidgateway-/);
  assert.doesNotMatch(readFileSync("icons.css", "utf8"), /^\.fa-user::before/m);
});

test("Phase 3 SEO & 301 Redirects: jevexa.net and www.jevexa.net redirect 301 preserving path and query; sitemap/robots/canonicals valid", async () => {
  for (const legacyHost of ["https://jevexa.net", "https://www.jevexa.net"]) {
    const res = await worker.fetch(new Request(`${legacyHost}/tools/ai-chatbot?ref=phase3&tab=1`, { redirect: "manual" }), {});
    assert.equal(res.status, 301);
    assert.equal(res.headers.get("Location"), "https://jevexaai.com/tools/ai-chatbot?ref=phase3&tab=1");
  }

  const robots = readFileSync("robots.txt", "utf8");
  assert.match(robots, /Sitemap:\s*https:\/\/jevexaai\.com\/sitemap\.xml/);
  assert.match(robots, /Disallow:\s*\/api\//);
  assert.match(robots, /Disallow:\s*\/admin/);

  const sitemap = readFileSync("sitemap.xml", "utf8");
  assert.doesNotMatch(sitemap, /jevexa\.net/);
  assert.match(sitemap, /<loc>https:\/\/jevexaai\.com\/pricing<\/loc>/);

  const pages = [
    "index.html", "pricing.html", "checkout.html", "about.html", "contact.html",
    "security.html", "blog.html", "privacy-policy.html", "terms.html",
    "refund-policy.html", "service-delivery-policy.html", "disclaimer.html",
    ...readdirSync("blog").filter(f => f.endsWith(".html")).map(f => `blog/${f}`)
  ];
  for (const p of pages) {
    const html = readFileSync(p, "utf8");
    assert.equal((html.match(/rel="canonical"/gi) || []).length, 1, `${p} must have 1 canonical tag`);
    assert.equal((html.match(/property="og:title"/gi) || []).length, 1, `${p} must have 1 og:title`);
  }
});

test("Phase 3 Telemetry & D1 PII Alignment: paths strip query/fragment strings and docs match stored columns", () => {
  const act = buildActivityRow({
    userId: "user_abc-123",
    path: "/api/chat?token=secret123&email=test@example.com#frag"
  });
  assert.equal(act.path, "/api/chat");
  assert.equal(act.user_id, "user_abc-123");

  const tel = buildTelemetryRow({
    event: "page_view",
    path: "/checkout?email=buyer@example.com#summary"
  });
  assert.equal(tel.path, "/checkout");

  assert.match(readFileSync("schema_d1.sql", "utf8"), /Pseudonymous identifiers only/i);
  assert.match(readFileSync("d1-archive.mjs", "utf8"), /Pseudonymous identifiers only/i);
  assert.match(readFileSync("privacy-policy.html", "utf8"), /user_id.*UUID/i);
});
