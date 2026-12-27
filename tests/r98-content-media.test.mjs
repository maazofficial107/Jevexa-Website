// r98 Area D: duplicate-claim caps, proof-video copy, settings persistence
// label, media loading attributes, sitemap lastmod. Prices/credits truth is
// pinned by existing suites; this file only caps repetition.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const index = read("index.html");
const pricing = read("pricing.html");
const sitemap = read("sitemap.xml");
const count = (html, re) => (html.match(re) || []).length;

test("r98 D3: email-support 24h claim is capped per page, canonical copy kept", () => {
  // index: FAQ schema + pricing terms + FAQ + contact info (hero stat and
  // post-submit success message use different wording).
  assert.ok(count(index, /Email Support: Response within 24 hours \(Mon–Sat\)/g) <= 4);
  assert.match(index, /Email Support: Response within 24 hours \(Mon–Sat\) on every plan/);
  // pricing: one canonical banner only.
  assert.equal(count(pricing, /Email Support: Response within 24 hours \(Mon–Sat\)/g), 1);
});

test("r98 D3: 100-credit claim capped; trust section no longer repeats pricing list", () => {
  assert.ok(count(index, /100 (?:one-time )?(?:welcome )?credits|100 Credits/g) <= 9);
  assert.ok(count(pricing, /100 (?:one-time )?(?:welcome )?credits/g) <= 10);
  assert.doesNotMatch(index, /Lite 1,000, Pro 3,500, Max 7,500, and Ultra 15,000 credits per month/);
  assert.match(index, /Published Allowances You Can Verify/);
  // Canonical instances remain findable.
  assert.match(index, /100 one-time welcome credits \(no monthly reset\)/);
  assert.match(pricing, /100 one-time welcome credits \(no monthly reset\)/);
});

test("r98 D3: Boost/metering explainers shortened on index, full text canonical on pricing", () => {
  const indexBoost = index.match(/<p class="boost-vs-lite">[\s\S]*?<\/p>/)[0];
  const pricingBoost = pricing.match(/<p class="boost-vs-lite">[\s\S]*?<\/p>/)[0];
  assert.ok(indexBoost.length < pricingBoost.length, "index Boost explainer is the short form");
  for (const needle of ["750 credits for $5", "2,000 credits for $10", "5,500 credits for $25"])
    assert.ok(indexBoost.includes(needle), needle);
  assert.match(pricing, /What credits get you/);
  assert.match(pricing, /<strong>1 credit = 1,000 tokens<\/strong>/);
  assert.match(index, /What credits get you — usage examples/);
  assert.match(index, /image generation coming soon \(planned Standard 12 credits paid \/ Quality 45 credits Pro\+/);
});

test("r98 proof video: 10-samples caption, honest labelling, preload none + dimensions", () => {
  assert.match(index, /Ten labelled tool samples are shown below\. Illustrative samples — example outputs, not customer reviews\./);
  assert.match(index, /Illustrative samples — try each tool with your own input/);
  assert.match(index, /No reviews yet — be the first/);
  assert.doesNotMatch(index, /Five labelled/);
  const video = index.match(/<video[^>]*jevexa-proof-poster\.webp[^>]*>/)[0];
  assert.match(video, /preload="none"/);
  assert.doesNotMatch(video, /loading=/); // r98j: loading is invalid on <video>; preload="none" does the work
  assert.match(video, /width="540" height="960"/);
});

test("r98 M7 label: chat settings and memory state same-device persistence", () => {
  assert.match(index, /chat-custom-subtitle">[^<]*Saved on this device\/browser/);
  assert.match(index, /persist across chats for your signed-in account/); // r98 chatbot round: memories cloud-sync for signed-in users; old device-only copy was wrong
  assert.doesNotMatch(index, /persist across all chats so/);
});

test("r98 D7: icon images carry srcset/sizes; chat sidebar logo is eager", () => {
  const sidebar = index.match(/<img src="\/assets\/icon-192\.png"[^>]*width="44"[^>]*>/)[0];
  assert.match(sidebar, /loading="eager"/);
  assert.match(sidebar, /srcset="\/assets\/icon-192\.png 192w, \/assets\/icon-512\.png 512w" sizes="44px"/);
  assert.match(index, /class="studio-logo" src="\/assets\/icon-512\.webp" srcset="[^"]+" sizes="40px"/);
  assert.match(index, /sizes="128px"[^>]*alt="Jevexa Ultra"/);
});

test("r98 annual label: badge is a sibling of the label span, hooks intact", () => {
  assert.match(pricing, /data-billing="annual" aria-pressed="false"><span class="billing-btn-label">Annual Plan<\/span> <span class="save-badge">Save 20%<\/span><\/button>/);
  assert.match(pricing, /data-billing="monthly" aria-pressed="true"><span class="billing-btn-label">Monthly Plan<\/span><\/button>/);
});

test("r98 D1 badges: no LIVE WORKSPACE / Live AI Tool repeats, tool titles un-gradiented", () => {
  assert.equal(count(index, /LIVE WORKSPACE(?!S)/g), 0);
  assert.equal(count(index, /Live AI Tool/g), 0);
  for (const id of ["contentToolTitle", "crmToolTitle", "outreachToolTitle", "ocrToolTitle",
    "socialToolTitle", "analyticsToolTitle", "teamToolTitle", "workflowsToolTitle", "dataToolTitle"]) {
    const h2 = index.match(new RegExp(`<h2 class="section-title" id="${id}">[\\s\\S]*?</h2>`))[0];
    assert.doesNotMatch(h2, /gradient-text/, id);
  }
  // Honest connection status badge remains in workspace headers.
  assert.ok(count(index, /data-jevexa-conn-badge/g) >= 3);
});

test("r98 D7 sitemap: homepage, pricing and tool URLs bumped to 2026-12-27", () => {
  for (const loc of ["/", "/pricing", "/tools/ai-chatbot", "/tools/content-generator",
    "/tools/ocr-extractor", "/tools/social-media-assistant", "/tools/business-analytics",
    "/tools/team-admin", "/tools/workflow-automation", "/tools/data-management",
    "/tools/mini-crm", "/tools/outreach-generator"]) {
    const entry = sitemap.match(new RegExp(
      `<loc>https://jevexaai\\.com${loc.replace(/\//g, "\\/")}</loc>\\s*<lastmod>([^<]+)</lastmod>`));
    assert.ok(entry, loc);
    assert.equal(entry[1], ["/", "/pricing"].includes(loc) ? "2026-12-28" : "2026-12-27", loc); // r98n changed pages
  }
  assert.equal(count(sitemap, /<url>/g), 30);
});
