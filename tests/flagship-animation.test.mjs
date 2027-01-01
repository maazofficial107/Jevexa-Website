import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("flagship animation assets are built and loaded at r45", () => {
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /ASSET_VERSION = "r173-20270102"/);
  assert.match(build, /flagship-anim\.css/);
  assert.match(build, /"flagship-anim\.js"/);
  const index = read("index.html");
  assert.match(index, /\/assets\/js\/flagship-anim\.min\.js\?v=r173-20270102/);
  assert.match(index, /\/assets\/flagship-anim\.min\.css\?v=r173-20270102/);
  assert.doesNotMatch(index, /r44-20261223/);
});

test("homepage has animated V16 hero, panel and automation studio", () => {
  const index = read("index.html");
  // V16 hero replaced aurora/flow/wallet orb hero: chips + live panel.
  for (const marker of ["jv16-hero", "jv16-chips", 'id="jv16Panel"',
    "jv16-wallet", "jv-automation-studio", "jv-auto-node",
    "Workflow Automation", "Mini CRM", "Email &amp; Outreach AI",
    "Business Analytics", "Team Admin"]) {
    assert.ok(index.includes(marker), `index.html missing ${marker}`);
  }
  assert.equal((index.match(/data-jv16-svc=/g) || []).length, 10, "10 V16 service chips");
  // Honest copy: no fake stats or auto-send/publish claims in new section.
  const section = index.slice(index.indexOf("jv-automation-studio"),
    index.indexOf('id="features"'));
  assert.doesNotMatch(section, /50K|Unlimited|auto-send|auto-publish|GPT-4o|Claude|Gemini/i);
  assert.match(section, /review before anything is sent or published/);
});

test("animation CSS covers cards, toggle contrast and reduced motion", () => {
  const css = read("flagship-anim.css");
  for (const marker of [".tool-launcher-card", "--jv-mx", "@keyframes",
    "prefers-reduced-motion", "html.jv-anim-ready [data-jv-reveal]",
    ".jv-revealed", ".jv-auto-pulse", // r98j: dead marquee CSS pruned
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


test("process steps have numbered real icons and animated connector", () => {
  const index = read("index.html");
  const css = read("flagship-anim.css");
  const shared = read("flagship.css");
  for (const marker of ["jv-process-steps", "jv-process-step", "step-visual",
    "step-icon", "fa-user-plus", "fa-coins", "fa-rocket", "fa-chart-line",
    ">01<", ">02<", ">03<", ">04<", "Create an account",
    "Activate welcome credits", "Launch any AI Workspace", "Review credit usage"]) {
    assert.ok(index.includes(marker), `index.html missing ${marker}`);
  }
  for (const marker of ["jvProcessPulseX", "jvProcessPulseY",
    "#how .jv-process-steps::before", "#how .step-icon",
    "#how .step-number", "prefers-reduced-motion"]) {
    assert.ok(css.includes(marker), `flagship-anim.css missing ${marker}`);
  }
  // Base layer: number can never render as an invisible empty gradient square.
  assert.match(shared, /\.step-number\s*\{[^}]*-webkit-text-fill-color: #0B1026;/s);
  assert.match(shared, /\.jv-process-steps\s*\{[^}]*grid-template-columns: repeat\(4,/s);
  assert.match(shared, /@media \(max-width: 640px\)[\s\S]*\.jv-process-steps \{ grid-template-columns: minmax\(0, 1fr\)/);
});

test("social pill and support widget are premium with hooks preserved", () => {
  const index = read("index.html");
  const shared = read("flagship.css");
  for (const href of ["https://www.youtube.com/@JevexaAI",
    "https://www.facebook.com/jevexaai/", "https://www.instagram.com/jevexaai/",
    "https://www.tiktok.com/@jevexaai", "https://x.com/jevexaai"]) {
    assert.ok(index.includes(`href="${href}"`), `social link changed: ${href}`);
  }
  for (const marker of ['data-tooltip="YouTube"', 'data-brand="instagram"',
    'id="jevexaSupportBtn"', 'id="supportModal"', 'id="supportAiMessages"',
    'id="supportAiInput"', 'id="supportHumanButton"']) {
    assert.ok(index.includes(marker), `index.html missing ${marker}`);
  }
  for (const marker of [".footer-bottom .socials::before",
    ".social-profile[data-brand=\"youtube\"]", ".social-profile[data-tooltip]::after",
    ".social-profile:active", ".jevexa-support-btn .support-icon",
    "body.workspace-open .jevexa-support-btn", "env(safe-area-inset-bottom)"]) {
    assert.ok(shared.includes(marker), `flagship.css missing ${marker}`);
  }
  const anim = read("flagship-anim.css");
  for (const marker of [".support-modal-card", ".support-ai-message.user",
    ".support-ai-input button", ".support-human-button"]) {
    assert.ok(anim.includes(marker), `flagship-anim.css missing ${marker}`);
  }
});

test("site-wide icon tiles carry visible glyphs, not empty squares", () => {
  const index = read("index.html");
  const shared = read("flagship.css");
  for (const marker of ["fa-bolt", "fa-layer-group", "fa-wallet", "fa-shield-halved"]) {
    assert.ok(index.includes(marker), `index.html missing ${marker}`);
  }
  assert.doesNotMatch(index, /class="feature-icon">[⚡✦▥◎]</);
  assert.match(shared, /\.about-card-icon i,[^}]*color: #FFFFFF;/s);
  assert.match(shared, /\.feature-icon, \.about-card-icon,[^}]*-webkit-text-fill-color: #FFFFFF;/s);
});
