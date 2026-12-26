import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const css = fs.readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const r78 = css.slice(css.indexOf("r78 calm professional chatbot"));
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("r78 chatbot: neutral charcoal, one accent, no gradients in override layer", () => {
  assert.match(r78, /--jv-ink:#1e1e1e/);
  assert.match(r78, /--jv-panel:#171717/);
  assert.match(r78, /--jv-accent:#7c6cff/);
  assert.doesNotMatch(r78, /linear-gradient|radial-gradient/);
  assert.match(r78, /background:var\(--jv-ink\)/);
});

test("r78 chatbot: duplicates removed visually, controls stay wired in DOM", () => {
  assert.match(r78, /\.jevexa-conn-badge\{display:none!important\}/);
  assert.match(r78, /\.studio-ready\{display:none!important\}/);
  assert.match(r78, /\.chatbot-header-settings-btn\{display:none!important\}/);
  assert.match(r78, /:has\(#chatSignInPrompt:not\(\[hidden\]\)\) \.workspace-credits-badge\{display:none!important\}/);
  // functionality preserved: elements still exist
  for (const id of ["chatSignInButton","chatGuestTryText","chatTierTrigger","chatThinkingTrigger","chatWebSearchBtn","chatAttachButton","chatVoiceBtn","chatSend","chatInput","chatNewConversation","chatHistorySearch","chatOpenCustomizationBtn","chatbotClose","chatBackToStudio"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
});

test("r78 chatbot: slim chrome, compact empty state and composer, chat gets height", () => {
  assert.match(r78, /grid-template-columns:264px 1px minmax\(0,1fr\)/);
  assert.match(r78, /\.chatbot-header\{min-height:52px;height:52px/);
  assert.match(r78, /--jv-col:min\(800px,calc\(100% - 32px\)\)/);
  assert.match(r78, /\.studio-logo\{width:40px;height:40px/);
  assert.match(r78, /#chatWelcomeTitle\{font-size:clamp\(26px,3\.2vw,32px\)/);
  assert.match(r78, /\.studio-card\{min-height:40px;padding:9px 14px;border-radius:10px/);
  assert.match(r78, /\.chat-composer-dock\{[^}]*border-radius:16px/);
  assert.match(r78, /textarea\{min-height:30px/);
  assert.match(r78, /\.message\.bot \.msg-content\{background:transparent;border:0;box-shadow:none/);
  assert.match(r78, /\.message\.user \.msg-content\{background:#2f2f2f/);
  assert.match(r78, /\.message \.msg-avatar\{display:none\}/);
});

test("r78 chatbot: mobile drawer, touch targets, safe-area composer", () => {
  assert.match(r78, /@media\(max-width:767px\)/);
  assert.match(r78, /\.chat-sidebar\{width:min\(84vw,300px\)/);
  assert.match(r78, /env\(safe-area-inset-bottom\)/);
  assert.match(r78, /min-width:44px!important;min-height:44px!important/);
});
