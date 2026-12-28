import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const block = css.slice(css.indexOf("r98 chatbot disclaimer"));

test("r98 disclaimer: one small line under the composer, exact wording", () => {
  assert.ok(block.length > 0, "disclaimer CSS block present");
  const matches = html.match(/class="chat-disclaimer"/g) || [];
  assert.equal(matches.length, 1, "exactly one chat disclaimer element");
  assert.ok(
    html.includes('<p class="chat-disclaimer">Jevexa AI can make mistakes. Verify important information.</p>'),
  );
  // Sits after the composer dock, before the settings modal
  const dock = html.indexOf('class="chat-composer-dock"');
  const disclaimer = html.indexOf('class="chat-disclaimer"');
  const modal = html.indexOf('id="chatCustomizationModal"');
  assert.ok(dock > -1 && disclaimer > dock && disclaimer < modal);
  // Shared tool notice template is untouched (other tools keep theirs)
  assert.ok(html.includes('<p class="ai-disclaimer">Jevexa AI can make mistakes. Verify important information.</p>'));
});

test("r98 disclaimer: readable, centred, stable on every device", () => {
  assert.match(block, /\.chat-disclaimer\{[^}]*text-align:center/);
  assert.match(block, /font-size:11\.5px/);
  assert.match(block, /color:#9a9a9a/);
  // Light + System-light themes get dark-enough muted text
  assert.match(block, /\[data-chat-theme="light"\] \.chat-disclaimer\{color:#5d5d5d\}/);
  assert.match(block, /\[data-chat-theme="system"\] \.chat-disclaimer\{color:#5d5d5d\}/);
  // Desktop empty order: composer, disclaimer, suggestions
  assert.match(block, /:has\(#chatEmptyState:not\(\[hidden\]\)\) \.chat-disclaimer\{\s*order:4/);
  assert.match(block, /:has\(#chatEmptyState:not\(\[hidden\]\)\) \.studio-cards\{order:5\}/);
  // Mobile: last row inside safe-area, composer directly above it
  assert.match(block, /@media\(max-width:767px\)/);
  assert.match(block, /order:5;margin-bottom:0;\s*padding-bottom:calc\(8px \+ env\(safe-area-inset-bottom\)\)/);
  // Keyboard open / short landscape: disclaimer yields, dock keeps safe gap
  assert.match(block, /chat-keyboard-open \.chat-disclaimer\{display:none!important\}/);
  assert.match(block, /@media\(max-height:500px\)\{\s*#chatbotWindow \.chat-disclaimer\{display:none!important\}/);
});

test("r98 final polish: mobile void, tablet single-line, drawer scrim, tab fade", () => {
  const polish = css.slice(css.indexOf("r98 final polish"));
  assert.ok(polish.length > 0, "polish block present");
  // Mobile suggestions stay above guest row; heading balanced lower
  assert.match(polish, /:has\(#chatEmptyState:not\(\[hidden\]\)\) \.studio-cards\{order:2\}/);
  assert.match(polish, /margin-top:clamp\(96px,24dvh,210px\)!important/);
  // Drawer scrim restored (r83 !important kill overridden), tap-outside in JS
  assert.match(polish, /chat-history-open::after\{\s*display:block!important;[^}]*background:rgba\(0,0,0,\.55\)/);
  const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");
  assert.ok(credits.includes("!sidebar?.contains(e.target)"));
  // Settings tab strip right-edge fade affordance
  assert.match(polish, /mask-image:linear-gradient\(to right,#000 calc\(100% - 36px\),transparent\)/);
  // Tablet composer uses real main width; empty composer never latches multiline
  assert.match(polish, /@media\(min-width:768px\) and \(max-width:1024px\)/);
  assert.match(polish, /\.chat-composer-dock\{\s*width:min\(800px,calc\(100% - 24px\)\)!important/);
  assert.ok(credits.includes("Boolean(input.value.trim())"));
});
