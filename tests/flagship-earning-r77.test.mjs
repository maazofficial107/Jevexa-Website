import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { generateContextualSupportResponse } from "../worker.js";

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("r77: support Boost+refund answer covers both policies (EN + Roman Urdu)", () => {
  const en = generateContextualSupportResponse("Can I get a refund for a Boost pack?");
  assert.match(en, /Mini Boost \$5 for 750/);
  assert.match(en, /non-refundable once delivered/);
  assert.match(en, /7 days/);
  assert.match(en, /10%/);
  assert.match(en, /\/refund-policy/);
  const ru = generateContextualSupportResponse("Boost pack ka refund mil sakta hai kya?");
  assert.match(ru, /non-refundable/);
  assert.match(ru, /7 din/);
  assert.match(ru, /10%/);
  // Plain Boost question still gets the packs answer without refund noise.
  const plain = generateContextualSupportResponse("What are the Boost top-up packs?");
  assert.match(plain, /750 credits/);
  assert.doesNotMatch(plain, /non-refundable/);
  // Client fallback carries the same combined branch.
  const support = read("support.js");
  assert.match(support, /boost\|top\[ -\]\?up\|extra credits\/i\.test\(q\) && \/refund/);
  assert.match(support, /Boost credits are non-refundable once delivered/);
});

test("r77/r164: checkout summary shows team seats for plans and Boost", () => {
  const html = read("checkout.html");
  assert.match(html, /Team Seats/);
  assert.match(html, /id="summarySeats"/);
  const js = read("checkout.js");
  assert.match(js, /text\('summarySeats', key === 'ultra' \? '250 roster entries \(not 250 login accounts; credits stay in the owner wallet\)' : plan\.teamSeats \+ ' team seats \(owner included\)'\)/);
  assert.match(js, /text\('summarySeats', 'Unchanged — current plan team seats'\)/);
});

test("r77: no 'all workspaces unlocked' overclaim; guest limits on homepage cards", () => {
  for (const f of ["worker.js", "contact.html", "media-kit.html", "media-kit.json"]) {
    assert.doesNotMatch(read(f), /unlocks all (?:10|ten) (?:workspaces|tools)/, f);
    assert.doesNotMatch(read(f), /All 10 workspaces unlocked/, f);
  }
  assert.match(read("worker.js"), /All 10 workspaces open on Free \(paid plans unlock stronger engines/);
  const index = read("index.html");
  assert.match(index, /Guest: paste text\/CSV\/JSON; image\/PDF OCR needs free sign-in/);
  assert.match(index, /Guest: local drafting; Cloud AI needs free sign-in/);
  assert.match(index, /Guest: local KPI calculator; AI narrative needs sign-in/);
  assert.match(index, /Free local cleaning in your browser — CSV, JSON, XLSX, no credits/);
  assert.doesNotMatch(index, /full plan detail is in Pricing below/);
  // V16 hero dropped the wallet summary line; pricing route is the
  // hero "See plans" CTA instead (full detail still on /pricing).
  assert.match(index, /href="\/pricing" class="btn btn-secondary btn-hero-explore"><span>See plans<\/span>/);
});

test("r77: privacy names Cloudflare Insights; media kit identity + dates fresh", () => {
  const privacy = read("privacy-policy.html");
  assert.match(privacy, /Cloudflare Web Analytics \(Cloudflare Insights\)/);
  assert.match(privacy, /Last Updated: December 30, 2026/);
  const kit = read("media-kit.html");
  assert.match(kit, /Muhammad Maaz, Owner &amp; Founder of JEVEXA AI — JEVEXA \(Individual \/ Sole Proprietorship\), Yazman, Punjab, Pakistan/);
  assert.match(kit, /Updated 2026-12-31/);
  assert.match(kit, /captured 2026-12-24/); // screenshot date stays honest
  assert.match(kit, /illustrative example outputs, not customer reviews or ratings/);
  const kitJson = JSON.parse(read("media-kit.json"));
  assert.equal(kitJson.last_updated, "2026-12-31");
  assert.equal(kitJson.brand.founder, "Muhammad Maaz");
  assert.equal(kitJson.brand.location, "Yazman, Punjab, Pakistan");
});

test("r77: migration README counts/rates/production state corrected", () => {
  const readme = read("supabase/migrations/README.md");
  assert.match(readme, /\*\*47 numbered migrations\*\*/);
  assert.match(readme, /Canonical sequence \(47 migrations\)/);
  assert.match(readme, /#1–#47 are all applied live/);
  assert.match(readme, /20261231000300_crm_email_flagship/);
  assert.match(readme, /20261231000400_workflow_persistence/);
  assert.match(readme, /#45 guest device\+IP claim\s+applied/);
  assert.match(readme, /renumbered\s+to #45/);
  assert.match(readme, /#46[\s\S]{0,160}20261231000600/);
  assert.match(readme, /#46 team invites APPLIED 2027-01-01 in\s+r164[\s\S]{0,300}verified logical backup/);
  assert.match(readme, /active engine rates 1\.00\/2\.50\/5\.00\/8\.00/);
  assert.doesNotMatch(readme, /27 numbered|27 migrations|2\.50\/8\.00\/8\.00/);
  assert.match(readme, /#29[\s\S]{0,300}applied/i);
  assert.match(readme, /never re-apply #37\/#38/);
});

test("r77: auth runs before large body read on chat + quote; reserve overflow + under-hold guard", () => {
  const worker = read("worker.js");
  const quote = worker.slice(worker.indexOf("async function handleCreditQuote"), worker.indexOf("async function handleCreditQuote") + 2600);
  assert.ok(quote.indexOf("getAuthenticatedUser") < quote.indexOf("readRequestJson(request, 32"), "quote auth-first");
  const chatStart = worker.indexOf("async function handleChat");
  const chat = worker.slice(chatStart, chatStart + 3400);
  assert.ok(chat.indexOf("getAuthenticatedUser") < chat.indexOf("readRequestJson(request, 32"), "chat auth-first");
  assert.match(worker, /scaledFallbackTokens/);
  assert.match(worker, /p_estimated_tokens: Math\.min\(200000, scaledFallbackTokens\)/);
  assert.match(worker, /fallbackOverflowCredits/);
  assert.match(worker, /Credit reservation under-held/);
  assert.match(worker, /reservation\.reserved_credits < expectedHold - 0\.02/);
});

test("r77: tool pages cross-link related tools + samples; perf fetchpriority; dates aligned", () => {
  const worker = read("worker.js");
  assert.match(worker, /TOOL_RELATED_LINKS/);
  assert.match(worker, /Related: \$\{escapeHtml\(label\)\}/);
  assert.match(worker, /href="\/\#samples"/);
  const index = read("index.html");
  for (const name of ["boost", "content", "premium", "support", "flagship-anim"]) {
    assert.match(index, new RegExp(`js/${name}\\.min\\.js\\?v=r174-20270102" fetchpriority="low"`), name);
  }
  const credits = read("blog/understanding-jevexa-credits.html");
  assert.match(credits, /article:modified_time" content="2026-12-24"/);
  assert.match(credits, /datetime="2026-12-24">Dec 24, 2026/);
  const sitemap = read("sitemap.xml");
  assert.match(sitemap, /privacy-policy<\/loc>\s*<lastmod>2026-12-31/);
  assert.match(sitemap, /invoice-ocr-without-invented-totals<\/loc>\s*<lastmod>2026-12-10/);
  assert.match(sitemap, /understanding-jevexa-credits<\/loc>\s*<lastmod>2026-12-24/);
  assert.match(sitemap, /media-kit<\/loc>\s*<lastmod>2026-12-31/);
});
