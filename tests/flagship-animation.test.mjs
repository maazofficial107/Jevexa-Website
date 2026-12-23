import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("flagship animation assets are built and loaded at r44", () => {
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /ASSET_VERSION = "r44-20261223"/);
  assert.match(build, /flagship-anim\.css/);
  assert.match(build, /"flagship-anim\.js"/);
  const index = read("index.html");
  assert.match(index, /\/assets\/js\/flagship-anim\.min\.js\?v=r44-20261223/);
  assert.match(index, /\/assets\/flagship-anim\.min\.css\?v=r44-20261223/);
  assert.doesNotMatch(index, /r43-20261223/);
});

test("homepage has animated hero flow, marquee and automation studio", () => {
  const index = read("index.html");
  for (const marker of ["jv-aurora-orbs", "jv-hero-flow", "jv-flow-pulse",
    "jv-tool-marquee", "jv-automation-studio", "jv-auto-node",
    "Workflow Automation", "Mini CRM", "Email &amp; Outreach AI",
    "Business Analytics", "Team Admin"]) {
    assert.ok(index.includes(marker), `index.html missing ${marker}`);
  }
  // Honest copy: no fake stats or auto-send/publish claims in new section.
  const section = index.slice(index.indexOf("jv-automation-studio"),
    index.indexOf('id="preloader"'));
  assert.doesNotMatch(section, /50K|Unlimited|auto-send|auto-publish|GPT-4o|Claude|Gemini/i);
  assert.match(section, /review before anything is sent or published/);
});

test("animation CSS covers cards, toggle contrast and reduced motion", () => {
  const css = read("flagship-anim.css");
  for (const marker of [".tool-launcher-card", "--jv-mx", "@keyframes",
    "prefers-reduced-motion", "html.jv-anim-ready [data-jv-reveal]",
    ".jv-revealed", ".jv-marquee-track", ".jv-auto-pulse",
    ".jevexa-support-btn"]) {
    assert.ok(css.includes(marker), `flagship-anim.css missing ${marker}`);
  }
  // Pricing toggle: bright knob + checked state + focus ring + label states.
  assert.match(css, /\.switch input:checked\s*\+\s*\.slider/);
  assert.match(css, /\.slider::before[^}]*#fff|#ffffff|white/i);
  assert.match(css, /\.switch input:focus-visible\s*\+\s*\.slider/);
  assert.match(css, /\.toggle-label\.active/);
  assert.match(css, /#billingToggle:checked/);
});

test("animation JS is no-JS safe and reduced-motion aware", () => {
  const js = read("flagship-anim.js");
  assert.match(js, /IntersectionObserver/);
  assert.match(js, /prefers-reduced-motion/);
  assert.match(js, /jv-anim-ready/);
  assert.match(js, /jv-revealed/);
  assert.match(js, /billingToggle/);
  assert.doesNotMatch(js, /50K|Unlimited credits|GPT-4o/);
});

test("pricing truth unchanged in animation push", () => {
  const truth = read("studio-truth.mjs");
  for (const marker of ["annualPrice: 48", "annualPrice: 144",
    "annualPrice: 278", "annualPrice: 470", "credits: 750",
    "credits: 2000", "credits: 5500"]) {
    assert.ok(truth.includes(marker), `studio-truth.mjs missing ${marker}`);
  }
});
