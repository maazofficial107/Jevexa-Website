import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const index = read("index.html"), css = read("chat-flagship.css"), credits = read("credits.js");

test("r57 welcome: spec headline, calm chips, no decorative waves/promo", () => {
  assert.match(index, /How can I help you today\?/); // r81 owner-approved heading
  assert.match(index, /Your intelligent workspace for ideas, research, creation, and productivity\./);
  assert.doesNotMatch(index, /studio-waves/);
  assert.match(css, /#chatEmptyState \.studio-cards\{display:flex;flex-wrap:wrap/);
  assert.match(css, /\.studio-dashboard\{display:none!important\}/);
  assert.match(index, /Jevexa models ·/);
  assert.match(index, /placeholder="Ask JEVEXA"/);
});

test("r57 geometry: sidebar 252/rail 60, header 56, column 860", () => {
  assert.match(css, /grid-template-columns:252px 1px minmax\(0,1fr\)/);
  assert.match(css, /data-sidebar-minimized="true"\]\{grid-template-columns:60px/);
  assert.match(css, /\.chatbot-header\{min-height:56px;height:56px/);
  assert.match(css, /--jv-col:min\(860px,100%\)/);
  assert.match(credits, /jevexa_chat_sidebar_minimized/);
});

test("r57 keyboard/viewport: dvh+svh, safe-area, 16px, no zoom disable", () => {
  assert.match(index, /interactive-widget=resizes-content/);
  assert.match(index, /viewport-fit=cover/);
  assert.doesNotMatch(index, /user-scalable=no|maximum-scale=1/);
  assert.match(css, /height:100svh;height:var\(--vvh,100dvh\)/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /chat-keyboard-open \.chat-composer-dock/);
  assert.match(credits, /visualViewport\.addEventListener\('resize'/);
  assert.match(credits, /\[0, 180, 450\]/);
  assert.match(css, /@media\(max-width:767px\)[\s\S]*font-size:16px!important/);
});

test("r57 mobile: drawer, 44px targets, menus in viewport, no h-scroll", () => {
  assert.match(css, /width:min\(86vw,320px\);transform:translateX\(-105%\)/);
  assert.match(css, /\.chat-send\{width:44px;height:44px;min-width:44px;min-height:44px/);
  assert.match(css, /\.chat-select-menu\{position:fixed;left:12px!important;right:12px/);
  assert.match(css, /\.chat-messages\{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden/);
});

test("r57 honest labels preserved, no invented models", () => {
  for (const label of ["Plan an App", "Design an Agent", "Engines &amp; Models", "Chat Tools"])
    assert.ok(index.includes(label), label);
  assert.doesNotMatch(index, /ChatGPT v4|Zyricon|Image Generator|AI Presentation/);
  assert.match(index, /Jevexa Fast \(1\.0x\)/);
  assert.match(index, /Jevexa Deep \(5\.0x\)/);
  assert.match(index, /Jevexa Expert \(8\.0x\)/);
  assert.doesNotMatch(index, /Deep Reasoning/);
});
