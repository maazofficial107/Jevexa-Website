// Fix batch 2026-12-23 (frontend): login plan summary, false offline banner,
// annual credits wording, checkout plan-change portal UI, sitemap/sameAs,
// fractional_credits.sql deprecation guard, CI workflow.
// Static-pattern tests plus extraction of the pure helper functions, matching
// the existing tests/ style (readFileSync + assert.match).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const scriptJs = readFileSync("script.js", "utf8");
const indexHtml = readFileSync("index.html", "utf8");
const pricingHtml = readFileSync("pricing.html", "utf8");
const sitemapXml = readFileSync("sitemap.xml", "utf8");
const fractionalSql = readFileSync("supabase/migrations/fractional_credits.sql", "utf8");

function extractBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  assert.ok(start !== -1 && end > start, `markers ${startMarker} .. ${endMarker} must exist`);
  return source.slice(start + startMarker.length, end);
}

// ---- FIX 1: login plan summary -------------------------------------------

test("FIX1: auth dialog has a hidden plan-summary element wired to sync", () => {
  assert.match(indexHtml, /id="authCheckoutPlanSummary"[^>]*hidden/);
  assert.match(scriptJs, /function syncAuthCheckoutPlanSummary\(\)/);
  // Synced whenever the modal opens and whenever login/signup mode changes.
  assert.match(scriptJs, /function showLoginModal\(\) \{[^}]*syncAuthCheckoutPlanSummary\(\);/s);
  assert.match(scriptJs, /function syncAuthModeUI\(\) \{\s*syncAuthCheckoutPlanSummary\(\);/);
  // Param data is only ever written via textContent, never innerHTML.
  assert.match(scriptJs, /summaryEl\.textContent = text/);
  assert.doesNotMatch(scriptJs, /summaryEl\.innerHTML/);
});

test("FIX1: summary text is whitelist-only with unchanged prices/credits", () => {
  const code = extractBetween(
    scriptJs,
    "// [fix-2026-12-23:checkout-plan-summary:start]",
    "// [fix-2026-12-23:checkout-plan-summary:end]"
  );
  const getText = new Function(`${code}; return getCheckoutPlanSummaryText;`)();

  assert.equal(getText("lite:monthly"), "Lite Plan — Monthly · $5.00/month · 1,000 credits/month, reset monthly");
  assert.equal(getText("pro:monthly"), "Pro Plan — Monthly · $15.00/month · 3,500 credits/month, reset monthly");
  assert.equal(getText("max:monthly"), "Max Plan — Monthly · $29.00/month · 7,500 credits/month, reset monthly");
  assert.equal(getText("ultra:monthly"), "Ultra Plan — Monthly · $49.00/month · 15,000 credits/month, reset monthly");
  assert.equal(getText("lite:annual"), "Lite Plan — Annual · $48.00/year · 1,000 credits/month, reset monthly");
  assert.equal(getText("pro:annual"), "Pro Plan — Annual · $144.00/year · 3,500 credits/month, reset monthly");
  assert.equal(getText("max:annual"), "Max Plan — Annual · $278.00/year · 7,500 credits/month, reset monthly");
  assert.equal(getText("ultra:annual"), "Ultra Plan — Annual · $470.00/year · 15,000 credits/month, reset monthly");

  // Invalid / hostile params show nothing (no XSS via plan name).
  for (const bad of [
    null, undefined, "", "pack:unknown", "lite:yearly", "LITE:monthly",
    "lite:monthly:extra", "<script>alert(1)</script>:monthly",
    "lite:<img src=x onerror=alert(1)>", "free:monthly", " lite:monthly ",
  ]) {
    assert.equal(getText(bad), "", `expected empty summary for ${JSON.stringify(bad)}`);
  }
});

// ---- FIX 2: false offline banner ------------------------------------------

test("FIX2: offline is only confirmed when navigator offline AND probe fails", () => {
  const code = extractBetween(
    scriptJs,
    "// [fix-2026-12-23:offline-confirmation:start]",
    "// [fix-2026-12-23:offline-confirmation:end]"
  );
  const shouldConfirmOffline = new Function(`${code}; return shouldConfirmOffline;`)();

  assert.equal(shouldConfirmOffline({ navigatorOnLine: false, probeFailed: true }), true);
  // The confirmed-live bug: probe failures while the browser is online.
  assert.equal(shouldConfirmOffline({ navigatorOnLine: true, probeFailed: true }), false);
  assert.equal(shouldConfirmOffline({ navigatorOnLine: false, probeFailed: false }), false);
  assert.equal(shouldConfirmOffline({ navigatorOnLine: true, probeFailed: false }), false);
  assert.equal(shouldConfirmOffline({}), false);
  assert.equal(shouldConfirmOffline(), false);
});

test("FIX2: no probe-failure-count path can show the banner while online", () => {
  // The old "3 consecutive probe failures => offline" branch is gone.
  assert.doesNotMatch(scriptJs, /consecutiveProbeFailures >= 3/);
  // Hard guard inside setOnlineState: never offline while navigator online.
  assert.match(
    scriptJs,
    /if \(!normalized && typeof navigator !== 'undefined' && navigator\.onLine !== false\) \{\s*normalized = true;/
  );
  // Starts optimistic; initial navigator reading alone cannot show banner.
  assert.match(scriptJs, /let onlineState = true;/);
  // isOnline reports confirmed state only, not raw navigator.onLine.
  assert.match(scriptJs, /isOnline\(\) \{[^}]*return onlineState;/s);
  // Auto-hide immediately on 'online' event and on reported success.
  assert.match(scriptJs, /function handleOnline\(\) \{[^}]*setOnlineState\(true/s);
  assert.match(scriptJs, /reportSuccess\(\) \{[^}]*setOnlineState\(true/s);
  // Genuine offline still works: offline event -> delayed probe -> confirm.
  assert.match(scriptJs, /window\.addEventListener\('offline', handleOffline\)/);
  assert.match(scriptJs, /window\.addEventListener\('online', handleOnline\)/);
  assert.match(scriptJs, /shouldConfirmOffline\(\{/);
});

// ---- FIX 3: annual credits wording ----------------------------------------

test("FIX3: annual wording says credits reset monthly, numbers unchanged", () => {
  for (const [credits, annual] of [["1,000", "12,000"], ["3,500", "42,000"], ["7,500", "90,000"], ["15,000", "180,000"]]) {
    assert.ok(indexHtml.includes(`${credits} credits/month, reset monthly (${annual} over a year)`), `index ${credits}`);
    assert.ok(pricingHtml.includes(`credits / month, reset monthly (${annual} over a year)`), `pricing ${credits}`);
  }
  // No upfront-annual-balance phrasing remains on either page.
  assert.doesNotMatch(indexHtml, /credits annually/);
  assert.doesNotMatch(indexHtml, /· (12,000|42,000|90,000|180,000) credits\)/);
  assert.doesNotMatch(pricingHtml, /credits\/yr/);
  assert.doesNotMatch(pricingHtml, /\(\d[\d,]*\/yr\)/);
  assert.match(pricingHtml, /yearly total is not granted upfront/);
  assert.match(pricingHtml, /Total over a year \(granted monthly\)/);
});

// ---- FIX 4: checkout plan-change portal UI --------------------------------

test("FIX4: 409 plan-change codes route to billing portal, no duplicate checkout", () => {
  const code = extractBetween(
    scriptJs,
    "// [fix-2026-12-23:plan-change-portal:start]",
    "// [fix-2026-12-23:plan-change-portal:end]"
  );
  const { isPlanChangePortalResult, getPlanChangePortalMessage } = new Function(
    `${code}; return { isPlanChangePortalResult, getPlanChangePortalMessage };`
  )();

  assert.equal(isPlanChangePortalResult(409, { code: "plan_change_via_portal" }), true);
  assert.equal(isPlanChangePortalResult(409, { code: "subscription_already_active" }), true);
  assert.equal(isPlanChangePortalResult(200, { code: "plan_change_via_portal" }), false);
  assert.equal(isPlanChangePortalResult(409, { code: "something_else" }), false);
  assert.equal(isPlanChangePortalResult(409, null), false);

  assert.match(
    getPlanChangePortalMessage({ code: "plan_change_via_portal", currentPlan: "lite", requestedPlan: "pro" }),
    /active Lite plan.*switch to Pro.*billing portal.*no new checkout/
  );
  assert.match(
    getPlanChangePortalMessage({ code: "subscription_already_active", currentPlan: "max" }),
    /Max plan is already active.*no duplicate checkout/
  );
  // Server message wins; hostile plan names never reach the message.
  assert.equal(getPlanChangePortalMessage({ code: "plan_change_via_portal", message: "Use the portal." }), "Use the portal.");
  assert.doesNotMatch(
    getPlanChangePortalMessage({ code: "plan_change_via_portal", currentPlan: "<b>x</b>", requestedPlan: "pro" }),
    /<b>/
  );

  // Wiring: r138 audit fix removed script.js's direct checkout-session
  // fetch (it bypassed the charge declaration/ack/host guard); plan
  // CTAs now route through /checkout, which handles the 409 portal
  // codes. The prompt helpers remain for the portal flow.
  assert.ok(!scriptJs.includes("fetch('/api/billing/checkout'"));
  assert.match(scriptJs, /openActivationModal\(planButton\.dataset\.plan, cycle\);/);
  assert.match(scriptJs, /Manage plan in billing portal/);
  assert.match(scriptJs, /fetch\('\/api\/billing\/polar\/portal'/);
  assert.match(scriptJs, /window\.JEVEXA_SHOW_PLAN_CHANGE_PORTAL_PROMPT = showPlanChangePortalPrompt;/);
});

// ---- FIX 5: small items ----------------------------------------------------

test("FIX5a: sitemap core pages refreshed, blog dates not fabricated", () => {
  const lastmod = (loc) => {
    const m = sitemapXml.match(new RegExp(`<loc>${loc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</loc>\\s*<lastmod>([^<]+)</lastmod>`));
    assert.ok(m, `sitemap entry for ${loc}`);
    return m[1];
  };
  assert.equal(lastmod("https://jevexaai.com/"), "2027-01-02"); // UltraMax 2027-01-02 roster/analytics/i18n update
  assert.equal(lastmod("https://jevexaai.com/pricing"), "2027-01-02"); // UltraMax 2027-01-02
  for (const tool of ["ai-chatbot", "content-generator", "ocr-extractor", "social-media-assistant",
    "business-analytics", "team-admin", "workflow-automation", "data-management", "mini-crm", "outreach-generator"]) {
    assert.equal(lastmod(`https://jevexaai.com/tools/${tool}`), "2027-01-02", tool); // UltraMax 2027-01-02
  }
  // Blog lastmod = article dateModified (r54 F13), not fabricated.
  assert.equal(lastmod("https://jevexaai.com/blog/invoice-ocr-without-invented-totals"), "2026-12-10");
  assert.equal(lastmod("https://jevexaai.com/blog/understanding-jevexa-credits"), "2026-12-24");
});

test("FIX5b: Organization sameAs matches footer profile URLs", () => {
  for (const url of [
    "https://www.youtube.com/@JevexaAI",
    "https://www.facebook.com/jevexaai/",
    "https://www.instagram.com/jevexaai/",
    "https://www.tiktok.com/@jevexaai",
    "https://x.com/jevexaai",
  ]) {
    assert.ok(indexHtml.includes(`"sameAs"`), "sameAs present");
    assert.ok(indexHtml.includes(url), `sameAs/footer URL ${url}`);
  }
  const org = indexHtml.match(/"@type": "Organization"[^}]*"sameAs": \[([^\]]+)\]/);
  assert.ok(org, "sameAs inside Organization structured data");
  assert.equal((org[1].match(/https:\/\//g) || []).length, 5);
});

test("FIX5c: fractional_credits.sql cannot regress the computed hold", () => {
  assert.match(fractionalSql, /DEPRECATED \/ DO NOT RE-APPLY/);
  assert.match(fractionalSql, /raise exception 'fractional_credits\.sql is deprecated and must not be re-applied after 20261221000200/);
  assert.match(fractionalSql, /version >= '20261221000200'/);
  assert.match(fractionalSql, /p\.prosrc like '%v_search_count%'/);
  // Guard runs before the legacy transaction body.
  assert.ok(fractionalSql.indexOf("$jevexa_deprecated_guard$") < fractionalSql.indexOf("\nbegin;"));
});

test("FIX5d: CI workflow ready to add runs npm test on push/PR with no secrets or deploy", () => {
  // The assistant's GitHub integration cannot push .github/workflows/*
  // (403 Resource not accessible by integration), so the workflow lives at
  // docs/ci-workflow.yml until the owner copies it to .github/workflows/ci.yml
  // in VS Code/GitHub web. CI does not run until then; validate whichever
  // location exists so the suite stays honest and green.
  const ciPath = existsSync(".github/workflows/ci.yml")
    ? ".github/workflows/ci.yml"
    : "docs/ci-workflow.yml";
  assert.ok(existsSync(ciPath), `${ciPath} exists`);
  const ci = readFileSync(ciPath, "utf8");
  assert.match(ci, /on:\s*\n\s*push:/);
  assert.match(ci, /pull_request:/);
  assert.match(ci, /actions\/setup-node@v4/);
  assert.match(ci, /run: npm test/);
  assert.doesNotMatch(ci, /secrets\./);
  assert.doesNotMatch(ci, /deploy/i);
});
