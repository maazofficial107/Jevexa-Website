// r110 screenshot batch C: pricing Boost pill + Settings tab clipping.
//
// Defect 1: Lite account, "This is your current plan." pill overlaid the
// Standard Boost card. Root cause: that text is the script.js toast
// fired by clicking Lite "Current plan"; .toast was fixed bottom-center,
// exactly over the middle Boost card, so it read as a Boost marker.
// Boost packs are one-time top-ups, never a plan: plan marking in
// pricing.html is now scoped to [data-plan-card], strips any marker
// from Boost cards on every render, and the toast sits bottom-right.
//
// Defect 2: mobile Settings tabs clipped ("Secu...") with no scroll
// affordance. styles.css now fades the trailing edge of the tab strip
// (higher specificity than the injected #jevexaSettingsStyle) and
// keeps Settings truly full screen on mobile and desktop.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pricing = readFileSync("pricing.html", "utf8");
const styles = readFileSync("styles.css", "utf8");
const navAuth = readFileSync("nav-auth.js", "utf8");

const boostSection = pricing.slice(
  pricing.indexOf('class="boost-packs"'),
  pricing.indexOf('class="boost-toast"'),
);

test("r110: Boost cards carry no plan marking hooks", () => {
  assert.equal((boostSection.match(/data-boost=/g) || []).length, 3);
  assert.doesNotMatch(boostSection, /js-plan-trigger|data-plan=|data-plan-card/);
  assert.doesNotMatch(boostSection, /aria-current|is-current-plan|Current plan/);
  // Exact Boost amounts unchanged.
  assert.match(boostSection, /Mini Boost[\s\S]*?<strong>750<\/strong>[\s\S]*?\$5 · Buy once/);
  assert.match(boostSection, /Standard Boost[\s\S]*?<strong>2,000<\/strong>[\s\S]*?\$10 · Buy once/);
  assert.match(boostSection, /Power Boost[\s\S]*?<strong>5,500<\/strong>[\s\S]*?\$25 · Buy once/);
});

test("r110: plan marking is scoped to plan cards and strips Boost markers", () => {
  assert.match(pricing, /querySelectorAll\('\[data-plan-card\] \.js-plan-trigger\[data-plan\]'\)/);
  assert.doesNotMatch(pricing, /querySelectorAll\('\.js-plan-trigger\[data-plan\]'\)/);
  assert.match(pricing, /if \(btn\.closest\('\.boost-card'\)\) return;/);
  assert.match(pricing, /querySelectorAll\('\.boost-card, \.boost-card \[data-boost\]'\)/);
  for (const attr of ["data-cta-kind", "data-current-plan-cta", "aria-current"]) {
    assert.match(pricing, new RegExp(`removeAttribute\\('${attr}'\\)`));
  }
  // Current marker lands on the plan card only.
  assert.match(pricing, /btn\.closest\('\[data-plan-card\]'\)\?\.classList\.toggle\('is-current-plan', kind === 'current'\)/);
  assert.match(pricing, /if \(kind === 'current'\) btn\.setAttribute\('aria-current', 'true'\)/);
});

test("r110: Lite current plan + portal switches and exact prices stay", () => {
  const pure = navAuth.slice(
    navAuth.indexOf("// [r107:plan-cta:start]"),
    navAuth.indexOf("// [r107:plan-cta:end]"),
  );
  const { ctaFor } = new Function(`${pure}; return { ctaFor };`)();
  assert.deepEqual(
    (() => { const c = ctaFor("lite", "lite", true); return [c.kind, c.label]; })(),
    ["current", "Current plan"],
  );
  for (const card of ["pro", "max", "ultra"]) {
    const c = ctaFor("lite", card, true);
    assert.equal(c.kind, "switch-portal");
    assert.match(c.label, /in billing portal$/);
  }
  // Boost pack keys are not plans and can never resolve to "current".
  for (const pack of ["mini", "standard", "power"]) {
    assert.equal(ctaFor("lite", pack, true).kind, "invalid");
  }
  for (const price of ["$5", "$15", "$29", "$49"]) {
    assert.ok(pricing.includes(`data-monthly="${price}"`), `price ${price} present`);
  }
});

test("r110: toast no longer overlays the center card; Boost pill in flow", () => {
  assert.match(styles, /body \.toast \{\s*left: auto;\s*right: max\(20px, env\(safe-area-inset-right\)\);/);
  assert.match(styles, /body \.toast\.show \{ transform: translateY\(0\); \}/);
  assert.match(styles, /body \.boost-card \.boost-badge \{\s*position: static;/);
  assert.match(styles, /body \.pricing-card\.is-current-plan \{/);
});

test("r110: Settings full screen + mobile tab strip fade affordance", () => {
  assert.match(styles, /body #jevexaAccountBackdrop\[data-mode="settings"\] \{\s*padding: 0 !important;/);
  assert.match(styles, /body #settingsPanel\.flagship-settings \{[^}]*height: 100dvh !important;[^}]*border-radius: 0;/);
  const mobile = styles.slice(styles.indexOf("Settings tabs on mobile"));
  assert.match(mobile, /body #settingsPanel\.flagship-settings #settingsNav \{[^}]*overflow-x: auto;/);
  assert.match(mobile, /mask-image: linear-gradient\(90deg, #000 calc\(100% - 32px\), transparent\)/);
  assert.match(mobile, /scroll-snap-type: x proximity;/);
  assert.match(mobile, /\.settings-nav-label \{\s*overflow: visible;\s*text-overflow: clip;/);
});
