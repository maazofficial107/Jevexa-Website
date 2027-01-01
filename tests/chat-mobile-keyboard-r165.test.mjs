import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// r165 chatbot mobile keyboard contract (audit C1-C5, S1-S6 on r164 dea94da).
// Static-contract tests in the house style: they assert the FIXED behaviour
// in script.js (always-loaded), credits.js (lazy) and chat-flagship.css,
// tolerant of exact naming, but strict about the user-visible invariants:
// composer never clips behind the keyboard, a dismissed keyboard stays
// dismissed, and per-frame viewport work stays scoped to the chat window.

const read = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const script = read("script.js");
const credits = read("credits.js");
const css = read("chat-flagship.css");
const criticalCss = read("critical.css");
const js = `${script}\n${credits}`;

// --- tiny CSS rule scanner (selector { body } pairs, comments stripped) ---
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [];
for (const m of cssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  rules.push({
    selector: m[1].replace(/\s+/g, " ").trim(),
    body: m[2].replace(/\s+/g, " ").trim(),
  });
}
const rulesWhere = (pred) => rules.filter(pred);
const lastRule = (pred) => rulesWhere(pred).at(-1);

// Snippet of JS around the first occurrence of `needle` (for guard checks).
function around(src, needle, before = 600, after = 600) {
  const i = src.indexOf(needle);
  assert.notEqual(i, -1, `expected to find: ${needle}`);
  return src.slice(Math.max(0, i - before), i + needle.length + after);
}
const FOCUS_GUARD =
  /chat-keyboard-open|pointer:\s*coarse|coarsePointer|keyboardOpen|kbOpen|activeElement\s*===\s*input|wasFocused|hadFocus|keepKeyboard/;

