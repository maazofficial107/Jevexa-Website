import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const index = read("index.html"), pricing = read("pricing.html"),
  workerJs = read("worker.js"), scriptJs = read("script.js"),
  checkoutJs = read("checkout.js"), creditsJs = read("credits.js");

test("r55 orbital cards: full tool names fit, never clipped", () => {
  const flagship = read("flagship.css"), styles = read("styles.css");
  // r63 overlap fix superseded the 238px card: 176px/42cqw + orbit-x 132px/31cqw
  // is geometry-proven zero-overlap (tests/final-r63-orbital-llms.test.mjs).
  assert.match(flagship, /\.hero-orbit-card\{width:min\(176px,42cqw\)!important\}/);
  assert.match(flagship, /\.hero-orbit-title\{white-space:normal!important;overflow:visible!important/);
  assert.match(styles, /\.hero-orbit-title \{ overflow: visible;[^}]*white-space: normal;/);
  assert.doesNotMatch(styles, /\.hero-orbit-title \{[^}]*text-overflow: ellipsis/);
  // every rotating title exists in the orbit rotation
  for (const title of ["AI Chat", "Content Generation", "Credit Wallet", "Document AI & OCR",
    "Mini CRM", "Email & Outreach AI", "Workflow Automation", "Social Media Assistant",
    "Business Analytics"])
    assert.ok(scriptJs.includes(`title: '${title}'`), title);
});

test("r64 reasoning: Instant/Low free, Medium Lite, High Pro, Extended Ultra-only", () => {
  assert.match(index, /data-value="instant" data-label="Instant"/);
  assert.match(index, /data-value="low" data-label="Low"/);
  assert.match(index, /data-value="medium" data-label="Medium"[^>]*aria-label="Medium reasoning, requires Lite or higher plan\."/);
  assert.match(index, /data-value="high" data-label="High"[^>]*aria-label="High reasoning, requires Pro or higher plan\."/);
  assert.match(index, /data-value="maximum" data-label="Extended"[^>]*aria-label="Extended reasoning, requires Ultra plan\."/);
  assert.match(creditsJs, /thinkingOrder = \['instant', 'low', 'medium', 'high', 'maximum'\]/);
  assert.match(creditsJs, /thinkingMaximumByPlan = \{ free: 'low', starter: 'medium', lite: 'medium', pro: 'high', business: 'high', max: 'high', ultra: 'maximum' \}/);
  assert.doesNotMatch(workerJs, /reasoning_staged_disabled/);
});

test("r55 checkout intent survives email verification; Boost auth summary", () => {
  assert.match(scriptJs, /localStorage\.setItem\('jevexa_resume_checkout', checkoutFromUrl\)/);
  assert.match(scriptJs, /function getAuthEmailRedirectUrl\(\)/);
  assert.equal((scriptJs.match(/emailRedirectTo: getAuthEmailRedirectUrl\(\)/g) || []).length, 3);
  assert.match(scriptJs, /JEVEXA_CHECKOUT_PACK_CATALOG/);
  assert.match(scriptJs, /Mini Boost[\s\S]*750[\s\S]*no subscription, no auto-renewal/);
});

test("r55 upsell never offers current/downgrade plan; Boost offered on credit hits", () => {
  assert.match(scriptJs, /never upsell a plan the user already has/);
  assert.match(scriptJs, /upgradeModalBoost/);
  assert.match(index, /id="upgradeModalBoost" href="\/checkout\?pack=mini"/);
  assert.doesNotMatch(read("crm.js"), /unlimited CRM contacts/);
});

test("r133 checkout guest label, guest route, invalid intent guard", () => {
  assert.match(checkoutJs, /Continue as guest to Polar/);
  assert.match(checkoutJs, /\/api\/billing\/guest-checkout/);
  assert.match(checkoutJs, /intentConfirmed/);
  assert.match(checkoutJs, /That checkout link was not valid/);
});

test("r55 DB rate limits + salted IP hash; atomic quota/search claims", () => {
  for (const bucket of ["newsletter", "contact", "support_ticket", "support_ai"])
    assert.ok(workerJs.includes(`allowEdgeRateLimit(env, "${bucket}"`), bucket);
  assert.match(workerJs, /RATE_LIMIT_SALT/);
  assert.match(workerJs, /jevexa_feature_quota_claim/);
  assert.match(workerJs, /jevexa_web_search_claim/);
  const migration = read("supabase/migrations/20261224000200_earning_max_quota_welcome.sql");
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /jevexa_feature_quota_claims/);
  assert.match(migration, /not v_has_ledger and not v_has_any_tx/);
});

test("r55 trust/SEO: Boost refund disclosure, guest stat, offers schema, sitemap", () => {
  assert.match(read("studio-truth.mjs"), /Boost is non-refundable once delivered/);
  // V16 hero dropped the old guest-tries stat; guest truth kept as CTA + trust strip.
  assert.match(index, /Try 6 Free Tools — No Sign-up/);
  assert.match(index, /Guest-Open Live Demos<\/strong> — 6 tools, no sign-up/);
  const ld = [...pricing.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map(m => JSON.parse(m[1]));
  const graph = ld.flatMap(x => x["@graph"] || [x]);
  const app = graph.find(x => x["@type"] === "SoftwareApplication");
  assert.ok(app, "SoftwareApplication offers on pricing");
  assert.equal(app.offers.length, 9);
  assert.ok(app.offers.every(o => o.priceCurrency === "USD"));
  assert.doesNotMatch(read("sitemap.xml"), /<lastmod>2026-12-23<\/lastmod>/);
  assert.match(read("contact.html"), /Contact Support & Billing \| JEVEXA/);
});

test("r55 asset version bumped", () => {
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r180-20270102"/);
});
