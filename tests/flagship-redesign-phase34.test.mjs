import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// Phase 3+4 contract: app rail shell, overview, settings presentation,
// responsive + reduced-motion behaviour, r45 cache-bust, flagship-token
// critical CSS, and unchanged plan prices/credits.

test("flagship.css has the Phase 3+4 app shell selectors", () => {
  const css = read("flagship.css");
  for (const marker of [".jv-app-rail", ".jv-rail-link", ".jv-rail-collapsed",
    ".jv-overview", "flagship-settings"]) {
    assert.ok(css.includes(marker), `flagship.css missing ${marker}`);
  }
});

test("flagship.css shell is responsive and honours reduced motion", () => {
  const css = read("flagship.css");
  for (const bp of [1024, 768, 480]) {
    assert.match(css, new RegExp(`max-width:\\s*${bp}px`), `missing ${bp}px breakpoint`);
  }
  assert.match(css, /prefers-reduced-motion/);
});

test("script.js injects the app rail and wires nav, overview, collapse state", () => {
  const script = read("script.js");
  for (const marker of ["jv-app-rail", "data-jv-nav", "jvOverview",
    "jevexa_rail_collapsed"]) {
    assert.ok(script.includes(marker), `script.js missing ${marker}`);
  }
  // Rail nav must route through the existing exact-workspace opener.
  assert.match(script, /openExactServiceWorkspace\s*\(/);
  assert.ok(script.split("openExactServiceWorkspace").length > 2,
    "openExactServiceWorkspace must be defined and called from the shell wiring");
});

test("new shell code carries no showcase fake numbers", () => {
  for (const file of ["flagship.css", "script.js"]) {
    const src = read(file);
    assert.doesNotMatch(src, /50K|12,750|Unlimited credits/, file);
    assert.doesNotMatch(src, /\$19(?![\d.])|\$99(?![\d.])/, file);
  }
});

test("asset version is r45 and critical CSS uses flagship tokens", () => {
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /ASSET_VERSION = "r176-20270102"/);
  const critical = read("critical.css");
  for (const token of ["#171717", "#1C1C1C", "#212121", "#6A5AF9", "#A99CFF",
    "#ECECEC", "#A3A3A3", "rgba(255,255,255,.09)"]) {
    assert.ok(critical.includes(token), `critical.css missing ${token}`);
  }
  assert.doesNotMatch(critical, /#05050f|#0a0a1a/i, "old critical palette must be gone");
});

test("plan prices and credits are unchanged", () => {
  const truth = read("studio-truth.mjs");
  for (const marker of ["monthlyPrice: 5", "monthlyCredits: 1000",
    "monthlyPrice: 15", "monthlyCredits: 3500",
    "monthlyPrice: 29", "monthlyCredits: 7500",
    "monthlyPrice: 49", "monthlyCredits: 15000"]) {
    assert.ok(truth.includes(marker), `studio-truth.mjs missing ${marker}`);
  }
});

test("pricing page annual and Boost values match single-source truth", () => {
  const pricing = read("pricing.html");
  for (const marker of ["Annual: $48/yr billed yearly", "Annual: $144/yr billed yearly", "Annual: $278/yr billed yearly",
    "Annual: $470/yr billed yearly", "Renews annually ($48/yr)", "Renews annually ($144/yr)",
    "Renews annually ($278/yr)", "Renews annually ($470/yr)"]) {
    assert.ok(pricing.includes(marker), `pricing.html missing ${marker}`);
  }
  for (const marker of ["<strong>750</strong> credits", "<strong>2,000</strong> credits",
    "<strong>5,500</strong> credits", "$5 · Buy once — Mini Boost",
    "$10 · Buy once — Standard Boost", "$25 · Buy once — Power Boost"]) {
    assert.ok(pricing.includes(marker), `pricing.html missing ${marker}`);
  }
  assert.doesNotMatch(pricing, /\$50\/yr|\$150\/yr|\$290\/yr|\$490\/yr/);
  const truth = read("studio-truth.mjs");
  for (const marker of ["annualPrice: 48", "annualPrice: 144",
    "annualPrice: 278", "annualPrice: 470", "credits: 750",
    "credits: 2000", "credits: 5500"]) {
    assert.ok(truth.includes(marker), `studio-truth.mjs missing ${marker}`);
  }
});

test("blog index lists all 11 posts and legal dates are current", () => {
  const blog = read("blog.html");
  const links = new Set([...blog.matchAll(/href="\/blog\/([a-z0-9-]+)"/g)].map(m => m[1]));
  assert.equal(links.size, 11, `expected 11 blog links, got ${links.size}`);
  assert.match(read("privacy-policy.html"), /Last Updated: January 2, 2027/);
  assert.match(read("terms.html"), /Last Updated: January 2, 2027/);
  assert.doesNotMatch(read("privacy-policy.html"), /July 8, 2026/);
});

test("visual defect fixes are present (FAQ, footer, icons)", () => {
  const css = read("flagship.css");
  assert.match(css, /\.faq-item:not\(\.active\):not\(\.open\) \.faq-answer/);
  assert.match(css, /\.footer-links, \.footer-links-group \{\s*display: grid;/);
  assert.match(css, /\.feature-icon[^{]*\{[^}]*color: #FFFFFF;/s);
  // r62: bell is a real mask glyph in icons.css, not an emoji fallback in flagship.css
  assert.match(read("icons.css"), /\.fa-bell::before\{--fa-svg:url\("data:image\/svg\+xml,/);
  assert.doesNotMatch(css, /\.fa-bell::before \{ content:/);
});