// C2: the viewport owner must live in always-loaded script.js, not only in
// lazy credits.js — otherwise first paint / guest open has no --vvh owner.
test("r165 C2: viewport owner lives in script.js with offsetTop handling", () => {
  assert.match(script, /__jvViewportInit/, "shared init guard in script.js");
  assert.match(script, /visualViewport/, "script.js reads visualViewport");
  assert.match(script, /offsetTop/, "script.js accounts for visualViewport.offsetTop (iOS pan)");
  assert.match(script, /chat-keyboard-open/, "script.js toggles the keyboard-open class");
  assert.match(
    script,
    /visualViewport[\s\S]{0,400}?addEventListener\(\s*['"]resize['"]|addEventListener\(\s*['"]resize['"][\s\S]{0,200}?visualViewport|vv\.addEventListener\(\s*['"]resize['"]/,
    "script.js listens to visualViewport resize"
  );
});

test("r165 C2: single viewport owner — credits.js defers to the shared guard", () => {
  assert.match(
    credits,
    /if\s*\(\s*window\.__jvViewportInit\s*\)\s*return/,
    "credits.js must not start a second viewport owner"
  );
  // Baseline (no-keyboard height) must not be captured while an editable is
  // focused, or a keyboard-shrunk first measurement makes the inset 0.
  const owner = around(script, "__jvViewportInit", 200, 6000);
  assert.match(owner, /baseline/i, "owner tracks a no-keyboard baseline");
  assert.match(
    owner,
    /activeElement|editable|chatInput|focused/i,
    "baseline capture is aware of focus/editable state"
  );
});

// C3: per-frame CSS vars must be scoped to #chatbotWindow, not :root, so a
// keyboard animation does not invalidate styles for the whole document.
test("r165 C3: chat viewport vars are set on the chat window, not documentElement", () => {
  const chatVars = ["--vvh", "--vvh-top", "--vv-left", "--vv-width", "--kb-height", "--keyboard-inset-bottom"];
  for (const v of chatVars) {
    assert.doesNotMatch(
      js,
      new RegExp(`documentElement\\.style\\.setProperty\\(\\s*['"]${v}['"]`),
      `${v} must not be written on documentElement per frame`
    );
  }
  assert.match(
    js,
    /(chatbotWin|chatWin|chatbotWindow|win|chatEl|chatWindow)\??\.style\.setProperty\(\s*['"]--vvh['"]/,
    "--vvh is written on the chat window element"
  );
  // Unchanged measurements must short-circuit before any style writes.
  const owner = around(script, "__jvViewportInit", 200, 6000);
  assert.match(owner, /lastKey|prevKey|lastValue|=== last|unchanged/, "owner dedupes unchanged viewport frames");
});

test("r165 C3: open-menu repositioning is not unconditional per viewport frame", () => {
  // Every reposition call site (definition excluded) must be guarded by a
  // menu-open / keyboard-state-changed condition, not run on every frame.
  const callSites = [...js.matchAll(/(?<!const |function |window\.\w+ = )repositionOpenSelectors\(\)/g)];
  for (const site of callSites) {
    const before = js.slice(Math.max(0, site.index - 300), site.index);
    assert.match(
      before,
      /if\s*\([^)]*(open|changed|kb|keyboard|menu)[^)]*\)[^{]*\{?\s*$|&&\s*$/,
      `repositionOpenSelectors() call must be guarded (near: ...${before.slice(-80)})`
    );
  }
});

// C1: guest empty state — keyboard-open hides the sign-in row, which held
// margin-top:auto; the composer dock itself must take the spring so it
// docks above the keyboard instead of clipping behind it.
test("r165 C1: keyboard-open empty state keeps margin-top:auto spring on the composer dock", () => {
  const spring = rulesWhere(
    (r) =>
      /\.chat-composer-dock/.test(r.selector) &&
      /margin-top:\s*auto/.test(r.body) &&
      ((/chat-keyboard-open/.test(r.selector) && /chatEmptyState/.test(r.selector)) ||
        (/:focus-within/.test(r.selector) && /chatEmptyState/.test(r.selector)))
  );
  assert.ok(
    spring.length > 0,
    "a keyboard-open/focus-within empty-state rule gives .chat-composer-dock margin-top:auto"
  );
});

// C5: long-draft caps must be fractions of the visual viewport (--vvh),
// not dvh, which does not shrink with the keyboard on all browsers.
test("r165 C5: multiline dock/textarea caps use var(--vvh) fractions, not dvh", () => {
  const multilineCaps = rulesWhere(
    (r) => /is-multiline/.test(r.selector) && /max-height:/.test(r.body)
  );
  assert.ok(multilineCaps.length > 0, "multiline caps exist");
  assert.ok(
    multilineCaps.some((r) => /max-height:[^;]*var\(--vvh\)\s*\*/.test(r.body)),
    "at least one multiline cap is a var(--vvh) fraction"
  );
  // Last declaration wins in the cascade: the effective caps must not be dvh.
  const lastDockCap = lastRule(
    (r) => /\.chat-composer-dock\.is-multiline\s*$/.test(r.selector) && /max-height:/.test(r.body)
  );
  if (lastDockCap) {
    assert.doesNotMatch(lastDockCap.body, /max-height:[^;]*dvh/, "effective multiline dock cap is not dvh");
  }
  const lastKbTextarea = lastRule(
    (r) => /chat-keyboard-open/.test(r.selector) && /textarea/.test(r.selector) && /max-height:/.test(r.body)
  );
  assert.ok(lastKbTextarea, "keyboard-open textarea cap exists");
  assert.doesNotMatch(lastKbTextarea.body, /max-height:[^;]*dvh/, "effective keyboard-open textarea cap is not dvh");
  assert.match(lastKbTextarea.body, /var\(--vvh\)/, "keyboard-open textarea cap follows --vvh");
});

// C4: stop / reply-complete must not focus() unconditionally — that reopens
// a keyboard the user deliberately dismissed while generation ran.
test("r165 C4: stopping generation does not unconditionally refocus the composer", () => {
  const stop = around(credits, "Generation stopped.", 500, 300);
  if (/input\??\.focus\(/.test(stop)) {
    assert.match(stop, FOCUS_GUARD, "stop-path focus() is guarded by keyboard/coarse-pointer state");
  }
});

test("r165 C4: reply-complete (releaseComposerLock) focus is keyboard-aware", () => {
  const release = around(credits, "const releaseComposerLock", 100, 1600);
  if (/input\.focus\(/.test(release)) {
    assert.match(
      release,
      FOCUS_GUARD,
      "releaseComposerLock only refocuses when the keyboard is still open / pointer is fine / input kept focus"
    );
  }
});

// S1: when the keyboard is open the safe-area inset is already inside the
// keyboard area; adding env(safe-area-inset-bottom) again leaves a gap.
test("r165 S1: keyboard-open dock margin-bottom is a small fixed px, no safe-area double-count", () => {
  const kbDock = rulesWhere(
    (r) => /chat-keyboard-open/.test(r.selector) && /\.chat-composer-dock/.test(r.selector) && /margin-bottom:/.test(r.body)
  );
  assert.ok(kbDock.length > 0, "keyboard-open dock margin rule exists");
  const effective = kbDock.at(-1);
  const m = effective.body.match(/margin-bottom:\s*(\d+(?:\.\d+)?)px\s*(!important)?\s*(;|$)/);
  assert.ok(m, `effective keyboard-open margin-bottom is a fixed px value (got: ${effective.body})`);
  assert.ok(Number(m[1]) <= 12, "keyboard-open bottom gap stays small (<=12px)");
  assert.doesNotMatch(effective.body, /margin-bottom:[^;]*safe-area/, "no safe-area added above the keyboard");
});

// S2: tapping +/Instant/model while typing must not blur the composer
// (keyboard collapse + menu flip). Pointerdown preventDefault keeps focus.
test("r165 S2: composer control taps preserve focus (pointerdown/mousedown preventDefault)", () => {
  const triggers = /chat-plus|chatPlus|chatThinking|chatTier|chatModel|chat-model|modelTop|chatAttach|thinkingOptions|tierOptions|select-trigger|chat-select/i;
  let guarded = false;
  for (const m of js.matchAll(/addEventListener\(\s*['"](pointerdown|mousedown)['"]/g)) {
    const window_ = js.slice(Math.max(0, m.index - 500), m.index + 700);
    if (triggers.test(window_) && /preventDefault\(\)/.test(window_)) guarded = true;
  }
  // Alternative shape: a delegated handler matching the trigger selectors.
  if (!guarded) {
    guarded = /(pointerdown|mousedown)[\s\S]{0,600}?(chat-plus|chatThinking|chatTier|chatModel)[\s\S]{0,300}?preventDefault/.test(js);
  }
  assert.ok(guarded, "+/Instant/model triggers preventDefault on pointerdown so the keyboard stays up");
});

// S3: drawer scrim must intercept the tap (pointer-events:auto) and the
// close handler must stop it reaching the composer underneath.
test("r165 S3: drawer scrim intercepts taps instead of click-through to composer", () => {
  const scrim = lastRule((r) => /chat-history-open::after/.test(r.selector));
  assert.ok(scrim, "drawer scrim ::after rule exists");
  assert.match(scrim.body, /pointer-events:\s*auto/, "scrim has pointer-events:auto");
  assert.doesNotMatch(scrim.body, /pointer-events:\s*none/, "scrim is not click-through");
});

test("r165 S3: drawer outside-tap close prevents composer focus", () => {
  const handler = around(credits, "chat-history-open", 0, 0); // existence anchor
  assert.ok(handler.length > 0);
  // Find the outside-tap close handler: chat-history-open check + closeSidebar
  // in a click/pointerdown listener, with preventDefault/stopPropagation.
  let ok = false;
  for (const m of credits.matchAll(/closeSidebar\(\)/g)) {
    const window_ = credits.slice(Math.max(0, m.index - 700), m.index + 200);
    if (
      /chat-history-open/.test(window_) &&
      /(click|pointerdown|mousedown)/.test(window_) &&
      /(preventDefault|stopPropagation|stopImmediatePropagation)\(\)/.test(window_)
    ) {
      ok = true;
    }
  }
  assert.ok(ok, "outside-tap drawer close calls preventDefault/stopPropagation so the composer is not focused");
});

// S4: landscape phones (wide but short) must get the mobile layout, not the
// desktop sidebar grid.
test("r165 S4: landscape short-height phones get mobile chat layout", () => {
  const landscape = cssNoComments.match(
    /@media[^{]*\((?:orientation:\s*landscape|max-height:\s*\d+px)\)[^{]*\((?:orientation:\s*landscape|max-height:\s*\d+px)\)[^{]*\{([\s\S]{0,3000})/
  );
  assert.ok(landscape, "a media query combines orientation:landscape with max-height");
  assert.match(
    landscape[1],
    /chat-sidebar|chat-composer-dock|chatEmptyState|grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    "landscape block applies mobile layout (drawer/dock/single column)"
  );
});

// S5: scroll-follow has one guarded owner — viewport/input/stream follow
// only when the user is already near the bottom.
test("r165 S5: scroll-follow is guarded by near-bottom state everywhere", () => {
  const owner = around(script, "__jvViewportInit", 200, 6000);
  if (/scrollToBottom|scrollTop\s*=/.test(owner)) {
    assert.match(owner, /nearBottom|isScrolledNearBottom|follow/i, "viewport scroll-follow checks near-bottom");
  }
  const inputFollow = around(credits, "const follow = isScrolledNearBottom()", 100, 400);
  assert.match(inputFollow, /if\s*\(\s*follow/, "composer-input scroll-follow is conditional");
});

// S6: iOS body pan — chat window fixed to the visual viewport and
// overscroll contained so the page behind cannot pan/rubber-band.
test("r165 S6: chat window is position:fixed with overscroll-behavior:none", () => {
  const allCss = `${cssNoComments}\n${criticalCss}`;
  assert.match(
    allCss,
    /(#chatbotWindow|\.chatbot-window)\s*\{[^}]*position:\s*fixed/,
    "chat window is position:fixed"
  );
  const win = rulesWhere((r) => /#chatbotWindow\s*$/.test(r.selector) && /overscroll-behavior:\s*none/.test(r.body));
  assert.ok(win.length > 0, "#chatbotWindow has overscroll-behavior:none");
  const bodyLock = rulesWhere(
    (r) =>
      /(^|[\s,])body(:has\(#chatbotWindow\.open\)|\.[\w-]*chat[\w-]*|\.kb-open)?\s*$/.test(r.selector) &&
      /(overscroll-behavior:\s*none|position:\s*fixed)/.test(r.body)
  );
  const bodyHasLock = /body:has\(#chatbotWindow\.open\)[^{]*\{[^}]*(overscroll-behavior:\s*none|position:\s*fixed|overflow:\s*hidden)/.test(
    cssNoComments
  );
  assert.ok(bodyLock.length > 0 || bodyHasLock, "body is locked (overscroll/fixed/overflow) while chat is open");
  // Window tracks the visual viewport offsets, not just its height.
  assert.match(cssNoComments, /#chatbotWindow\s*\{[^}]*top:\s*var\(--vvh-top/, "window top follows --vvh-top (offsetTop)");
});

// r166 independent-QA follow-ups.
test("r166 QA: landscape drawer toggle gate matches S4 CSS layout", () => {
  assert.match(credits, /isDrawerLayout/);
  assert.match(credits, /orientation: landscape\) and \(max-height: 500px\) and \(pointer: coarse\)/);
  assert.match(credits, /if \(isDrawerLayout\(\)\) \{[\s\S]{0,200}classList\.toggle\('open'\)/);
});

test("r166 QA: root viewport vars mirrored throttled for non-chat modals", () => {
  assert.match(script, /lastRootMirrorAt/);
  assert.match(script, /rootEl\.style\.setProperty\('--vvh'/);
  assert.match(script, /nowMs - lastRootMirrorAt >= 150/);
});
