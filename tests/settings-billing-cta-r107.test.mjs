// r107 settings/billing CTA remediation: pricing + checkout plan-aware CTAs.
// Root cause (audit-billing-cta.md): the Free card CTA was outside the
// plan-aware logic, so signed-in paid users always saw an active
// "Start Free" -> /signup. These tests pin the full CTA matrix
// {guest, free, lite, pro, max, ultra} x {free, lite, pro, max, ultra}
// against the pure decision function in nav-auth.js (loaded by both
// pricing.html and checkout.html), plus source wiring assertions.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const navAuth = readFileSync("nav-auth.js", "utf8");
const pricingHtml = readFileSync("pricing.html", "utf8");
const checkoutHtml = readFileSync("checkout.html", "utf8");
const checkoutJs = readFileSync("checkout.js", "utf8");

function extractBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  assert.ok(start !== -1 && end > start, `markers ${startMarker} .. ${endMarker} must exist`);
  return source.slice(start + startMarker.length, end);
}

const pureCode = extractBetween(navAuth, "// [r107:plan-cta:start]", "// [r107:plan-cta:end]");
const { normalizePlan, ctaFor, isPolarPortalUrl, normalizeAppearance } = new Function(
  `${pureCode}; return { normalizePlan, ctaFor, isPolarPortalUrl, normalizeAppearance };`
)();

const CARDS = ["free", "lite", "pro", "max", "ultra"];
const NAMES = { free: "Free", lite: "Lite", pro: "Pro", max: "Max", ultra: "Ultra" };

// ---- normalizePlan ---------------------------------------------------------

