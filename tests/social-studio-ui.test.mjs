import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Social Studio Phase B — Specialist B (Studio UI).
// Static tests: social-studio-core.mjs is built in parallel, so these read
// the UI source instead of importing it (import would fail until the core
// lands). They lock the honesty/XSS/accessibility contract of the UI.

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const ui = read("social-studio.js");
const flagshipCss = read("social-studio.css");

const TABS = [
  "Dashboard", "Strategist", "Content Studio", "Brand Kit", "Design Studio",
  "Carousel", "Video Studio", "Calendar+", "Campaigns", "Approvals",
  "Media Library", "Analytics", "Competitor", "Inbox", "Recommendations",
  "Accounts", "Publishing Queue", "Reports",
];

const CORE_API = [
  "PLATFORMS", "generateVariants", "buildCarouselScript", "buildVideoScript",
  "buildStrategyPlan", "normalizeBrandKit", "contrastRatio", "renderDesignSvg",
  "ASPECT_PRESETS", "createCampaign", "transitionApproval", "validateMediaAsset",
  "compareCompetitors", "aggregateAnalytics", "buildRecommendations",
  "replySuggestions", "createPublishJob", "transitionPublishJob", "PROVIDERS",
  "buildAuthorizeUrl", "reportToCsv", "serializeStudioState", "parseStudioState",
];

