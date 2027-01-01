import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// r167 live DevTools verify defects (r166 live, 2027-01-01):
// 1) Mobile landscape rendered blank: window grid went 1-column but
//    .chat-main stayed in implicit column 2, squeezed off the right edge.
// 2) Short-height window (845x362): + menu opened upward past the top of
//    the viewport (measured top:-63), first rows clipped.
// 3) Short-height empty-state heading overlapped the model button.

const read = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const css = read("chat-flagship.css");
const credits = read("credits.js");
const build = read("scripts/build-assets.mjs");

test("r167 landscape: main pinned to column 1, resizer hidden, drawer shown", () => {
  const i = css.indexOf("@media(orientation:landscape) and (max-height:500px) and (pointer:coarse)", css.indexOf("r167 live DevTools"));
  assert.notEqual(i, -1, "landscape coarse-pointer block exists");
  const block = css.slice(i);
  assert.match(block, /\.chat-main\{[^}]*grid-column:1\/-1/, "main must span the single column");
  assert.match(block, /\.chat-sidebar-resizer\{display:none/, "resizer must not take column 1");
  assert.match(block, /\.chat-sidebar-drawer-btn\{display:inline-flex/, "drawer button visible in landscape");
  assert.match(block, /\.chat-composer-dock\{[^}]*max-width:calc\(100vw - 20px\)/, "dock fits landscape width");
});

test("r167 short height: menus height-capped and scrollable at every size", () => {
  assert.match(
    css,
    /:is\(#chatTierOptions,#chatThinkingOptions,#chatPlusMenu\)\{\s*max-height:calc\(var\(--vvh,100dvh\) - 16px\)!important;\s*overflow-y:auto!important/,
    "all chat menus capped to visual viewport with scroll"
  );
  const i = css.lastIndexOf("@media(max-height:500px)");
  assert.notEqual(i, -1);
  const block = css.slice(i, i + 900);
  assert.match(block, /studio-hero :is\(h1,h2\)\{[^}]*font-size:clamp\(22px/, "hero compacts at short height");
  assert.match(block, /\.studio-cards\{display:none/, "decorative cards hide at short height");
});

test("r167 plus menu: JS clamps menu inside visual viewport on open/resize", () => {
  assert.match(credits, /const positionPlusMenu = \(\) => \{/, "positionPlusMenu exists");
  const i = credits.indexOf("const positionPlusMenu");
  const fn = credits.slice(i, i + 2600);
  assert.match(fn, /visualViewport/, "uses visual viewport (keyboard-aware)");
  assert.match(fn, /if \(top < vTop \+ margin\) top = vTop \+ margin/, "top clamped on-screen");
  assert.match(fn, /max-height/, "menu height capped");
  assert.match(credits, /requestAnimationFrame\(positionPlusMenu\)/, "repositioned after open");
  assert.match(credits, /addEventListener\('resize', positionPlusMenu/, "repositioned on resize");
});

test("r167 asset version bumped so fixed CSS/JS cannot be served stale", () => {
  assert.match(build, /ASSET_VERSION = "r168-20270101"/);
});
