import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const credits = readFileSync(new URL("../credits.js", import.meta.url), "utf8");
const build = readFileSync(new URL("../scripts/build-assets.mjs", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");

// r172: landscape 844x390 guest — after the reply auto-scroll, the
// Sign-in pill (y12-48) overlapped/hid the "Hello" bubble (y6).
// Root causes: (1) the short-desktop 68px padding rule sat after the
// landscape-phone 16px rule with equal specificity and won at
// >=768px wide; (2) scroll-to-bottom in a ~216px-tall messages
// viewport pushed the short first exchange under the header.
test("r172: landscape coarse padding wins over short-desktop rule", () => {
  const shortDesktop = css.indexOf(
    "@media(min-width:768px) and (max-height:500px){\n #chatbotWindow .chat-messages{padding-top:68px;scroll-padding-top:68px}");
  assert.ok(shortDesktop > 0, "short-desktop 68px rule present");
  const r172 = css.indexOf("r172 landscape bubble/header overlap");
  assert.ok(r172 > shortDesktop, "r172 block must come after short-desktop rule");
  const tail = css.slice(r172);
  assert.match(tail,
    /@media\(orientation:landscape\) and \(max-height:500px\) and \(pointer:coarse\)\{\s*#chatbotWindow \.chat-messages\{padding-top:16px;scroll-padding-top:16px\}\s*\}/);
  // Fine-pointer short desktop keeps its floating-band padding.
  assert.match(css, /padding-top:68px;scroll-padding-top:68px/);
});

test("r172: auto-scroll anchors latest user bubble in short landscape", () => {
  assert.match(credits, /function chatAutoScrollTarget\(\)/);
  assert.match(credits,
    /matchMedia\?\.\('\(orientation: landscape\) and \(max-height: 500px\)'\)/);
  // Safe top derives from the actual header controls (pill/new/model).
  assert.match(credits, /'#chatSignInButton', '\.chat-new-top-btn', '\.chat-model-top-btn'/);
  assert.match(credits, /safeTop \+ 8 - messagesRect\.top/);
  // Long replies still follow the bottom; manual scroll-up is kept.
  assert.match(credits,
    /exchangeBottom - bubbleTop > Math\.max\(messages\.clientHeight, 180\) \+ 140/);
  assert.match(credits, /parkedAtAnchor/);
  assert.match(credits, /isScrolledNearBottom\(140\) \|\| parkedAtAnchor/);
  // Both auto-scroll paths use the anchored target; the explicit
  // scroll-to-bottom button still goes to the true bottom.
  assert.match(credits, /const \{ target, anchor \} = chatAutoScrollTarget\(\)/);
  assert.match(credits, /messages\.scrollTop = chatAutoScrollTarget\(\)\.target/);
  assert.match(credits,
    /scrollBottomBtn[\s\S]{0,400}messages\.scrollTo\(\{ top: messages\.scrollHeight, behavior: 'smooth' \}\)/);
});

test("r172: asset version bumped everywhere", () => {
  assert.match(build, /ASSET_VERSION = "r177-20270102"/);
  assert.match(index, /r177-20270102/);
  assert.doesNotMatch(index, /r171-20270101/);
});