test("exports initSocialStudio and mounts idempotently in the social workspace", () => {
  assert.match(ui, /export function initSocialStudio\(\)/);
  assert.match(ui, /document\.getElementById\('socialStudio'\)/);
  assert.match(ui, /if \(existing\)/);
  assert.match(ui, /#socialWorkspace \.workspace-content-scroll/);
  assert.match(ui, /getElementById\('socialTool'\)/);
});

test("all 18 module tabs are present", () => {
  for (const label of TABS) {
    assert.ok(ui.includes(`'${label}'`), `tab label present: ${label}`);
  }
  assert.match(ui, /SOCIAL_STUDIO_TABS/);
});

test("imports the full pure-logic API from social-studio-core.mjs", () => {
  assert.match(ui, /from '\.\/social-studio-core\.mjs'/);
  for (const name of CORE_API) {
    assert.ok(ui.includes(name), `core API referenced: ${name}`);
  }
});

test("XSS: user text never goes through HTML parsing sinks", () => {
  assert.doesNotMatch(ui, /\.innerHTML/);
  assert.doesNotMatch(ui, /insertAdjacentHTML/);
  assert.doesNotMatch(ui, /document\.write/);
  assert.doesNotMatch(ui, /outerHTML\s*=/);
  // Rendering is textContent/value based; SVG preview is a blob-URL img.
  assert.match(ui, /textContent/);
  assert.match(ui, /createObjectURL\(new Blob\(\[svg\], \{ type: 'image\/svg\+xml/);
  assert.match(ui, /escapeXml/);
});

test("local persistence is scoped per owner and labelled honestly", () => {
  assert.match(ui, /jevexaSocialStudio/);
  assert.match(ui, /STORAGE_PREFIX\}:\$\{workspaceOwner\}/);
  assert.match(ui, /JEVEXA_WORKSPACE_OWNER/);
  assert.match(ui, /Saved on this device/);
  assert.match(ui, /localStorage\.setItem\(scopedKey\(\)/);
  assert.match(ui, /localStorage\.getItem\(scopedKey\(\)/);
  // No fake-cloud language.
  assert.doesNotMatch(ui, /synced to (the )?cloud|cloud sync is on|saved to your account/i);
  // Logout erases the previous owner's scoped data (social.js pattern).
  assert.match(ui, /jevexa:auth-changed/);
  assert.match(ui, /localStorage\.removeItem\(scopedKey\(\)\)/);
});

test("Content Studio has length/emoji/hashtag/language controls and 8 variants", () => {
  assert.match(ui, /\['short', 'Short'\], \['medium', 'Medium'\], \['long', 'Long'\]/);
  assert.match(ui, /No emoji/);
  assert.match(ui, /Light emoji/);
  assert.match(ui, /Moderate emoji/);
  assert.match(ui, /Hashtag count/);
  assert.match(ui, /hashtagCount/);
  assert.match(ui, /\['en', 'English'\], \['ur', 'Urdu/);
  assert.match(ui, /\['roman-ur', 'Roman Urdu'\]/);
  assert.match(ui, /Generate 8 platform variants \(free, on-device\)/);
  assert.match(ui, /characters/);
  // Character counts are shown against platform limits.
  assert.match(ui, /variant\.limit/);
  assert.match(ui, /ss-count-over/);
  // Per-variant copy / calendar / queue actions.
  assert.match(ui, /Send to calendar/);
  assert.match(ui, /Queue publish/);
  // Existing calendar hook is probed; studio calendar is the fallback.
  assert.match(ui, /addVariantToCalendar/);
  assert.match(ui, /calendarExtras/);
});

test("accounts are honestly BLOCKED with exact external requirements", () => {
  assert.match(ui, /BLOCKED/);
  assert.match(ui, /not connected/);
  assert.match(ui, /App Review/);
  assert.match(ui, /Business Verification/);
  assert.match(ui, /audit/i);
  assert.match(ui, /spend approval/i);
  assert.match(ui, /connect\.disabled = true/);
  assert.match(ui, /No social account is connected/);
  assert.match(ui, /never fake a connection/);
});

test("publishing queue never claims anything was sent", () => {
  assert.match(ui, /queued — waiting for connected account/);
  assert.doesNotMatch(ui, /successfully published|published successfully|post(ed)? successfully|sent to (instagram|facebook|linkedin|tiktok)/i);
  assert.match(ui, /Nothing was posted/);
  assert.match(ui, /never shown as sent/);
});

test("analytics uses ACTUAL/ESTIMATED/UNAVAILABLE labels, no invented metrics", () => {
  assert.match(ui, /ACTUAL/);
  assert.match(ui, /ESTIMATED/);
  assert.match(ui, /UNAVAILABLE/);
  assert.match(ui, /never invents metrics/);
  assert.match(ui, /recommendations are built only from data you entered/);
  assert.match(ui, /none will be invented/);
});

test("design/carousel export is labelled flat, project stays editable", () => {
  assert.match(ui, /Download SVG \(flat export\)/);
  assert.match(ui, /Download PNG \(flat export\)/);
  assert.match(ui, /editable project stays/);
  assert.match(ui, /canvas\.toBlob/);
  assert.match(ui, /Export all slides \(SVG\)/);
  assert.match(ui, /Move up/);
  assert.match(ui, /Remove slide/);
  assert.match(ui, /Duplicate/);
  assert.match(ui, /version/);
});

test("dashboard counts come from real local state, zero connected accounts", () => {
  assert.match(ui, /state\.drafts\.length/);
  assert.match(ui, /state\.campaigns\.length/);
  assert.match(ui, /state\.jobs\.length/);
  assert.match(ui, /Connected accounts'\), 0/);
  assert.match(ui, /No numbers are invented/);
});

test("tabs are keyboard accessible and buttons cannot balloon", () => {
  assert.match(ui, /role', 'tablist'/);
  assert.match(ui, /role', 'tab'/);
  assert.match(ui, /role', 'tabpanel'/);
  assert.match(ui, /aria-selected/);
  assert.match(ui, /ArrowRight/);
  assert.match(ui, /ArrowLeft/);
  assert.match(ui, /tabIndex = id === activeTab \? 0 : -1/);
  // Batch G: scoped CSS ships in social-studio.css — runtime <style>
  // injection was blocked by CSP style-src hashes (unstyled studio).
  assert.doesNotMatch(ui, /socialStudioStyles/);
  assert.match(flagshipCss, /#socialStudio\{--ss-purple:#8B5CF6/);
  assert.match(flagshipCss, /\.ss-btn\{flex:none;height:auto/);
  assert.match(flagshipCss, /\.ss-tab\{flex:none;height:auto/);
  assert.match(flagshipCss, /@media \(max-width:640px\)/);
  assert.match(flagshipCss, /--ss-blue:#315BFF/);
});

test("reports export CSV/JSON of studio data only", () => {
  assert.match(ui, /Download report \(CSV\)/);
  assert.match(ui, /Download studio data \(JSON\)/);
  assert.match(ui, /text\/csv/);
  assert.match(ui, /application\/json/);
});

test("no sample/demo data is presented as real", () => {
  assert.doesNotMatch(ui, /sample (post|draft|data|metrics|analytics)/i);
  assert.doesNotMatch(ui, /demo (post|data|metrics)/i);
  assert.doesNotMatch(ui, /12,?4(00|50) followers|1,?2(00|50) likes/i);
});
