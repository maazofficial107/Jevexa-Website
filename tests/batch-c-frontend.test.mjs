import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { PLANS_TRUTH, BOOST_PACKS, DEFAULT_CHECKOUT_PLAN, JEVEXA_TRUTH } from "../studio-truth.mjs";
import { handleAdminTelemetrySummary } from "../telemetry.mjs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const fmt = n => n.toLocaleString("en-US");

test("batch C: prices/credits unchanged, no static PKR rate (r136 live rates), Lite default", () => {
  assert.equal("pkrPerUsd" in JEVEXA_TRUTH, false);
  assert.equal(DEFAULT_CHECKOUT_PLAN, "lite");
  const expect = { lite: [5, 48, 1000], pro: [15, 144, 3500], max: [29, 278, 7500], ultra: [49, 470, 15000] };
  for (const [k, [m, a, c]] of Object.entries(expect)) {
    assert.equal(PLANS_TRUTH[k].monthlyPrice, m, k);
    assert.equal(PLANS_TRUTH[k].annualPrice, a, k);
    assert.equal(PLANS_TRUTH[k].monthlyCredits, c, k);
  }
  assert.equal(PLANS_TRUTH.free.welcomeCredits, 100);
  assert.deepEqual(Object.values(BOOST_PACKS).map(p => [p.cents, p.credits]),
    [[500, 750], [1000, 2000], [2500, 5500]]);
});

test("batch C: cold checkout defaults to Lite, conversion via live currency API only", () => {
  const checkout = read("checkout.js");
  assert.match(checkout, /defaultCheckoutPlan/);
  assert.doesNotMatch(checkout, /params\.get\('plan'\) \|\| 'pro'/);
  assert.doesNotMatch(checkout, /price \* 280/);
  assert.doesNotMatch(checkout, /pkrPerUsd/);
  assert.match(checkout, /window\.JEVEXA_CURRENCY/);
});

test("batch C: script.js pricing derives from JEVEXA_TRUTH, currency live only", () => {
  const script = read("script.js");
  assert.match(script, /JEVEXA_TRUTH\?\.plans/);
  assert.doesNotMatch(script, /pkrPerUsd/);
  assert.match(script, /window\.JEVEXA_CURRENCY/);
  assert.doesNotMatch(script, /PKR_REFERENCE_RATE = 280/);
  assert.doesNotMatch(script, /monthlyPrice: 5, annualPrice: 48/);
  assert.doesNotMatch(script, /\(~280 PKR\/USD\)/);
});

test("batch C: static pricing fallback in index+pricing matches truth (drift lock)", () => {
  const index = read("index.html"), pricing = read("pricing.html");
  // r136: static fallback is USD-only (converted figures come from
  // live rates at runtime); no static PKR estimate may reappear.
  for (const html of [index, pricing]) {
    assert.doesNotMatch(html, /~PKR [\d,]+ est\./);
    assert.doesNotMatch(html, /\(~280 PKR\/USD\)/);
    assert.match(html, /data-currency-select/);
    assert.match(html, /data-currency-honesty[^>]*>Prices in USD — charged in USD\./);
  }
  for (const plan of Object.values(PLANS_TRUTH).filter(p => p.monthlyPrice > 0)) {
    // index card fallback
    assert.ok(index.includes(`${fmt(plan.monthlyCredits)} credits/month, reset monthly`), `index credits ${plan.key}`);
    assert.ok(index.includes(`Choose ${plan.name} — $${plan.monthlyPrice}/mo`), `index CTA ${plan.key}`);
    // pricing page fallback (amounts + annual-note data attributes)
    assert.ok(pricing.includes(`data-monthly="$${plan.monthlyPrice}" data-annual="$${plan.annualPrice}"`), `pricing amount ${plan.key}`);
    assert.ok(pricing.includes(`data-monthly="${fmt(plan.monthlyCredits)} credits/mo"`), `pricing note ${plan.key}`);
    assert.ok(pricing.includes(`Annual: $${plan.annualPrice}/yr billed yearly · ${fmt(plan.monthlyCredits)} credits/month, reset monthly`), `pricing annual ${plan.key}`);
  }
  for (const pack of Object.values(BOOST_PACKS)) {
    assert.ok(index.includes(`<strong>${fmt(pack.credits)}</strong> credits`), `index boost ${pack.name}`);
    assert.ok(pricing.includes(`<strong>${fmt(pack.credits)}</strong> credits`), `pricing boost ${pack.name}`);
  }
  // pricing page hydrates from truth instead of literal price maps
  assert.match(pricing, /studio-truth\.min\.js/);
  assert.match(pricing, /JEVEXA_TRUTH\?\.plans/);
  assert.doesNotMatch(pricing, /lite: \['\$5\/mo', '\$48\/yr'\]/);
});