test("r107: normalizePlan maps DB keys and rejects unknown values", () => {
  assert.equal(normalizePlan("free"), "free");
  assert.equal(normalizePlan("starter"), "lite");
  assert.equal(normalizePlan("business"), "max");
  assert.equal(normalizePlan(" Lite "), "lite");
  assert.equal(normalizePlan("PRO"), "pro");
  assert.equal(normalizePlan("ultra"), "ultra");
  for (const bad of [null, undefined, "", "gold", "<script>", 42, {}]) {
    assert.equal(normalizePlan(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

// ---- CTA matrix: 6 viewer states x 5 cards = 30 cases ----------------------

test("r107: guest sees Start Free -> signup and Choose X -> checkout", () => {
  for (const card of CARDS) {
    const cta = ctaFor(null, card, false);
    assert.equal(cta.disabled, false, `guest/${card} enabled`);
    if (card === "free") {
      assert.deepEqual([cta.kind, cta.label, cta.hrefKind], ["start-free", "Start Free", "signup"]);
    } else {
      assert.deepEqual([cta.kind, cta.label, cta.hrefKind], ["choose", `Choose ${NAMES[card]}`, "checkout"]);
    }
  }
  // A stale persisted plan must never change guest CTAs.
  assert.equal(ctaFor("lite", "free", false).kind, "start-free");
});

test("r107: signed-in free sees Current plan on Free, Choose X on paid", () => {
  for (const card of CARDS) {
    const cta = ctaFor("free", card, true);
    if (card === "free") {
      assert.deepEqual([cta.kind, cta.label, cta.hrefKind, cta.disabled],
        ["current", "Current plan", "none", true]);
    } else {
      assert.deepEqual([cta.kind, cta.label, cta.hrefKind, cta.disabled],
        ["choose", `Choose ${NAMES[card]}`, "checkout", false]);
    }
  }
});

for (const current of ["lite", "pro", "max", "ultra"]) {
  test(`r107: signed-in ${current} never gets Start Free / signup; switches go to portal`, () => {
    for (const card of CARDS) {
      const cta = ctaFor(current, card, true);
      assert.notEqual(cta.hrefKind, "signup", `${current}/${card} must not link to signup`);
      assert.notEqual(cta.label, "Start Free", `${current}/${card} must not say Start Free`);
      if (card === "free") {
        assert.deepEqual([cta.kind, cta.label, cta.hrefKind, cta.disabled],
          ["included", `Included in your ${NAMES[current]} plan`, "none", true]);
      } else if (card === current) {
        assert.deepEqual([cta.kind, cta.label, cta.hrefKind, cta.disabled],
          ["current", "Current plan", "none", true]);
      } else {
        assert.deepEqual([cta.kind, cta.label, cta.hrefKind, cta.disabled],
          ["switch-portal", `Switch to ${NAMES[card]} in billing portal`, "portal", false]);
      }
    }
  });
}

test("r107: DB-key current plans behave as their display plan", () => {
  assert.equal(ctaFor("starter", "lite", true).kind, "current");
  assert.equal(ctaFor("starter", "free", true).label, "Included in your Lite plan");
  assert.equal(ctaFor("business", "max", true).kind, "current");
  assert.equal(ctaFor("business", "pro", true).kind, "switch-portal");
});

test("r107: signed-in with unresolved plan disables only the Free CTA", () => {
  const free = ctaFor(null, "free", true);
  assert.equal(free.disabled, true);
  assert.equal(free.hrefKind, "none");
  assert.notEqual(free.label, "Start Free");
  // Paid cards stay usable; the server 409 guard routes subscribers to portal.
  assert.equal(ctaFor(null, "pro", true).kind, "choose");
  assert.equal(ctaFor("nonsense", "free", true).disabled, true);
});

// ---- Portal URL allowlist ---------------------------------------------------

test("r107: portal redirect allowlist is https polar.sh / *.polar.sh only", () => {
  assert.equal(isPolarPortalUrl("https://polar.sh/portal/abc"), true);
  assert.equal(isPolarPortalUrl("https://portal.polar.sh/session"), true);
  assert.equal(isPolarPortalUrl("https://checkout.polar.sh/x"), true);
  for (const bad of [
    "http://polar.sh/portal",
    "https://polar.sh.evil.example/portal",
    "https://evilpolar.sh/portal",
    "https://example.com/portal",
    "javascript:alert(1)",
    "",
    null,
    undefined,
  ]) {
    assert.equal(isPolarPortalUrl(bad), false, `expected reject ${JSON.stringify(bad)}`);
  }
});

// ---- Appearance normalization ------------------------------------------------

test("r107: appearance prefs normalize font size and boolean flags", () => {
  assert.deepEqual(normalizeAppearance(null),
    { fontSize: "default", fontSizePx: "", compact: false, highContrast: false, reduceMotion: false });
  assert.deepEqual(normalizeAppearance({ fontSize: "small", compact: true }),
    { fontSize: "small", fontSizePx: "15px", compact: true, highContrast: false, reduceMotion: false });
  assert.equal(normalizeAppearance({ fontSize: "large" }).fontSizePx, "17.5px");
  assert.equal(normalizeAppearance({ fontSize: "xlarge" }).fontSizePx, "19px");
  assert.equal(normalizeAppearance({ fontSize: "huge" }).fontSize, "default");
  assert.equal(normalizeAppearance({ highContrast: "true", reduceMotion: "true" }).highContrast, true);
  assert.equal(normalizeAppearance({ highContrast: "true", reduceMotion: "true" }).reduceMotion, true);
  assert.equal(normalizeAppearance({ compact: "false" }).compact, false);
});

// ---- Source wiring ------------------------------------------------------------

test("r107: pricing Free CTA has plan-aware identity like the paid cards", () => {
  assert.match(pricingHtml, /class="btn btn-outline js-plan-trigger" data-plan="free" href="\/signup">Start Free<\/a>/);
  for (const card of CARDS) {
    assert.match(pricingHtml, new RegExp(`js-plan-trigger" data-plan="${card}"`), `pricing ${card} trigger`);
  }
});

test("r107: nav-auth publishes live plan, user-bound, and clears it on logout", () => {
  assert.match(navAuth, /window\.JEVEXA_PLAN_CTA\s*=/);
  assert.match(navAuth, /new CustomEvent\('jevexa-plan-resolved'/);
  assert.match(navAuth, /localStorage\.setItem\('jevexa_persisted_plan_user'/);
  assert.match(navAuth, /localStorage\.removeItem\('jevexa_persisted_plan_user'\)/);
  assert.match(navAuth, /localStorage\.removeItem\('jevexa_persisted_plan'\)/);
  // Portal flow: POST endpoint + allowlisted redirect + checkout fallback.
  assert.match(navAuth, /fetch\('\/api\/billing\/polar\/portal'/);
  assert.match(navAuth, /isPolarPortalUrl\(/);
});

test("r107: pricing re-renders CTAs from live plan event and portal switch", () => {
  assert.match(pricingHtml, /addEventListener\('jevexa-plan-resolved'/);
  assert.match(pricingHtml, /JEVEXA_PLAN_CTA/);
  assert.match(pricingHtml, /data-portal-switch/);
  assert.match(pricingHtml, /jevexa_persisted_plan_user/);
  // Switch buttons must not keep a checkout href while promising the portal.
  assert.doesNotMatch(pricingHtml, /Switch to \$\{[^}]*\} in billing portal[\s\S]{0,200}href = `\/checkout/);
});

test("r107: checkout learns current plan and never offers Start Free to subscribers", () => {
  assert.match(checkoutJs, /addEventListener\('jevexa-plan-resolved'/);
  assert.match(checkoutJs, /JEVEXA_PLAN_CTA/);
  assert.match(checkoutJs, /Included in your/);
  assert.match(checkoutJs, /jevexa_persisted_plan_user/);
  // Static guest fallback stays intact in HTML.
  assert.match(checkoutHtml, /id="checkoutFreeCta"[^>]*>\s*<span>Start Free \(100 Credits\)<\/span>/);
});

test("r107: nav-auth applies appearance prefs on marketing pages", () => {
  assert.match(navAuth, /jevexa_appearance_global/);
  assert.match(navAuth, /jevexa-compact/);
  assert.match(navAuth, /jevexa-high-contrast/);
  assert.match(navAuth, /jevexa-reduce-motion/);
  assert.match(navAuth, /data-jevexa-font-size|dataset\.jevexaFontSize/);
});

test("r107: prices/credits copy unchanged on pricing", () => {
  for (const s of ["Choose Lite — $5/mo", "Choose Pro — $15/mo", "Choose Max — $29/mo", "Choose Ultra — $49/mo",
    "1,000", "3,500", "7,500", "15,000", "$48", "$144", "$278", "$470", "750", "2,000", "5,500"]) {
    assert.ok(pricingHtml.includes(s), `pricing still contains ${s}`);
  }
});
