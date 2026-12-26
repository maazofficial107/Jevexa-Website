import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const css = fs.readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const r88 = css.slice(css.indexOf("r88 compact composer"));
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");

test("r88 composer compact, engine label not truncated", () => {
  assert.match(r88, /\.chat-composer-dock\{padding:8px 10px 6px/);
  assert.match(r88, /textarea\{min-height:30px/);
  assert.match(r88, /\.chat-tier-controls\{min-height:38px/);
  assert.match(r88, /\.chat-select-trigger\{max-width:none;white-space:nowrap\}/);
  assert.ok(html.includes('id="chatTierValue" data-compact="Core 1.0x">Core 1.0x<'));
  assert.ok(html.includes('data-label="Core 1.0x"'));
  assert.ok(html.includes('<span class="chat-option-title">Jevexa Core (1.0x)</span>'));
});

test("r88 settings flat neutral, opens on General, nav labels visible", () => {
  assert.match(r88, /\.chat-custom-dialog\{background:#212121!important/);
  assert.match(r88, /\.chat-custom-nav\{background:#171717!important/);
  assert.match(r88, /grid-template-columns:244px/);
  assert.match(r88, /\.chat-plan-pill\{background:#2f2f2f!important/);
  assert.match(r88, /\.chat-memory-progress-bar\{background:#ececec!important/);
  assert.match(r88, /\.chat-custom-save-btn\{background:#ececec!important;color:#171717!important/);
  assert.match(r88, /\.chat-custom-footer\{background:#212121!important/);
  assert.doesNotMatch(r88, /linear-gradient|radial-gradient|#7c6cff|navy|purple/i);
  assert.ok(html.includes('class="chat-custom-tab active" data-tab="general"'));
  assert.ok(html.includes('class="chat-custom-pane active" id="pane-general"'));
  assert.ok(html.includes('class="chat-custom-pane" id="pane-memory" role="tabpanel" hidden'));
  assert.ok(credits.includes(`modal.querySelector('.chat-custom-tab[data-tab="general"]')?.click();`));
});

test("r89 no duplicate top bar, sidebar back reachable, light theme applies", () => {
  const r89 = css.slice(css.indexOf("r89 no duplicate top bar"));
  assert.match(r89, /\.chatbot-header\{display:none!important\}/);
  assert.match(r89, /@media\(max-width:767px\)/);
  assert.match(r89, /\.chat-sidebar-drawer-btn\{display:inline-flex!important;min-width:44px;min-height:44px/);
  assert.match(r89, /data-sidebar-minimized="true"\] \.chatbot-header\{display:flex!important/);
  assert.ok(html.includes('id="chatSidebarCloseChatBtn"'));
  assert.match(r89, /data-chat-theme="light"\][^{]*\{background:#ffffff!important/);
  assert.match(r89, /data-chat-theme="light"\] \.chat-custom-dialog/);
});

test("r89 settings wiring: live controls apply + persist, no decorative toggles", () => {
  for (const id of ["chatLanguageSelect","chatToneSelect","chatModalThemeSelect","chatDefaultTierSelect","chatModalDensitySelect","chatStreamToggle","chatEnterToSendToggle","chatAutoScrollToggle","chatShowTimestampsToggle","chatMarkdownEnabledToggle","chatMathEnabledToggle","chatCodeWrapToggle","chatVoiceSelect","chatVoiceAutoPlayToggle","chatNotifyToastsToggle","chatNotifySoundToggle","chatNotifyErrorsToggle","chatSaveHistoryToggle","chatFontSizeSelect","chatHighContrastToggle"]) {
    assert.ok(credits.includes(`'${id}'`), id);
  }
  assert.ok(credits.includes("saveCustomSettings(historyUserId)"));
  assert.ok(credits.includes("chatCustomSettings?.markdownEnabled === false"));
  assert.ok(credits.includes("chatCustomSettings?.mathEnabled !== false"));
  assert.ok(credits.includes("stream: chatCustomSettings.streamReplies !== false"));
  assert.ok(credits.includes("chatCustomSettings.enterToSend !== false"));
  assert.ok(credits.includes("chatCustomSettings.voiceAutoPlay &&"));
  assert.ok(credits.includes("customSettings: getActiveCustomSettings()"));
});

test("r90 suggestions centered, composer compact height", () => {
  const r90 = css.slice(css.indexOf("r90 suggestions centered"));
  assert.match(r90, /\.studio-cards\{width:var\(--jv-col\)!important[^}]*margin-inline:auto!important;align-self:center/);
  assert.match(r90, /\.studio-card\{justify-content:flex-start!important;text-align:left!important\}/);
  assert.match(r90, /\.chat-composer-dock\{[\s\S]*?min-height:54px;position:sticky/);
  assert.match(r90, /textarea\{min-height:32px!important/);
  assert.match(r90, /\.chat-tier-controls\{min-height:38px!important;height:38px/);
});

test("r90 single-line typer bar docks bottom after send", () => {
  const r90b = css.slice(css.indexOf("r90 ChatGPT typer bar"));
  assert.match(r90b, /grid-template-columns:minmax\(0,1fr\) auto/);
  assert.match(r90b, /border-radius:28px!important/);
  assert.match(r90b, /\.is-multiline\{border-radius:20px!important\}/);
  assert.match(r90b, /\.chat-messages\{flex:1 1 auto;min-height:0;overflow-y:auto\}/);
  assert.ok(credits.includes("classList.toggle('is-multiline'"));
  assert.ok(html.includes('<path d="M12 5v14M5 12h14"/>'));
});

test("r90 verification indicator honest: sources green, none unverified, error red", () => {
  assert.ok(credits.includes("'✓ Verified · sources below'"));
  assert.ok(credits.includes("'✕ Unverified — no sources'"));
  assert.ok(credits.includes("'✕ Error — not verified'"));
  assert.match(credits, /meta\?\.isError[\s\S]*?else if \(sourcesEl\)/);
  assert.match(css, /\.is-verified\{color:#3fb68b\}/);
  assert.match(css, /\.is-error\{color:#e5484d\}/);
});
