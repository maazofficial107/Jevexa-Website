import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const css = fs.readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const dock = css.slice(css.indexOf("r98 mobile GPT-dock"));
const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");

test("r98 mobile GPT-dock: composer docked bottom on empty state, mobile only", () => {
  assert.ok(dock.length > 0, "dock block present");
  // Scoped to phones so the desktop centred empty state stays as-is
  assert.match(dock, /@media\(max-width:767px\)/);
  // GPT mobile order: heading, suggestions, guest row, composer, notice
  assert.match(dock, /\.studio-hero\{\s*order:1/);
  assert.match(dock, /\.studio-cards\{\s*order:2/);
  assert.match(dock, /\.chat-signin-prompt\{\s*order:3;margin-top:auto!important/);
  assert.match(dock, /\.chat-composer-dock\{\s*order:4/);
  assert.match(dock, /margin-bottom:calc\(10px \+ env\(safe-area-inset-bottom\)\)!important/);
  // Signed-in empty: composer takes the spring itself
  assert.match(dock, /:has\(#chatSignInPrompt\[hidden\]\) \.chat-composer-dock\{\s*margin-top:auto!important\}/);
});

test("r98 mobile GPT-dock: keyboard + long text + menus stay clear", () => {
  // Suggestions yield while keyboard open / multiline so nothing overlaps
  assert.match(dock, /chat-keyboard-open:has\(#chatEmptyState:not\(\[hidden\]\)\) \.studio-cards/);
  assert.match(dock, /:has\(\.chat-composer-dock\.is-multiline\) \.studio-cards\{\s*display:none!important\}/);
  // Long text capped and scrolls inside the dock, growing upward
  assert.match(dock, /\.chat-composer-dock\.is-multiline\{\s*max-height:min\(calc\(var\(--vvh\)\*\.46\),360px\)\}/);
  // + menu opens upward; select menus capped to visual viewport
  assert.match(dock, /\.chat-plus-menu\{\s*bottom:calc\(100% \+ 10px\)!important;top:auto!important/);
  assert.match(dock, /max-height:calc\(var\(--vvh,100dvh\) - 96px\)!important/);
  // Keyboard plumbing it relies on still exists in credits.js
  assert.ok(credits.includes("chat-keyboard-open"));
  assert.ok(credits.includes("--vvh"));
  // Instant menu is JS-positioned above its trigger
  assert.ok(credits.includes("control.menu.dataset.placement = 'above'"));
  // Position must beat legacy mobile top:auto!important pinning
  assert.ok(credits.includes("setProperty('top'"));
  assert.ok(credits.includes("'important'"));
});
