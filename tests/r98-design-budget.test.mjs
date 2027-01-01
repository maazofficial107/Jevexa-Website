import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// r98 design budget (Area E): one calm neutral system, decorative load
// capped so it cannot regrow. Counts are declarations in source files;
// the r98 override layers additionally neutralise legacy declarations
// at runtime (flat surfaces, backdrop none on mobile, ambient hidden).
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const count = (s, re) => (s.match(re) || []).length;

const flagship = read("flagship.css");
const anim = read("flagship-anim.css");
const premium = read("premium.css");
const chat = read("chat-flagship.css");
const styles = read("styles.css");

// r98 layer = everything after the marker in flagship.css.
const r98 = flagship.slice(flagship.indexOf("r98 CALM DESIGN SYSTEM"))
  + anim.slice(anim.indexOf("r98 index-only layers")); // video/gated/workspace layers live in homepage anim CSS
assert.ok(r98.length > 5000, "r98 calm layer present in flagship.css");

test("infinite animation budget: decorative loops cut, functional kept", () => {
  // Before r98: flagship 2, flagship-anim 40, premium 15.
  assert.ok(count(stripComments(flagship), /\binfinite\b/g) <= 2, "flagship infinite cap (r99: + credits bolt pulse, functional)");
  assert.match(flagship, /jvBoltPulse 3\.2s ease-in-out infinite/);
  // V16 hero chips/panel: +4 infinite declarations (chip wave+gradient,
  // active-chip flag, ring) over the old 10; cap set to exact total 14.
  assert.ok(count(stripComments(anim), /\binfinite\b/g) <= 14, "flagship-anim infinite cap (incl. V16 hero chips/panel)");
  assert.ok(count(stripComments(premium), /\binfinite\b/g) <= 4, "premium infinite cap");
  // Kept motion is functional/illustrative only.
  assert.doesNotMatch(anim, /jv-marquee-track/); // r98j: dead marquee CSS pruned (no marquee markup)
  assert.match(anim, /jvDash 1\.1s linear infinite/);
});

test("backdrop blur budget (non-none declarations)", () => {
  const blur = (s) => count(stripComments(s), /backdrop-filter:\s*blur/g);
  assert.ok(blur(flagship) <= 33, "flagship blur cap");
  assert.equal(blur(anim), 0, "flagship-anim has no backdrop blur");
  assert.ok(blur(premium) <= 22, "premium blur cap");
  // Mobile glass is off in both layers that can win.
  assert.match(r98, /@media \(max-width: 768px\)[\s\S]*backdrop-filter: none !important/);
  assert.match(anim, /@media\(max-width:768px\)[\s\S]*backdrop-filter:none!important/);
});

test("gradient budget does not regrow; premium adds only orbit light", () => {
  const grad = (s) => count(stripComments(s), /(linear|radial|conic)-gradient/g);
  // Before r98: flagship 104, flagship-anim 106, premium 49.
  assert.ok(grad(flagship) <= 104, "flagship gradient cap");
  // V16 hero chips/panel add 5 gradients (chip, chip icon, panel, user
  // bubble, progress) over old 105; cap set to exact total 110.
  assert.ok(grad(anim) <= 110, "flagship-anim gradient cap (incl. V16 hero chips/panel)");
  assert.ok(grad(premium) <= 47, "premium gradient cap");
  // V16 hero chips/panel gradients (5) sit in this slice: 7 + 5 = 12 exact.
  assert.ok(grad(r98) <= 12, "r98+premium layers: controlled gradients incl. V16 hero chips/panel");
});

