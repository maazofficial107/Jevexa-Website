import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const index = read("index.html"), css = read("chat-flagship.css");

test("r58 composer icons: Attach/Voice/Tools centred in their boxes", () => {
  // Owner screenshot 2026-12-24: icons stuck top-left, half outside the box.
  // The r58 block must centre them unconditionally (no media/container gate).
  const block = css.slice(css.indexOf("r58 composer icon centering"));
  assert.ok(block.length > 0, "r58 block present at end of chat-flagship.css");
  assert.match(block, /\.chat-tier-controls :is\(\.chat-attach,\.chat-voice-btn,\.chat-send\)/);
  assert.match(block, /display:inline-flex;align-items:center;justify-content:center/);
  assert.match(block, /:is\(\.chat-attach,\.chat-voice-btn\) :is\(i,svg\)/);
  assert.match(block, /display:block;width:18px;height:18px;margin:0/);
  assert.match(block, /:is\(\.chat-attach,\.chat-voice-btn\)\{\s*border-radius:12px;overflow:hidden;/);
  assert.doesNotMatch(block, /@media|@container/);
});

test("r58 same defect class: header close + scroll-bottom centred too", () => {
  const block = css.slice(css.indexOf("r58 composer icon centering"));
  assert.match(block, /:is\(\.chatbot-close,\.chat-scroll-bottom-btn\)/);
});

test("r58 preserves 44px targets and accessible names", () => {
  assert.match(css, /\.chat-tier-controls :is\(\.chat-attach,\.chat-voice-btn,\.chat-send\)\{width:44px!important;height:44px!important/);
  assert.match(index, /id="chatAttachButton" class="chat-attach" aria-label="Attach/);
  assert.match(index, /id="chatVoiceBtn" class="chat-voice-btn" aria-label="Voice input/);
  assert.match(index, /class="chat-attach" id="chatToolButton"[^>]*aria-label="Tools"/);
});

test("r58 asset version bumped", () => {
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r58-20261224"/);
  assert.ok(index.includes("r58-20261224"));
});
