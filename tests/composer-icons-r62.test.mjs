import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const index = read("index.html"), css = read("chat-flagship.css"),
  icons = read("icons.css"), flagship = read("flagship.css"), credits = read("credits.js");

test("r62 composer icons are inline SVG, no mask/emoji dependency", () => {
  // Owner screenshot 2026-12-24: Attach/Tools boxes empty (mask glyph
  // collapsed 0x0 by r59 width:auto), mic rendered as emoji fallback.
  for (const id of ["chatAttachButton", "chatVoiceBtn", "chatToolButton", "chatSend"]) {
    const btn = index.match(new RegExp(`<button[^>]*id="${id}"[^>]*>([\\s\\S]*?)</button>`));
    assert.ok(btn, `${id} button present`);
    assert.match(btn[1], /<svg class="jv-composer-icon"/, `${id} has inline SVG icon`);
    assert.doesNotMatch(btn[1], /class="fas /, `${id} no longer uses mask glyph`);
  }
  assert.match(index, /id="chatWebSearchBtn"[\s\S]*?<svg class="jv-composer-icon"/);
  const block = css.slice(css.indexOf("r62 composer icons permanent fix"));
  assert.ok(block.length > 0, "r62 block present");
  assert.match(block, /svg\.jv-composer-icon\{\s*display:block;width:20px;height:20px/);
  assert.match(block, /:is\(\.chat-attach,\.chat-voice-btn\)\{color:#dbe4f3\}/);
});

test("r62 voice toggle uses SVG mic/stop, emoji fallback removed", () => {
  assert.doesNotMatch(credits, /fa-microphone|fa-stop/);
  assert.match(credits, /jv-composer-icon[\s\S]*?M12 2a3 3 0 0 0-3 3v7/);
  assert.doesNotMatch(flagship, /content: "🎙"|Missing FA glyph fallbacks/);
});

test("r62 icons.css defines previously missing glyphs", () => {
  for (const name of ["fa-microphone", "fa-bell", "fa-message", "fa-stop",
    "fa-panel-left", "fa-box-archive", "fa-keyboard", "fa-thumbs-up"]) {
    assert.match(icons, new RegExp(`\\.${name}::before`), `${name} defined`);
  }
});

test("r62 welcome chips compact on short windows + asset version", () => {
  assert.match(css, /@media\(max-height:980px\)\{\s*#chatEmptyState\{padding-top/);
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r174-20270102"/);
  assert.ok(index.includes("r174-20270102"));
});