test("one calm palette: neutral surfaces, one accent, retired hues", () => {
  assert.match(r98, /--jv-bg: #171717/);
  assert.match(r98, /--jv-surface: #212121/);
  assert.match(r98, /--jv-accent: #6A5AF9/);
  assert.match(r98, /--jv-gradient: var\(--jv-accent\)/);
  assert.match(r98, /--magenta: var\(--jv-accent-text\)/);
  assert.match(r98, /--gold: var\(--jv-accent-text\)/);
  // No magenta/gold/pink hex anywhere in the r98 layer.
  assert.doesNotMatch(stripComments(r98), /#e879f9|#fbbf24|#f472b6|#22d3ee/i);
  assert.doesNotMatch(stripComments(anim.slice(anim.indexOf("r98 CALM LAYER"))),
    /#e879f9|#fbbf24|#f472b6/i);
  // Ambient stack retired, gradient text solid.
  assert.match(r98, /body \.mesh-bg, body \.floating-orbs, body \.hero-glow/);
  assert.match(r98, /\.gradient-text, \.text-gradient,[\s\S]*color: var\(--jv-accent-text\)/);
  assert.match(premium, /\.cursor-glow \{\s*\n\s*display: none;/);
});

test("live defects: annual label, proof video, gated prompt", () => {
  // Annual Plan label wraps, Save badge stays in flow (both toggles).
  assert.match(r98, /\.billing-toggle \.billing-btn \{[\s\S]*?flex-wrap: wrap;[\s\S]*?white-space: normal;/);
  assert.match(r98, /\.billing-btn \.save-badge, \.toggle-label \.save-badge,[\s\S]*?position: static;/);
  assert.match(anim, /\.pricing-toggle \.save-badge\{position:static/);
  // Proof video portrait frame constrained, caption below scrubber.
  assert.match(r98, /\.flagship-samples \.jv-proof-video \{[\s\S]*?max-width: 400px;/);
  assert.match(r98, /\.flagship-samples \.jv-proof-video video \{[\s\S]*?aspect-ratio: 9 \/ 16;[\s\S]*?max-height: min\(560px, 72dvh\);/);
  assert.match(r98, /\.jv-proof-video \.jv-sample-note \{[\s\S]*?padding: 2px 8px 4px;/);
  // Gated prompt renders in-card (.gated-tool-prompt); the never-applied
  // --floating variant was pruned as dead CSS in r98j.
  assert.match(styles, /\.gated-tool-prompt \{/);
  assert.doesNotMatch(styles, /gated-tool-prompt--floating/);
});

test("workspace reskin: flat shell, duplicates once", () => {
  assert.match(r98, /body \.tool-workspace, body \.tool-workspace\.open:has\(> \.jv-app-rail\) \{\s*\n\s*background: #171717;/);
  assert.match(r98, /\.tool-workspace:has\(> \.jv-app-rail\) \.jv-breadcrumb \{ display: none; \}/);
  assert.match(r98, /\.tool-workspace \.workspace-badge \{ display: none; \}/);
  assert.match(r98, /\.content-tool-panel, \.tool-pane-setup,[\s\S]*?background: #212121;/);
});

test("chat minor: logo blend removed, pre-ready duplicates hidden", () => {
  assert.match(chat, /#chatbotWindow \.chat-sidebar-brand-tag img,\.studio-logo,\.studio-upgrade img\{\s*\n\s*mix-blend-mode:normal;opacity:1\}/);
  assert.match(chat, /body:not\(\.jv-chat-ready\) #chatbotWindow :is\(#chatAttachButton,#chatWebSearchBtn,#chatToolButton,#chatTier\)\{\s*\n\s*display:none!important\}/);
});

test("typography: loaded weights only in flagship layers, one container", () => {
  const unloaded = /font-weight:\s*(550|650|680|750|780|850)\b/g;
  assert.equal(count(stripComments(flagship), unloaded), 0);
  assert.equal(count(stripComments(anim), unloaded), 0);
  assert.match(r98, /\.container, \.tool-workspace \.workspace-container \{ max-width: 1240px; \}/);
  assert.match(r98, /--font-display: 'Space Grotesk'/);
});

test("smoothness + light theme guards", () => {
  assert.match(r98, /html\.is-scrolling body \*:not\(\[class\*="spinner"\]\)/);
  assert.match(anim, /html\.is-scrolling body \*:not\(\[class\*="spinner"\]\)/);
  assert.match(r98, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(anim, /@media\(prefers-reduced-motion:reduce\)/);
  assert.match(r98, /html\[data-jevexa-theme="light"\] \{[\s\S]*--jv-bg:#F7F7F8;/);
  assert.doesNotMatch(r98, /prefers-color-scheme:\s*light/);
});