test("batch C: hero guest CTA is primary, signup secondary, explore kept", () => {
  const index = read("index.html");
  const hero = index.slice(index.indexOf('class="hero-ctas"'), index.indexOf("flagship-preview"));
  // r117 supersedes the old hero: primary tries the 6 guest tools,
  // secondary opens the chatbot, duplicate explore link removed.
  assert.ok(hero.indexOf("Try 6 Free Tools — No Sign-up") > -1);
  assert.ok(hero.indexOf("Try 6 Free Tools — No Sign-up") < hero.indexOf("Open AI Chatbot"));
  assert.ok(hero.indexOf("Open AI Chatbot") < hero.indexOf("Sign Up Free — 100 Credits"));
  assert.match(hero, /href="#features"[^>]*data-hero-primary-cta/);
  assert.match(hero, /href="\/tools\/ai-chatbot"[^>]*data-hero-chatbot-cta/);
  assert.doesNotMatch(hero, /Explore Live Tools/);
  assert.doesNotMatch(hero, /Try free — no sign-up/);
});

test("batch C: aria label-in-name + locked web search state", () => {
  const index = read("index.html"), credits = read("credits.js");
  assert.match(index, /id="chatSidebarCloseChatBtn" aria-label="Back to Studio"/);
  assert.match(index, /aria-label="Chats — toggle sidebar drawer"/);
  assert.match(index, /id="ocrClearFileBtn" aria-label="Clear — remove attached file"/);
  assert.doesNotMatch(index, /feature-try-link[^>]*role="button"/);
  assert.match(index, /id="chatWebSearchBtn"[^>]*aria-disabled="true" data-locked="true"/);
  assert.match(credits, /btn\.setAttribute\('aria-disabled', String\(!allowed\)\)/);
});

test("batch C: mobile hero/composer CSS + PKR wrap + tap targets", () => {
  const flagship = read("flagship.css"), chat = read("chat-flagship.css");
  assert.match(flagship, /\.hero-visual,\.jv-hero-flow\{display:none!important\}/);
  assert.doesNotMatch(flagship, /\.pkr-estimate-note\{[^}]*white-space:nowrap/);
  assert.match(flagship, /\.logo\{min-height:44px\}/);
  assert.match(chat, /@media\(max-width:430px\)/);
  assert.match(chat, /#chatThinkingTrigger svg\{display:none!important\}/);
  assert.match(chat, /\.chat-history-view-all\{min-height:44px\}/);
});

test("batch C: CSS budgets do not grow (animation count, bundle, critical)", () => {
  const styles = read("styles.css");
  const infinite = (styles.match(/infinite/g) || []).length;
  assert.ok(infinite <= 56, `styles.css infinite animations ${infinite} > 56 budget`);
  const bundle = statSync(new URL("../assets/bundle.min.css", import.meta.url)).size;
  // r147: icons split to async icons.min.css; bundle 587084 -> 490047.
  // Ceiling lowered to lock the gain. Same ceiling in technical-seo/r98j.
  assert.ok(bundle <= 495_000, `bundle.min.css ${bundle} > 495000 budget`);
  for (const page of ["index.html", "pricing.html", "checkout.html", "about.html", "contact.html"]) {
    const m = read(page).match(/<style id="critical-css">([\s\S]*?)<\/style>/);
    assert.ok(m && m[1].length <= 16_304, `${page} critical CSS grew`);
  }
});

test("batch C: admin telemetry totals carry the full funnel", async () => {
  const res = await handleAdminTelemetrySummary(
    new Request("https://jevexaai.com/api/admin/telemetry?days=30"),
    { JEVEXA_TELEMETRY_ENABLED: "true" },
    {
      authorizeAdmin: async () => ({}),
      config: () => ({}),
      rpc: async () => ({ ok: true, json: async () => ({ totals: { pageViews: 3, signupsCompleted: 2, checkoutReturnedSuccess: 1 } }) }),
      json: (body, status = 200) => new Response(JSON.stringify(body), { status })
    }
  );
  const body = await res.json();
  assert.equal(body.totals.pageViews, 3);
  assert.equal(body.totals.signupsCompleted, 2);
  assert.equal(body.totals.upgradesCompleted, 0);
  assert.equal(body.totals.purchasesCompleted, 0);
  assert.equal(body.totals.checkoutReturned, 0);
  assert.equal(body.totals.checkoutReturnedSuccess, 1);
  const d1 = read("d1-archive.mjs");
  for (const key of ["signupsCompleted: counts.signup_completed", "upgradesCompleted: counts.upgrade_completed",
    "purchasesCompleted: counts.purchase_completed", "checkoutReturned: counts.checkout_returned"])
    assert.ok(d1.includes(key), key);
});

test("batch C: Polar purchase/upgrade telemetry only on first grant", () => {
  const polar = read("polar.mjs");
  assert.match(polar, /recordServerTelemetryEvent\(env, "purchase_completed",\s*\n?\s*\{ pack,/);
  assert.match(polar, /recordServerTelemetryEvent\(env, "upgrade_completed"/);
  assert.match(polar, /result\.ok && !result\.duplicate && event\.type === "order\.paid"/);
  assert.match(polar, /billing_reason === "subscription_create"/);
});

test("batch C: samples before pricing, honest reviews, founder + support intact", () => {
  const index = read("index.html");
  assert.ok(index.indexOf('id="samples"') < index.indexOf('id="pricing"'));
  assert.match(index, /No reviews yet/);
  assert.match(index, /Illustrative samples/);
  assert.match(index, /Muhammad Maaz/);
  assert.match(index, /support@jevexaai\.com/);
});
