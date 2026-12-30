import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const html = read("index.html");
const animCss = read("flagship-anim.css");
const chatCss = read("chat-flagship.css");

// Owner screenshots 2026-12-31: support welcome line clipped top/bottom;
// chatbot sidebar had no visible way back to the main studio.

test("r145 support welcome: messages area cannot collapse below the welcome text", () => {
  // Root cause was flex:1 + min-height:0 inside a shrink-to-fit flex card:
  // the welcome text contributed ~0 intrinsic height and was squeezed to a
  // clipped sliver with scroll arrows. The messages area must reserve at
  // least the welcome height (desktop 3 lines, phone 4-5 lines).
  const rule = animCss.match(/#supportModal \.support-ai-messages\{([^}]*)\}/);
  assert.ok(rule, "support messages rule exists");
  assert.match(rule[1], /min-height:\s*(7[2-9]|8\d|9\d|1\d\d)px/,
    "messages min-height reserves welcome height, not 0");
  assert.doesNotMatch(rule[1], /min-height:\s*0/);
  assert.match(animCss, /@media\(max-width:768px\)\{[^}]*#supportModal \.support-ai-messages\{min-height:\s*(9\d|1\d\d)px/,
    "phone messages min-height fits wrapped welcome");
  // Wording unchanged, exactly once.
  const welcome = "Hi! I’m JEVEXA’s AI Support Assistant. Ask me about plans, credits, tools, refunds, or account help — in English, Roman Urdu, or Urdu.";
  assert.equal(html.split(welcome).length - 1, 1, "welcome wording unchanged, once");
  // Rest of panel untouched: human chip + button still present.
  assert.match(html, /data-support-chip="I need human support">Human support</);
  assert.match(html, /id="supportHumanButton">Contact Human Support \(Maaz\)</);
});

test("r145 chatbot sidebar: small Back to Studio row under logo, before New Chat, once", () => {
  const sidebar = html.slice(html.indexOf('id="chatSidebar"'), html.indexOf('id="chatSidebarResizer"'));
  const rows = sidebar.match(/class="chat-back-studio-row"/g) || [];
  assert.equal(rows.length, 1, "exactly one Back to Studio sidebar row");
  const rowIdx = sidebar.indexOf("chat-back-studio-row");
  const brandIdx = sidebar.indexOf("chat-sidebar-brand-tag");
  const newChatIdx = sidebar.indexOf('id="chatNewConversation"');
  assert.ok(brandIdx > -1 && rowIdx > brandIdx, "row is under the JEVEXA logo");
  assert.ok(newChatIdx > -1 && rowIdx < newChatIdx, "row is before New Chat");
  assert.match(sidebar, /<a href="\/" class="chat-back-studio-row" aria-label="Back to Studio">/);
  assert.match(sidebar, /chat-back-studio-row"[^>]*><i class="fas fa-arrow-left" aria-hidden="true"><\/i><span>Back to Studio<\/span><\/a>/);
});

test("r145 Back to Studio row: same sidebar style, smaller and muted, no box/pill/gradient", () => {
  const r145 = chatCss.slice(chatCss.indexOf("r145 back-to-studio"));
  assert.ok(r145.length > 0, "r145 CSS block exists");
  const rule = r145.match(/#chatbotWindow \.chat-sidebar \.chat-back-studio-row\{([^}]*)\}/);
  assert.ok(rule, "row rule exists");
  assert.match(rule[1], /font-size:\s*12\.5px/, "smaller than New Chat 13.5px");
  assert.match(rule[1], /color:\s*var\(--jv-side-muted\)/, "muted/halka");
  assert.match(rule[1], /min-height:\s*30px/, "compact stable height");
  assert.doesNotMatch(rule[1], /border:|gradient|box-shadow|border-radius:\s*999/);
  assert.match(r145, /\.chat-back-studio-row:hover\{background:var\(--jv-side-hover\)/);
  // Collapsed rail: icon-only centred target, label hidden, aria-label kept in HTML.
  assert.match(r145, /data-sidebar-minimized="true"\] \.chat-back-studio-row\{[^}]*width:40px/);
  assert.match(r145, /data-sidebar-minimized="true"\] \.chat-back-studio-row span\{display:none\}/);
  // Phone: comfortable tap target without growing the text.
  assert.match(r145, /@media\(max-width:767px\)\{[^}]*\.chat-back-studio-row\{min-height:40px;/);
});

test("r145 Back to Studio label localises via existing dictionary key", () => {
  for (const f of ["i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-ar.js", "i18n-es.js", "i18n-fr.js", "i18n-de.js"]) {
    assert.match(read(f), /"Back to Studio":/, `${f} has Back to Studio key`);
  }
});

test("r145 content generation compact at 100%: controls one row, smaller textarea/panel", () => {
  const r145 = animCss.slice(animCss.indexOf("r145 tool-page compact"));
  assert.ok(r145.length > 0, "compact block exists");
  assert.match(r145, /#contentWorkspace \.content-tool-controls\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\);gap:10px\}/,
    "type/tone/length stay on one row instead of wrapping");
  assert.match(r145, /#contentWorkspace #contentTopic\{min-height:118px/);
  assert.match(r145, /#contentWorkspace \.content-tool-panel\{padding:22px;gap:22px/);
  assert.match(r145, /#contentWorkspace #contentGenerate\{min-height:44px/);
  assert.match(r145, /#contentWorkspace \.workspace-container,#socialWorkspace \.workspace-container\{max-width:1240px/);
});

test("r145 social assistant compact at 100%: balanced columns, draft header not clipped", () => {
  const r145 = animCss.slice(animCss.indexOf("r145 tool-page compact"));
  assert.match(r145, /#socialWorkspace \.tool-workspace-grid\{grid-template-columns:minmax\(340px,420px\) minmax\(0,1fr\)!important;gap:18px!important\}/);
  assert.match(r145, /#socialWorkspace #socialTopic\{min-height:96px/);
  assert.match(r145, /#socialWorkspace #socialPostBody\{min-height:170px/);
  assert.match(r145, /#socialWorkspace \.social-editor-header\{flex-wrap:wrap/);
  assert.match(r145, /#socialWorkspace #socialGenerateBtn\{min-height:44px/);
  // Scoped only: no other tool workspace gets the compact treatment.
  assert.doesNotMatch(r145, /#ocrWorkspace|#analyticsWorkspace|#crmWorkspace|#dataWorkspace/);
});
