import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const css = fs.readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const r78 = css.slice(css.indexOf("r78 calm professional chatbot"), css.indexOf("r82 image loading"));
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

test("r79/r80: gradient leaks reset at matching specificity, flat controls", () => {
  assert.match(css, /:not\(\[data-chat-theme="light"\]\):not\(\[data-chat-theme="system"\]\) \.chat-sidebar\{background:var\(--jv-panel\)/);
  assert.match(css, /:not\(\[data-chat-theme="light"\]\):not\(\[data-chat-theme="system"\]\) \.chat-new-button\{background:var\(--jv-panel2\)/);
  assert.match(css, /:not\(\[data-chat-theme="light"\]\):not\(\[data-chat-theme="system"\]\) \.message\.user \.msg-content\{background:#2f2f2f/);
  assert.match(css, /:not\(\[data-chat-theme="light"\]\):not\(\[data-chat-theme="system"\]\) \.chat-composer-dock\{background:#2a2a2a/);
  assert.match(css, /\.chat-send\{background:var\(--jv-accent\);box-shadow:none\}/);
  assert.match(css, /\.workspace-back-btn i\{color:var\(--jv-muted\)!important/);
  assert.match(css, /\.chat-select-trigger\{border-radius:10px!important/);
  assert.match(css, /\.chatbot-header\{display:flex;grid-template-areas:none/);
});

test("r80: single guest sign-in prompt, no repeated 100-credits pitch in chat", () => {
  const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");
  assert.doesNotMatch(credits, /Sign in for 100 free credits/);
  assert.doesNotMatch(credits, /guest tries left · Sign up for 100/);
  assert.match(html, /id="chatGuestTryText">Free preview: 3 of 3 guest tries left</);
  assert.equal((html.match(/id="chatSignInButton"/g) || []).length, 1);
});

test("r80: composer controls stay visible, first message never clips", () => {
  assert.match(css, /\.chat-composer-dock\{max-height:min\(42dvh,340px\)/);
  assert.match(css, /textarea\{max-height:min\(120px,22dvh\);overflow-y:auto\}/);
  assert.match(css, /\.chat-tier-controls\{flex:none;position:sticky;bottom:0\}/);
  assert.match(css, /\.chat-messages\{scroll-padding-top:72px/);
});

test("r81 owner concept: no Workspaces sidebar rows, plain suggestion rows, Ask JEVEXA", () => {
  assert.match(css, /\.studio-side\{display:none!important\}/);
  assert.match(css, /\.studio-cards\{flex-direction:column/);
  assert.match(css, /\.chat-send\{background:#ffffff!important;color:#171717!important;border-radius:50%!important\}/);
  assert.match(html, /How can I help you today\?/);
  assert.match(html, /placeholder="Ask JEVEXA"/);
});

test("r85 composer textarea flex-grows, placeholder visible, guest tries once, one Retry", () => {
  assert.match(css, /\.chat-input-area\{flex:1 1 240px!important;min-width:200px!important/);
  assert.match(css, /textarea\{width:100%!important;min-width:180px/);
  assert.match(css, /textarea::placeholder\{color:#9a9a9a!important;opacity:1!important\}/);
  assert.match(css, /:has\(#chatSignInPrompt:not\(\[hidden\]\)\) \.chat-credit-notice\{display:none!important\}/);
  assert.match(css, /:has\(\.chat-turnstile-notice:not\(\[hidden\]\)\) \.chat-retry-btn\{display:none!important\}/);
  assert.match(css, /body:has\(#chatbotWindow\.open\) \.mesh-bg/);
});

test("r86 composer grid rebuild, no decoration, heading only", () => {
  assert.match(css, /\.chat-composer-dock\{\s*display:grid!important;grid-template-columns:minmax\(0,1fr\)/);
  assert.match(css, /\.chat-input-area\{grid-row:2/);
  assert.match(css, /\.chat-tier-controls\{\s*grid-row:3;display:flex!important/);
  assert.match(css, /\.studio-card::after,#chatbotWindow \.studio-card::before\{display:none!important/);
  assert.match(css, /\.studio-heading p\{display:none!important\}/);
  assert.match(css, /\.chat-history-search input\{background:#262626!important/);
});
