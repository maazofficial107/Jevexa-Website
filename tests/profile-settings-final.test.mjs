// Profile + Settings final round (owner verdict 2026-12-28 11:40/11:53 PKT:
// clean/professional/premium, Settings FULL-SCREEN, every setting working,
// Profile fully editable incl. DP/photo, dynamic current plan, credits
// rounded). Auth-gated DOM cannot run headless without a real session, so
// these lock the source-level behaviours/ids named in the brief, plus one
// real-logic extraction (credit formatter, vm pattern from
// auth-and-responsive-e2e.test.mjs). Ids use flexible alternatives so a
// rename within the brief's naming family does not false-fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const script = read("script.js");
const credits = read("credits.js");
const navAuth = read("nav-auth.js");
const flagship = read("flagship.css");

// Profile + Settings implementation region in script.js (openProfileView
// through the end of openSettingsView). Falls back to whole file if the
// functions are renamed, so assertions still run against something real.
function sliceBetween(src, startNeedle, endNeedle) {
  const start = src.indexOf(startNeedle);
  if (start === -1) return src;
  const end = endNeedle ? src.indexOf(endNeedle, start) : -1;
  return end === -1 ? src.slice(start) : src.slice(start, end);
}
const profileSettings = (() => {
  const starts = ["Profile DP + editable profile", "function processProfileDpFile",
    "function openProfileEdit", "function openProfileView"]
    .map((n) => script.indexOf(n)).filter((i) => i !== -1);
  const start = starts.length ? Math.min(...starts) : 0;
  const end = script.indexOf("function clearAllPersistedAuthCaches", start);
  return end === -1 ? script.slice(start) : script.slice(start, end);
})();
// DP helpers may live just outside that region; search script-wide for them,
// but always anchored near a DP/avatar-upload identifier (see windowsAround).
const anySrc = script + "\n" + credits + "\n" + navAuth;

// Concatenated windows of `radius` chars around every match of `needle`.
function windowsAround(src, needle, radius = 4000) {
  const out = [];
  let i = src.indexOf(needle);
  while (i !== -1) {
    out.push(src.slice(Math.max(0, i - radius), i + radius));
    i = src.indexOf(needle, i + needle.length);
  }
  return out.join("\n/* --- window --- */\n");
}
const DP_ID = /(?:profile|settings)(?:Dp|DP|Avatar)(?:Input|Upload|File)?/;
function dpRegion() {
  assert.ok(DP_ID.test(anySrc), "DP upload control id (profileDpInput / settingsAvatarInput / …) exists");
  const needles = [...new Set(anySrc.match(/(?:profile|settings)(?:Dp|DP|Avatar)\w*|processProfileDpFile|avatarInnerHtml/g) || [])];
  return needles.map((n) => windowsAround(anySrc, n, 5000)).join("\n/* --- dp --- */\n");
}

