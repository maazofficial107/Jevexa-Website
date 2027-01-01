// r99 functional round (owner verdict 2026-12-28: previous design stays,
// push/deploy the rest). Locks: previous hero/design intact, no Design A
// layer, credits bolt + rounded display, sign-in banner consistency,
// Settings A-Z structure, AI disclaimer on the 4 account tools.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const index = read("index.html");
const script = read("script.js");
const navAuth = read("nav-auth.js");
const worker = read("worker.js");
const flagship = read("flagship.css");
const build = read("scripts/build-assets.mjs");

test("V16 hero approved: no design-a layer, V16 panel/chips present", () => {
  assert.ok(!build.includes("design-a"), "build must not stage design-a");
  assert.match(build, /ASSET_VERSION = "r174-20270102"/);
  assert.ok(!fs.existsSync(path.join(root, "design-a.css")), "design-a.css removed");
  for (const page of ["index.html", "pricing.html", "about.html", "contact.html", "blog.html", "terms.html", "checkout.html"]) {
    assert.ok(!read(page).includes("design-a"), `${page} must not link design-a`);
  }
  // V16 hero (owner approved 2027-01-02) supersedes the r99 previous
  // hero: live panel + 10 service chips, old wallet/flow/stats/orb gone
  // from the hero section (dead CSS elsewhere is a separate cleanup).
  const hero = index.slice(index.indexOf('id="home"'), index.indexOf("flagship-trust-strip"));
  assert.match(hero, /id="jv16Panel"/, "V16 panel present");
  assert.equal((hero.match(/data-jv16-svc=/g) || []).length, 10, "10 V16 chips");
  assert.match(hero, /Do the work of a team\./, "V16 headline");
  assert.ok(!hero.includes("flagship-preview"), "old wallet gone from hero");
  assert.ok(!hero.includes("jv-hero-flow"), "old hero flow gone");
  assert.ok(!hero.includes("hero-stats"), "old hero stats gone");
  assert.ok(!hero.includes('class="ai-orb"'), "old orb gone from hero");
  assert.ok(!index.includes("jv-hero-panel"), "Design A workspace panel gone");
  assert.ok(!index.includes("jv-hero-trust"), "Design A trust row gone");
  assert.ok(!index.includes("#070714"), "navy tokens gone");
  assert.match(index, /--jv-bg:#171717/, "previous palette");
  // Orbit-card aria labels gone with V16; launcher cards carry access truth.
  assert.match(index, /aria-label="Free sign-in required - Mini CRM"/);
  assert.match(index, /aria-label="Try free — no sign-in - Content Generation"/);
});

test("credits bolt SVG everywhere balance shows, rounded display", () => {
  assert.ok(!index.includes("ϟ") && !navAuth.includes("ϟ"), "squiggle glyph removed");
  assert.equal((index.match(/credits-bolt-svg/g) || []).length, 5);
  assert.match(navAuth, /credits-bolt-svg/);
  assert.match(flagship, /\.credits-bolt-svg\{[^}]*fill:#38bdf8/);
  assert.match(flagship, /@keyframes jvBoltPulse/);
  assert.match(flagship, /prefers-reduced-motion:reduce\)\{\.credits-bolt-svg\{animation:none/);
  assert.match(script, /JEVEXA_FORMAT_CREDITS = function formatCredits/);
  assert.ok(!script.includes("creditsCount.textContent = String(data.balance)"), "header balance rounded");
  assert.ok(!script.includes("balanceNode.textContent = String(data.balance)"), "settings balance rounded");
  assert.match(navAuth, /Math\.round\(clean\)\.toLocaleString/);
});

test("sign-in banner: silent recovery first, consistent cached-session message", () => {
  assert.match(script, /attemptSupabaseRecovery/);
  assert.match(script, /hasCachedSignedInSession/);
  assert.match(script, /showing your saved account view/);
  assert.match(script, /jevexa_auth_recovery_reload/);
  assert.match(script, /hasDraft/);
  const boot = script.slice(script.indexOf("if (!window.JEVEXA_SUPABASE_READY) {"));
  assert.ok(boot.indexOf("attemptSupabaseRecovery") < boot.indexOf("surfaceSupabaseUnavailable()"),
    "recovery attempted before banner");
});

test("settings A-Z: six sections, no duplicates, working personalization", () => {
  assert.ok(!script.includes("'preferences', '"), "preferences merged into appearance");
  assert.ok(!script.includes("ACCOUNT WORKSPACE"), "duplicate eyebrow removed");
  assert.ok(!script.includes("Manage your account</small>"), "duplicate brand subtitle removed");
  // V3 (owner approved): clean line-SVG nav icons, no emoji/FA boxes.
  assert.match(script, /const navIcon = paths =>/);
  for (const section of ["account", "personalization", "security", "appearance", "credits", "support"]) {
    assert.match(script, new RegExp(`\\['${section}', navIcon\\(`), `settings section ${section}`);
  }
  assert.match(script, /settingsPersonalizationForm/);
  assert.match(script, /settingsLanguage/);
  assert.match(script, /roman_urdu/);
  assert.match(script, /applyDisplayPreferences/);
  assert.ok(!script.includes("boost-packs')?.outerHTML"), "Boost pricing clone removed from settings");
  assert.match(script, /#settingsPanel\.flagship-settings\{position:relative;width:100%;height:100dvh/, "settings full screen (owner 2026-12-28)");
  assert.match(script, /#settingsPanel\.flagship-settings>main\{flex:1;min-width:0;overflow-y:auto/, "single-scroll settings main (injected base style)");
  assert.ok(!flagship.includes("#070714"), "settings in previous palette");
});

test("AI disclaimer on 4 account tools: SSR overview + workspace, exactly once", () => {
  for (const route of ["/tools/team-admin", "/tools/workflow-automation", "/tools/mini-crm", "/tools/outreach-generator"]) {
    assert.ok(worker.includes(`"${route}"`), `worker disclaimer route ${route}`);
  }
  assert.match(worker, /Jevexa AI can make mistakes\. Verify important information\./);
  assert.ok(!script.includes("workspace === teamAdminWorkspace"), "team admin disclaimer exception removed");
  assert.equal((index.match(/Jevexa AI can make mistakes\. Verify important information\./g) || []).length, 2,
    "template + support panel, exactly once each (chatbot has its own r125 wording)");
  assert.equal((index.match(/JEVEXA can make mistakes\. Check important information\./g) || []).length, 1,
    "chatbot disclaimer exactly once");
  assert.match(flagship, /\.jv-ai-disclaimer\{/);
});
