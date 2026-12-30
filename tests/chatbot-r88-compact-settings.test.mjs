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
  assert.ok(html.includes('id="chatTierValue" data-compact="Fast 1.0x">Fast 1.0x<'));
  assert.ok(html.includes('data-label="Fast 1.0x"'));
  assert.ok(html.includes('<span class="chat-option-title">Jevexa Fast (1.0x)</span>'));
});

test("r88 settings flat neutral, opens on General, nav labels visible", () => {
  assert.match(r88, /\.chat-custom-dialog\{background:#212121!important/);
  assert.match(r88, /\.chat-custom-nav\{background:#171717!important/);
  assert.match(r88, /grid-template-columns:244px/);
  assert.match(r88, /\.chat-plan-pill\{background:#2f2f2f!important/);
  assert.match(r88, /\.chat-memory-progress-bar\{background:#ececec!important/);
  assert.match(r88, /\.chat-custom-save-btn\{background:#ececec!important;color:#171717!important/);
  assert.match(r88, /\.chat-custom-footer\{background:#212121!important/);
  // No decorative gradients; the r98 settings tab scroll-fade mask is
  // an affordance, not decoration, so mask lines are excluded.
  assert.doesNotMatch(r88.replace(/-?webkit-mask-image:[^;]+;|mask-image:[^;]+;/g, ""), /linear-gradient|radial-gradient|#7c6cff|navy|purple/i);
  assert.ok(html.includes('class="chat-custom-tab active" data-tab="general"'));
  assert.ok(html.includes('class="chat-custom-pane active" id="pane-general"'));
  assert.match(html, /class="chat-custom-pane" id="pane-memory" role="tabpanel" aria-labelledby="chat-tab-memory" hidden/);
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

test("r98k verification indicator: green only with sources, amber only when search failed, else hidden", () => {
  assert.ok(credits.includes("'✓ Verified · sources below'"));
  assert.ok(credits.includes("'⚠ No live sources — may be outdated'"));
  assert.ok(!credits.includes("✕ Unverified — no sources"), "per-message unverified noise removed");
  assert.ok(credits.includes("'✕ Error — not verified'"));
  assert.match(credits, /meta\?\.isError[\s\S]*?else if \(sourcesEl\)[\s\S]*?searchState !== 'off'/);
  assert.match(credits, /canonicalThinkingPref\(meta\.thinkingLevel\) !== 'instant'/);
  assert.match(css, /\.is-verified\{color:#3fb68b\}/);
  assert.match(css, /\.is-error\{color:#e5484d\}/);
});

test("r91 clean bar: plus left menu, reasoning+mic+send right only", () => {
  const r91 = css.slice(css.indexOf("r91 clean typer bar"), css.indexOf("r125 screenshot fix"));
  assert.ok(html.includes('id="chatPlusButton"'));
  assert.ok(html.includes('id="chatPlusMenu"'));
  assert.ok(html.indexOf('id="chatPlusButton"') < html.indexOf('id="chatInput"'));
  for (const id of ["chatAttachButton", "chatWebSearchBtn", "chatToolButton"]) {
    assert.ok(credits.includes(`plusMenu.appendChild(`), id);
  }
  assert.ok(credits.includes("buildPlusRow(attachButton"));
  assert.ok(credits.includes("buildPlusRow(toolBtn"));
  assert.ok(!credits.includes("engineRow.appendChild(tierWrap)")); // r93 engine moved to Instant menu
  assert.match(r91, /\.chat-plus-wrap\{order:1/);
  assert.match(r91, /\.chat-input-area\{order:2;flex:1 1 0;min-width:0/);
  assert.match(r91, /\.chat-tier-controls\{order:3;flex:none;margin-left:auto\}/);
  assert.match(r91, /\.chat-plus-menu\{position:absolute;bottom:calc\(100% \+ 10px\)/);
});

test("r91 multiline full width, controls bottom row, Enter/Shift+Enter", () => {
  const r91 = css.slice(css.indexOf("r91 clean typer bar"), css.indexOf("r125 screenshot fix"));
  assert.match(r91, /\.is-multiline \.chat-input-area\{order:1;flex:1 1 100%\}/);
  assert.match(r91, /\.is-multiline \.chat-plus-wrap\{order:2\}/);
  assert.match(r91, /\.is-multiline \.chat-tier-controls\{order:3\}/);
  assert.ok(credits.includes("input.value.includes('\\n') || input.scrollHeight > 48"));
  assert.ok(credits.includes("dock?.classList.remove('is-multiline')"));
  assert.match(credits, /enterToSend[\s\S]*?!event\.shiftKey/);
});

test("r91 selected rows neutral grey, settings toast only on change", () => {
  const r91 = css.slice(css.indexOf("r91 selected model"), css.indexOf("r125 screenshot fix"));
  assert.match(r91, /aria-selected="true"\]\{background:rgba\(255,255,255,\.09\)!important/);
  assert.doesNotMatch(r91, /139,92,246|purple|#c4b5fd/i);
  // r132: snapshot also captures composer reasoning so Cancel restores it.
  assert.ok(credits.includes("settingsSnapshotOnOpen = JSON.stringify({ ownerId: historyUserId || null, settings: chatCustomSettings, composerThinking: currentThinkingLevel })"));
  assert.match(credits, /const changed = langDiverged \|\| \(settingsSnapshotOnOpen !== null[\s\S]*?if \(changed\) \{[\s\S]*?Settings saved successfully/);
});

test("r92 empty bar is ONE row: plus, textarea flex-1, reasoning/mic/send right", () => {
  const r92 = css.slice(css.indexOf("r92 single-line bar fix"));
  assert.match(r92, /\.chat-composer-dock\{display:flex!important;flex-direction:row!important;flex-wrap:wrap!important;align-items:center!important;[^}]*min-height:54px!important;border-radius:28px!important\}/);
  assert.match(r92, /\.chat-plus-wrap\{order:1!important;flex:0 0 auto!important;width:auto!important/);
  assert.match(r92, /\.chat-input-area\{order:2!important;flex:1 1 0!important;min-width:0!important;width:auto!important/);
  assert.match(r92, /\.chat-tier-controls\{order:3!important;flex:0 0 auto!important;width:auto!important;[^}]*margin-left:auto!important/);
  assert.match(r92, /\.is-multiline \.chat-input-area\{order:1!important;flex:1 1 100%!important;width:100%!important\}/);
  assert.match(r92, /\.is-multiline \.chat-plus-wrap\{order:2!important\}/);
  assert.match(r92, /\.is-multiline \.chat-tier-controls\{order:3!important\}/);
  // DOM order: plus before textarea before tier controls (single row)
  assert.ok(html.indexOf('id="chatPlusButton"') < html.indexOf('id="chatInput"'));
  assert.ok(html.indexOf('id="chatInput"') < html.indexOf('class="chat-tier-controls"'));
});

test("r92 Shift+Enter inserts real newline, Enter sends", () => {
  assert.match(credits, /if \(!shouldSend\) \{[\s\S]*?input\.setRangeText\('\\n', start, end, 'end'\)/);
  assert.match(credits, /enterToSend[\s\S]*?!event\.shiftKey/);
  assert.ok(credits.includes("input.dispatchEvent(new Event('input', { bubbles: true }))"));
});

test("r92 Escape closes menu/modal only, never navigates home", () => {
  const premium = fs.readFileSync(new URL("../premium.js", import.meta.url), "utf8");
  assert.ok(premium.includes("path === '/tools/ai-chatbot'"));
  assert.ok(premium.includes("#chatPlusMenu:not([hidden])"));
  assert.match(credits, /Escape' && !plusMenu\.hidden\) \{[\s\S]*?stopImmediatePropagation\(\)/);
});

test("r93 plus GPT position, Instant right, combined Thinking+Engine menu", () => {
  const r93 = css.slice(css.indexOf("r93 owner screenshots"));
  assert.match(r93, /\.chat-composer-dock\{padding:8px 8px 8px 12px!important\}/);
  assert.match(r93, /\.chat-plus-btn svg\{width:20px!important;height:20px!important\}/);
  assert.match(r93, /\.chat-input-area\{margin-left:6px!important\}/);
  assert.match(r93, /\.chat-plus-menu\{border-radius:16px!important/);
  assert.ok(credits.includes("chat-model-top-btn"));
  assert.ok(credits.includes("tierMenu.classList.add('chat-kimi-menu')"));
  assert.ok(credits.includes("tierWrap.hidden = true"));
  assert.ok(credits.includes("o.dataset.group = 'tier'"));
  assert.match(credits, /selectOption\(target\.dataset\.group \|\| name, target\)/);
  assert.match(credits, /name === 'tier' \? 320 : 280/); // Thinking Effort subtitles menu width
});

test("r94 Escape closes combined menu, plus menu has no engine", () => {
  assert.ok(credits.includes("closeSelector(openSelectorName, true)"));
  assert.ok(!credits.includes("selectorControls.thinking.trigger?.focus"));
  assert.ok(!credits.includes("chat-plus-engine"));
});

test("r95 Instant menu placement, compact no-cut rows (r98h: downward when it fits)", () => {
  assert.ok(credits.includes("r98h owner: open DOWNWARD from the click trigger"));
  assert.match(credits, /if \(name === 'thinking'\) \{[\s\S]*?dataset\.placement = 'above';[\s\S]*?triggerRect\.top - menuHeight - 8/);
  const r95 = css.slice(css.indexOf("r95 Instant combined menu"));
  assert.match(r95, /#chatThinkingOptions \.chat-select-option\{min-height:34px!important/);
  assert.match(r95, /#chatThinkingOptions \.chat-option-sub\{display:none!important\}/);
  assert.match(r95, /#chatThinkingOptions\{width:min\(300px/);
});

test("r96 menu polish professional flat menus", () => {
  const r96 = css.slice(css.indexOf("r96 menu polish"));
  assert.match(r96, /border-radius:16px!important;padding:6px!important/);
  assert.match(r96, /#chatThinkingOptions \.chat-select-option\{min-height:36px!important/);
  assert.match(r96, /aria-selected="true"\]\{background:rgba\(255,255,255,\.08\)!important/);
  assert.match(r96, /\.chat-menu-section-engine\{border-top:1px solid/);
  assert.match(r96, /\.chat-option-plan\{margin-left:auto/);
  assert.ok(credits.includes("r96 menu polish: grey SVG lock / white SVG check, no emoji"));
  assert.ok(!credits.includes("locked ? '🔒'"));
  assert.ok(css.includes(".chat-menu-section-engine"));
});

test("r97 Qwen-style model top-left, thinking in composer", () => {
  assert.ok(credits.includes("r97 Qwen-style layout"));
  assert.ok(credits.includes("chat-model-top-btn"));
  assert.ok(credits.includes("Jevexa Fast 1.0x"));
  assert.ok(credits.includes("Fastest everyday answers"));
  assert.ok(credits.includes("Deeper analysis & code"));
  assert.ok(credits.includes("Strongest expert-level reasoning"));
  assert.ok(!credits.includes("chat-thinking-effort-row"));
  assert.ok(!credits.includes(">Kimi"));
  assert.ok(!credits.includes(">Qwen"));
  const r97 = css.slice(css.indexOf("r97 Qwen-style layout"));
  assert.match(r97, /\.chat-model-top-btn\{position:absolute;top:14px;left:20px/);
  assert.match(r97, /#chatTierOptions\.chat-kimi-menu\{width:min\(420px/);
  assert.match(r97, /border-radius:20px!important/);
  assert.match(r97, /#chatTierOptions \.chat-option-title\{font-size:16px!important/);
  assert.match(r97, /#chatTierOptions \.chat-option-sub\{display:block!important;font-size:13px!important/);
  assert.match(r97, /#chatThinkingOptions\{width:min\(280px/);
  assert.match(r97, /@media\(max-width:767px\)/);
});


test("r98h compact menus downward + slim neutral scrollbar + orbit 28s", () => {
  const r98h = css.slice(css.indexOf("r98h owner screenshots"));
  assert.match(r98h, /#chatTierOptions\.chat-kimi-menu\{width:min\(320px/);
  assert.match(r98h, /#chatThinkingOptions\{width:min\(280px/); // subtitle layer overrides r98h 244px (slice runs to EOF)
  assert.match(r98h, /::-webkit-scrollbar\{width:8px;height:8px\}/);
  assert.match(r98h, /::-webkit-scrollbar-button\{display:none/);
  assert.ok(credits.includes("spaceBelow >= menuHeight + 8"));
  const flagship = fs.readFileSync(new URL("../flagship.css", import.meta.url), "utf8");
  assert.match(flagship, /scrollbar-color: rgba\(140,140,140,\.45\) transparent/);
  assert.ok(!flagship.includes("linear-gradient(180deg, var(--jv-purple), var(--jv-blue))"));
  const anim = fs.readFileSync(new URL("../flagship-anim.css", import.meta.url), "utf8");
  assert.match(anim, /--dur:28s/);
  assert.match(anim, /nth-child\(1\)\{animation-delay:-22s/);
});