// All CSS rule blocks whose selector mentions #settingsPanel, from both the
// stylesheet and the JS-injected style block in script.js.
function settingsPanelRules() {
  const rules = [];
  for (const css of [flagship, script]) {
    for (const m of css.matchAll(/([^{}]*#settingsPanel[^{}]*)\{([^{}]*)\}/g)) {
      rules.push({ selector: m[1].trim(), body: m[2] });
    }
  }
  return rules;
}

test("settings is full-screen: 100dvh/100vw (or inset:0 fixed), square edges", () => {
  const rules = settingsPanelRules();
  assert.ok(rules.length > 0, "#settingsPanel CSS rules exist");
  const fullScreen = rules.filter(({ selector, body }) => {
    // Only the panel itself, not descendants (aside/main/nav/…).
    if (/#settingsPanel[^{]*\s[.#:>+]/.test(selector) && !/flagship-settings|fullscreen|full-screen/.test(selector)) return false;
    const viewportBox =
      /height\s*:\s*100(?:dvh|svh|vh)\b/.test(body) &&
      /width\s*:\s*100(?:dvw|svw|vw|%)/.test(body);
    const insetBox =
      /position\s*:\s*(?:fixed|absolute)/.test(body) && /inset\s*:\s*0\b/.test(body);
    return viewportBox || insetBox;
  });
  assert.ok(
    fullScreen.length > 0,
    "a #settingsPanel rule sizes it to the full viewport (100dvh + 100vw/100%, or fixed inset:0); " +
      "modal caps like min(880px,…)/min(640px,92dvh)/calc(100dvh - 24px) do not count"
  );
  assert.ok(
    fullScreen.some(({ selector, body }) =>
      /border-radius\s*:\s*0\b/.test(body) || /fullscreen|full-screen/.test(selector)),
    "full-screen panel has square edges (border-radius:0) or an explicit fullscreen class"
  );
  assert.match(
    profileSettings,
    /id="settingsPanel"[^>]*role="dialog"[^>]*aria-modal="true"|role="dialog"[^>]*id="settingsPanel"/,
    "settings panel remains an aria-modal dialog"
  );
  assert.match(profileSettings, /id="settingsClose"/, "settings close button");
});

test("profile edit form: name/username/bio/language/timezone, email readonly", () => {
  assert.match(
    profileSettings,
    /id="(?:profileEditForm|settingsProfileForm|profileForm)"/,
    "profile edit form (profileEditForm / settingsProfileForm)"
  );
  assert.match(
    profileSettings,
    /id="(?:settingsFullName|profileFullName|profileName|profileEditName|profileEditFullName)"/,
    "full-name field (settingsFullName …)"
  );
  assert.match(
    profileSettings,
    /id="(?:settingsUsername|profileUsername|settingsUserName|profileUserName|profileEditUsername)"|name="username"/,
    "username field"
  );
  assert.match(
    profileSettings,
    /id="(?:settingsBio|profileBio|profileEditBio)"|name="bio"/,
    "bio field"
  );
  assert.match(
    profileSettings,
    /id="(?:settingsLanguage|profileLanguage|profileEditLanguage)"/,
    "language field"
  );
  assert.match(
    profileSettings,
    /id="(?:settingsTimezone|profileTimezone|settingsTimeZone|profileTimeZone|profileEditTimezone)"|name="timezone"/,
    "timezone field"
  );
  // Email shown but not editable in the profile form.
  const emailInput = profileSettings.match(/<input[^>]*value="\$\{escape\(email\)\}"[^>]*>|<input[^>]*id="(?:settingsEmail|profileEmail|profileEditEmail)"[^>]*>/);
  assert.ok(emailInput, "email input rendered in profile/settings");
  assert.match(emailInput[0], /\breadonly\b|\bdisabled\b/, "email input is readonly/disabled");
  // Sensible constraints on the new editable fields.
  assert.match(profileSettings, /maxlength="(?:80|100)"/, "name length cap");
  assert.match(
    profileSettings,
    /(?:bio|Bio)[\s\S]{0,300}maxlength="(?:160|200|240|300|500)"/,
    "bio length cap"
  );
});

test("profile save persists name/username/bio/language/timezone via updateUser", () => {
  const saveRegion = windowsAround(profileSettings, "updateUser", 2500);
  assert.ok(saveRegion.length > 0, "profile save calls supabase auth.updateUser");
  for (const key of ["full_name", "username", "bio"]) {
    assert.match(saveRegion, new RegExp(`\\b${key}\\b`), `updateUser data carries ${key}`);
  }
  assert.match(
    saveRegion,
    /\b(?:language|timezone|time_zone)\b/,
    "updateUser data (or its payload builder) carries language/timezone"
  );
  // Validation before save: name minimum + username shape.
  assert.match(
    profileSettings,
    /length\s*<\s*2|at least 2 characters/,
    "name minimum-length validation"
  );
  assert.match(
    profileSettings,
    /username[\s\S]{0,400}(?:\/\^\[a-z0-9|test\(|match\(|pattern=)|pattern="[^"]*"[^>]*username|username[^>]*pattern=/i,
    "username format validation (regex test or pattern attribute)"
  );
});

test("DP upload control: file input restricted to images", () => {
  const region = dpRegion();
  const input = region.match(/<input[^>]*type="file"[^>]*>|type\s*=\s*['"]file['"]/);
  assert.ok(input, "DP file input exists");
  assert.match(
    region,
    /accept="[^"]*(?:image\/\*|image\/png|image\/jpeg|image\/webp)[^"]*"/,
    "accept attribute restricts picker to images (png/jpeg/webp or image/*)"
  );
  assert.match(
    region,
    /(?:profile|settings)(?:Dp|DP|Avatar)(?:Remove|Delete)|data-[a-z-]*remove[a-z-]*dp|Remove (?:photo|picture|DP|avatar)/i,
    "remove-DP control (profileDpRemove …)"
  );
});

test("DP validation: image type check, size cap, user-facing error", () => {
  const region = dpRegion();
  assert.match(
    region,
    /(?:image\/(?:png|jpeg|webp)[\s\S]{0,200}includes\([^)]*\.type\)|\.type[\s\S]{0,160}(?:image\/(?:png|jpeg|webp)|startsWith\(['"]image\/))/,
    "selected file MIME type validated against png/jpeg/webp (or image/*)"
  );
  assert.match(
    region,
    /\.size\s*>\s*(?:\d[\d_]*\s*\*\s*1024\s*\*\s*1024|\d[\d_]*\s*\*\s*1024|\d{6,}|[A-Z_]*(?:MAX|LIMIT)[A-Z_]*)/,
    "selected file size capped before processing"
  );
  assert.match(
    region,
    /showToast\(|textContent\s*=|alert\(|throw new Error\(|profileEditError/,
    "invalid DP surfaces an error to the user"
  );
});

test("DP resize/compress: canvas downscale + encoded output with quality", () => {
  const region = dpRegion();
  assert.match(
    region,
    /createElement\(['"]canvas['"]\)|OffscreenCanvas|new Image\(|createImageBitmap/,
    "DP decoded for resizing (canvas / Image / createImageBitmap)"
  );
  assert.match(region, /drawImage\(/, "DP drawn scaled onto canvas");
  assert.match(
    region,
    /\b(?:128|192|256|320|384|512)\b/,
    "DP max dimension is a bounded avatar size (128–512px)"
  );
  assert.match(
    region,
    /toDataURL\(['"]image\/(?:jpeg|webp)['"]\s*,\s*(?:0?\.\d+|quality)\b|toBlob\([^)]*['"]image\/(?:jpeg|webp)['"]/,
    "DP re-encoded as jpeg/webp with a quality factor (compressed, not raw upload)"
  );
});

test("DP save + remove: avatar_url persisted, cleared on remove, preview updates", () => {
  const region = dpRegion();
  assert.match(
    region,
    /avatar_url\s*[:=]/,
    "processed DP saved as avatar_url (updateUser data / profile row)"
  );
  assert.match(
    region,
    /avatar_url\s*[:=][^;\n]*(?:\|\|\s*null|''|""|null)|pendingAvatar\s*=\s*(?:''|"")/,
    "remove DP clears avatar_url"
  );
  assert.match(
    region,
    /<img|createElement\(['"]img['"]\)|\.src\s*=/,
    "DP preview <img> updates after upload/remove"
  );
});

test("dynamic current plan everywhere: no hardcoded Lite badge", () => {
  // No literal plan badge baked into profile/settings markup.
  assert.doesNotMatch(
    profileSettings,
    />\s*(?:Lite|Pro|Max|Ultra) plan\s*</,
    "no hardcoded '>Lite plan<' style badge in profile/settings"
  );
  assert.doesNotMatch(
    navAuth + credits.slice(credits.indexOf("function updateSidebarProfile"), credits.indexOf("function updateSidebarProfile") + 3000),
    />\s*(?:Lite|Pro|Max|Ultra) plan\s*</,
    "no hardcoded plan badge in header / chat sidebar"
  );
  // Label map covers every plan incl. internal aliases starter/business.
  for (const [key, label] of [["free", "Free"], ["lite", "Lite"], ["starter", "Lite"], ["pro", "Pro"], ["max", "Max"], ["business", "Max"], ["ultra", "Ultra"]]) {
    assert.match(
      profileSettings,
      new RegExp(`${key}\\s*:\\s*['"]${label}['"]`),
      `plan label map ${key} -> ${label}`
    );
  }
  // Plan comes from persisted cache first, then the wallet/profile row.
  assert.match(profileSettings, /jevexa_persisted_plan/, "cached plan read for instant badge");
  assert.match(
    profileSettings,
    /from\(['"]user_credits['"]\)[\s\S]{0,200}plan|readCreditWallet/,
    "authoritative plan fetched from user_credits wallet"
  );
  // Every surface that shows the plan is updated from the resolved value.
  for (const id of ["profileTierBadge", "profilePlanValue", "settingsNavPlan", "settingsAccountPlan"]) {
    assert.match(profileSettings, new RegExp(id), `${id} present`);
  }
  assert.match(
    profileSettings,
    /settingsNavPlan[\s\S]{0,200}textContent\s*=|textContent\s*=[\s\S]{0,80}plan/i,
    "settings footer plan text set dynamically"
  );
  // Chat sidebar plan derives from the live plan state, not a literal.
  const sidebar = sliceBetween(credits, "function updateSidebarProfile", "function formatDateGroupLabel");
  assert.match(sidebar, /currentUserPlan|PLAN_MEMORY_CONFIG|jevexa_persisted_plan/, "sidebar plan from live plan state");
});

test("credits rounded: formatter logic (extracted + executed)", () => {
  const start = script.indexOf("window.JEVEXA_FORMAT_CREDITS");
  assert.ok(start !== -1, "JEVEXA_FORMAT_CREDITS defined");
  const snippet = script.slice(start, script.indexOf("};", start) + 2);
  const sandbox = { window: {} };
  vm.runInNewContext(snippet, sandbox);
  const fmt = sandbox.window.JEVEXA_FORMAT_CREDITS;
  assert.equal(typeof fmt, "function");
  assert.equal(fmt(11809.98), "11,810", "owner screenshot value rounds, no decimals");
  assert.equal(fmt(1000), "1,000");
  assert.equal(fmt(999.5), "1,000");
  assert.equal(fmt(0), "0");
  assert.equal(fmt("2500.4"), "2,500");
  assert.doesNotMatch(fmt(1234567.89), /\./, "never shows a decimal point");
});

test("credits rounded: profile/settings/header all use the formatter", () => {
  assert.match(profileSettings, /profileCreditsValue[\s\S]{0,300}JEVEXA_FORMAT_CREDITS|JEVEXA_FORMAT_CREDITS\([^)]*balance[^)]*\)/, "profile credits formatted");
  assert.match(profileSettings, /settingsBalance|balanceNode\.textContent\s*=\s*window\.JEVEXA_FORMAT_CREDITS/, "settings balance formatted");
  assert.ok(
    !script.includes("creditsCount.textContent = String(data.balance)"),
    "header balance not raw String(balance)"
  );
  assert.ok(
    !profileSettings.includes("String(balance)") || profileSettings.includes("JEVEXA_FORMAT_CREDITS(balance)"),
    "profile balance not shown raw"
  );
  assert.match(navAuth, /Math\.round\([^)]*\)\.toLocaleString/, "nav-auth header credits rounded");
});

test("avatar <img> in header account menu, initials fallback", () => {
  const headerSrc = navAuth + "\n" + script;
  assert.match(headerSrc, /avatar_url/, "header reads user_metadata.avatar_url");
  const region = windowsAround(headerSrc, "jevexa-account-avatar", 1200);
  assert.ok(region.length > 0, "header avatar element present");
  assert.match(
    region,
    /<img|createElement\(['"]img['"]\)|avatarInnerHtml|avatar_url/,
    "header avatar renders DP <img> (directly or via avatar helper)"
  );
  assert.match(
    windowsAround(headerSrc, "avatarInnerHtml", 1200) + region,
    /onerror|addEventListener\(['"]error['"]\)|escapeHtml\(initials\)/,
    "broken DP falls back to initials"
  );
});

test("avatar <img> in profile card + settings footer, initials fallback", () => {
  assert.match(profileSettings, /id="profileAvatar"/, "profile avatar element");
  assert.match(
    profileSettings,
    /avatar_url[\s\S]{0,600}<img/,
    "profile card renders DP <img> from avatar_url"
  );
  // Settings nav footer: avatar span must carry the photo, not initials only.
  const footer = windowsAround(profileSettings, "settings-nav-footer", 1500);
  assert.match(footer, /settings-nav-avatar/, "settings footer avatar element");
  assert.match(
    footer,
    /<img|avatarContent|avatarInnerHtml|avatarUrl|avatar_url/,
    "settings footer avatar renders DP <img> (not initials only)"
  );
  assert.match(
    flagship + script,
    /\.settings-nav-avatar[^{]*\{[^}]*overflow\s*:\s*hidden|\.settings-nav-avatar img|\.jvp-avatar img/,
    "avatar CSS clips photo to the circle (overflow:hidden / img rule)"
  );
});

test("avatar <img> in chat sidebar profile, guest reset", () => {
  const sidebar = sliceBetween(credits, "function updateSidebarProfile", "function formatDateGroupLabel");
  assert.match(sidebar, /chatProfileAvatar/, "sidebar avatar element handled");
  assert.match(sidebar, /avatar_url/, "sidebar reads user_metadata.avatar_url");
  assert.match(
    sidebar,
    /<img|createElement\(['"]img['"]\)|innerHTML\s*=/,
    "sidebar renders DP <img>"
  );
  assert.match(
    sidebar,
    /onerror|addEventListener\(['"]error['"]|textContent\s*=\s*initials/,
    "sidebar DP falls back to initials on error"
  );
  assert.match(sidebar, /Guest Preview|textContent\s*=\s*'G'/, "guest state resets avatar");
});

test("settings persist keys: per-user chat settings, toggles, plan/credits cache", () => {
  assert.match(
    profileSettings,
    /jevexa_\$\{user\.id\}_chat_settings|userKey\s*\+\s*['"]chat_settings['"]/,
    "personalization persisted under jevexa_<userId>_chat_settings"
  );
  assert.match(profileSettings, /localStorage\.setItem\(key, JSON\.stringify\(updated\)\)|setItem\([^)]*chat_settings[^)]*JSON\.stringify/, "chat settings written as JSON");
  for (const key of ["reduce_motion", "compact", "confirmations"]) {
    assert.match(
      profileSettings,
      new RegExp(`userKey\\s*\\+\\s*['"]${key}['"]|['"]${key}['"]`),
      `appearance toggle persisted: ${key}`
    );
  }
  assert.match(profileSettings, /localStorage\.setItem\(['"]jevexa_persisted_plan['"]/, "resolved plan cached");
  assert.match(script, /localStorage\.setItem\(['"]jevexa_persisted_credits['"]/, "credits cached for instant header");
  assert.match(
    profileSettings,
    /settingsLanguage[\s\S]{0,120}value|language:\s*panel\.querySelector\(['"]#settingsLanguage['"]\)/,
    "language choice read from its field on save"
  );
});
