import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Batch G (2027-01-02) frontend/tools verification fixes.
// Evidence: audit/parts/G-frontend-tools.md in the launch audit workspace.

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const flagship = read("flagship.css");
const socialStudioCss = read("social-studio.css");
const flagshipAnim = read("flagship-anim.css");
const critical = read("critical.css");
const sw = read("sw.js");
const checkoutJs = read("checkout.js");
const socialStudio = read("social-studio.js");

test("G-01: sign-in tool landings cannot clip right on mobile", () => {
  assert.match(flagshipAnim, /\.jv16-wrap\{[^}]*grid-template-columns:minmax\(0,1\.08fr\) minmax\(0,\.92fr\)/);
  assert.match(flagshipAnim, /@media\(max-width:960px\)\{\.jv16-wrap\{grid-template-columns:minmax\(0,1fr\)\}\.jv16-copy\{min-width:0\}/);
  // Overview min-content (nowrap guide/related buttons) forced hero
  // children to ~430px inside a 375px viewport on the 4 sign-in tools.
  assert.match(flagship, /\.hero>\*\{min-width:0\}/);
  assert.match(flagship, /\.tool-ssr-overview\{max-width:min\(780px,100%\);min-width:0/);
  assert.match(flagship, /\.tool-ssr-links \.btn\{white-space:normal;text-align:center;min-height:40px\}/);
  assert.match(critical, /\.tool-ssr-overview\{[^}]*max-width:min\(780px,100%\)/);
});

test("A-03: locked pricing features keep AA contrast (no opacity fade)", () => {
  // flagship-anim.css loads after the bundle and its opacity:.55 rule
  // silently overrode the r175 flagship.css contrast fix (2.93:1 live).
  assert.doesNotMatch(flagshipAnim, /li\.disabled\{opacity:\.55/);
  assert.match(flagshipAnim, /\.pricing-card \.pricing-features li\.disabled\{opacity:1;color:#c9cdd6/);
  assert.match(flagshipAnim, /\.price-card \.price-features li\.disabled\{opacity:1;color:#c9cdd6/);
  assert.match(flagshipAnim, /html\[data-jevexa-theme="light"\] :is\(\.price-card,\.pricing-card\) li\.disabled\{color:#4a4468\}/);
});

test("A-05: tool-card/guide/showcase links have 40px tap targets", () => {
  assert.match(flagship, /\.feature-card a\.feature-try-link,a\.guide-card-link,button\.showcase-launch\{min-height:40px/);
});

test("G-02: Social Studio CSS ships in bundle, not CSP-blocked injection", () => {
  assert.doesNotMatch(socialStudio, /socialStudioStyles/);
  assert.doesNotMatch(socialStudio, /const STUDIO_CSS/);
  assert.match(socialStudioCss, /#socialStudio\{--ss-purple:#8B5CF6/);
  assert.match(socialStudioCss, /\.ss-shell\{/);
  assert.match(socialStudio, /social-studio\.min\.css/);
});

test("A-08: SW offline fallback uses canonical /offline, never redirected cache", () => {
  // '/offline.html' 301-redirects to '/offline'; a cached redirected
  // response returned for a navigation fails offline with ERR_FAILED.
  assert.doesNotMatch(sw, /'\/offline\.html'/);
  assert.match(sw, /const CACHE = 'jevexa-shell-v2'/);
  assert.match(sw, /'\/offline'/);
  assert.match(sw, /Promise\.allSettled\(SHELL\.map/);
  assert.match(sw, /caches\.match\('\/offline'\)/);
  assert.match(sw, /!response\.redirected/);
});

test("C-05: checkout subtitle keeps Merchant of Record wording after JS hydration", () => {
  assert.match(checkoutJs, /Polar, our Merchant of Record, to pay/);
  assert.match(checkoutJs, /card details are entered only on Polar, never on JEVEXA/);
  assert.doesNotMatch(checkoutJs, /Polar handles payment and shows any applicable taxes before you confirm\.'/);
});
