// r76 regression: flagship samples section + honest early-users upgrade.
// Samples are illustrative example outputs, never reviews: no fake
// testimonials, star ratings, customer counts or Review schema may appear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const indexHtml = readFileSync("index.html", "utf8");
const animCss = readFileSync("flagship-anim.css", "utf8");
const animJs = readFileSync("flagship-anim.js", "utf8");

const TOOLS = [
  "ai-chat", "content-generation", "document-ocr", "social-media",
  "business-analytics", "data-management", "team-admin",
  "workflow-automation", "mini-crm", "email-outreach"
];

test("samples section sits after the tools and before pricing", () => {
  const samples = indexHtml.indexOf('id="samples"');
  const pricing = indexHtml.indexOf('id="pricing"');
  const features = indexHtml.indexOf('id="features"');
  assert.ok(features > -1 && samples > features, "samples after tools grid");
  assert.ok(pricing > samples, "samples before pricing");
  assert.match(indexHtml, /Real Work In\. <span class="gradient-text">Useful Output Out\.<\/span>/);
});

test("all 10 tool sample cards are crawlable HTML with input and output", () => {
  const cards = indexHtml.match(/class="jv-sample-card"/g) || [];
  assert.equal(cards.length, 10);
  for (const tool of TOOLS) {
    assert.match(indexHtml, new RegExp(`data-sample-tool="${tool}"`), tool);
  }
  assert.equal((indexHtml.match(/jv-sample-label">You give</g) || []).length, 10);
  assert.equal((indexHtml.match(/jv-sample-label">JEVEXA produces</g) || []).length, 10);
  for (const cat of ["Create", "Work", "Grow"]) {
    assert.match(indexHtml, new RegExp(`data-sample-category="${cat}"`));
    assert.match(indexHtml, new RegExp(`data-sample-filter="${cat}"[^>]*aria-pressed="false"`));
  }
  assert.match(indexHtml, /data-sample-filter="All"[^>]*aria-pressed="true"/);
});

test("samples are labelled illustrative, with manual-send honesty", () => {
  assert.match(indexHtml, /Illustrative samples — try each tool with your own input/);
  assert.match(indexHtml, /not customer reviews or guaranteed results/);
  assert.match(indexHtml, /Social posts and emails stay manual/);
});

test("no fake proof anywhere on the homepage", () => {
  assert.doesNotMatch(indexHtml, /AggregateRating/);
  assert.doesNotMatch(indexHtml, /"@type"\s*:\s*"Review"/);
  assert.doesNotMatch(indexHtml, /★/);
  assert.doesNotMatch(indexHtml, /\b\d[\d,]*\+?\s+(happy\s+)?(customers|users|clients)\b/i);
});

test("exactly one honest early-users section, upgraded in place", () => {
  assert.equal((indexHtml.match(/Built with early users/g) || []).length, 1);
  assert.match(indexHtml, /No reviews yet — be the first/);
  assert.match(indexHtml, /We publish customer feedback only with permission/);
  assert.match(indexHtml, /only ever publish feedback we actually received, with permission/);
  assert.match(indexHtml, /href="\/contact" class="btn btn-outline">Use the Contact Page/);
});

test("filter behaviour and styles ship in the homepage flagship assets", () => {
  assert.match(animJs, /data-sample-filter/);
  assert.match(animJs, /aria-pressed/);
  assert.match(animJs, /card\.hidden = !show/);
  assert.match(animCss, /\.jv-samples-grid\{display:grid/);
  assert.match(animCss, /\.jv-sample-card\[hidden\]\{display:none\}/);
  assert.match(animCss, /\.jv-sample-tab:focus-visible/);
  assert.match(animCss, /@media\(prefers-reduced-motion:reduce\)\{\.jv-sample-card/);
  // No new infinite decorative animation for this section.
  const r76Css = animCss.slice(animCss.indexOf("r76 samples"), animCss.indexOf("r98 CALM LAYER")); // premium orbit infinite lives after, budget-capped elsewhere
  assert.doesNotMatch(r76Css, /animation:[^;]*infinite/);
  assert.doesNotMatch(r76Css, /backdrop-filter:\s*blur/); // r98: backdrop-filter:none (glass off) allowed, blur is not
});

test("prices and credits are unchanged by r76", () => {
  for (const needle of [
    "100 one-time welcome credits",
    "1,000 credits/month", "3,500 credits/month",
    "7,500 credits/month", "15,000 credits/month",
    "$48/yr", "$144/yr", "$278/yr", "$470/yr",
    "750 credits for $5", "2,000 credits for $10", "5,500"
  ]) {
    assert.ok(indexHtml.includes(needle), needle);
  }
});

test("asset version is r76 and staged dist carries the section", () => {
  assert.match(indexHtml, /flagship-anim\.min\.css\?v=r142-20261231/);
  assert.doesNotMatch(indexHtml, /r75-20261226/);
  if (!existsSync("dist/index.html")) return;
  const dist = readFileSync("dist/index.html", "utf8");
  assert.equal((dist.match(/class="jv-sample-card"/g) || []).length, 10);
  assert.match(dist, /No reviews yet — be the first/);
  assert.doesNotMatch(dist, /r75-20261226/);
});
