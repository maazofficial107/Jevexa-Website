import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");
const script = fs.readFileSync(new URL("../script.js", import.meta.url), "utf8");
const turnstile = fs.readFileSync(new URL("../turnstile.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");

test("chat init is idempotent against duplicate bundle inclusion", () => {
  assert.ok(credits.includes("if (window.__JEVEXA_CHAT_INIT__) return;"));
});

test("upload failure releases the composer lock", () => {
  const catchBlock = credits.slice(credits.indexOf("catch (uploadError)"));
  assert.ok(catchBlock.indexOf("releaseComposerLock();") < catchBlock.indexOf("await refreshDisplayedCredits();"));
});

test("settings text fields do not eat spaces while typing", () => {
  assert.ok(!credits.includes("chatCustomSettings.aboutUser = document.getElementById('chatCustomAbout')?.value.trim()"));
  assert.ok(credits.includes("document.activeElement !== el"));
  // Trimming happens on the persisted copy only
  assert.ok(credits.includes("aboutUser: (chatCustomSettings.aboutUser || '').trim()"));
});

test("retry/continue/chips never destroy a draft or run while sending", () => {
  assert.ok(credits.includes("Your draft is kept — send or clear it before retrying."));
  assert.ok(credits.includes("Wait for the current reply to finish first."));
  const retryIdx = credits.indexOf("if (action === 'retry-user')");
  const guardIdx = credits.indexOf("if (sending)", retryIdx);
  const spliceIdx = credits.indexOf("conversation.splice(index, 1)", retryIdx);
  assert.ok(guardIdx > retryIdx && guardIdx < spliceIdx, "sending guard before mutation");
});

test("engine menu toggles from its own top button; Escape returns focus to anchor", () => {
  assert.ok(credits.includes("'.chat-select, .chat-select-menu, [data-selector], .chat-model-top-btn'"));
  assert.ok(credits.includes("closeSelector(openSelectorName, true)"));
  assert.ok(!credits.includes("selectorControls.thinking.trigger?.focus"));
});

test("menu height is clamped to the visual viewport", () => {
  assert.ok(credits.includes("const maxMenuHeight = Math.min(vh * 0.84, 580, vh - 2 * margin);"));
});

test("stop click is not debounced; completion does not steal focus", () => {
  const sendHandler = credits.slice(credits.indexOf("const button = target?.closest('#chatSend'"), credits.indexOf("bindSafe(turnstileRetryButton"));
  assert.ok(!sendHandler.includes("debounceMs"));
  assert.ok(credits.includes("if (chatOpen && !modalOpen && focusInChat) refocusChatInputIfKeyboardOpen()"));
});

test("turnstile reset/prewarm race is epoch-guarded", () => {
  assert.ok(turnstile.includes("let turnstileEpoch = 0;"));
  assert.ok(turnstile.includes("turnstileEpoch += 1;"));
  assert.ok(turnstile.includes("if (epoch !== turnstileEpoch) return;"));
  assert.ok(turnstile.includes("if (state.activeCallbacks === callbacks) state.activeCallbacks = null;"));
  assert.ok(turnstile.includes("if (prewarmInFlight === flight) prewarmInFlight = null;"));
});

test("drafts are per-chat and cleared on send commit", () => {
  assert.ok(credits.includes("chat_draft_${bucket}"));
  assert.ok(credits.includes("restoreChatDraft(undefined, true)"));
});

test("plus menu closes with chat and has menu keyboard model", () => {
  assert.ok(credits.includes("window.JEVEXA_CLOSE_PLUS_MENU"));
  assert.ok(script.includes("window.JEVEXA_CLOSE_PLUS_MENU?.();"));
  assert.ok(credits.includes("btn.setAttribute('role', 'menuitem')"));
});

test("composer height recalculates on open and viewport change", () => {
  assert.ok(credits.includes("requestAnimationFrame(() => resizeChatInput());"));
  assert.ok(credits.includes("if (typeof resizeChatInput === 'function') resizeChatInput();"));
});

test("density setting has real CSS; send target selector matches DOM", () => {
  assert.ok(css.includes('[data-chat-density="compact"]'));
  assert.ok(!css.includes(".chat-send-btn"));
  assert.ok(css.includes(".chat-send"));
});

test("Escape open-selector check requires an existing menu (theme/density have none)", () => {
  // theme/density selectorControls entries point at menu ids absent from
  // the DOM, so menu === null. `!menu?.hidden` is !undefined === true,
  // which made the capture-phase Escape handler always "find" theme,
  // close nothing, and stopImmediatePropagation-block the plus menu,
  // settings modal and mobile drawer Escape handlers.
  assert.ok(credits.includes(
    "Object.keys(selectorControls).find(name => selectorControls[name].menu && !selectorControls[name].menu.hidden)"
  ));
  assert.ok(!credits.includes("find(name => !selectorControls[name].menu?.hidden)"));
  // Same null-menu pattern in the reposition sweep.
  assert.ok(credits.includes(
    "if (selectorControls[name]?.menu && !selectorControls[name].menu.hidden)"
  ));
  assert.ok(!credits.includes("if (!selectorControls[name]?.menu?.hidden)"));
});

test('guest settings honesty: memory/instructions locked, chime+autoplay fire, import guarded', () => {
  assert.match(html, /id="chatGuestMemoryLock"/);
  assert.match(html, /id="chatGuestInstructionsLock"/);
  assert.match(credits, /guestLocked = !historyUserId/);
  assert.match(credits, /setStatus\(formatMinimalStatus\(\{ tier: 'lite' \}\)\);\s+playCompletionChime\(\);/);
  assert.match(credits, /Sign in free to import conversations/);
  assert.match(credits, /Turn on Save History first/);
  assert.match(credits, /restoredExtras/);
});

test('settings single-owner: no double clear-all, no silent tier/voice wipe, shortcuts guarded', () => {
  assert.doesNotMatch(credits, /chatClearAll'\) \|\| document\.getElementById\('chatSettingsClearAllBtn'\)/);
  assert.match(credits, /sourceEl\?\.id === 'chatDefaultTierSelect'/);
  assert.match(credits, /sourceEl\?\.id === 'chatVoiceSelect'/);
  assert.match(credits, /never fire behind Settings\/confirm/);
});

test('settings tabs are fully labelled and System-light is readable', () => {
  assert.equal((html.match(/aria-controls="pane-/g) || []).length, 12);
  assert.equal((html.match(/aria-labelledby="chat-tab-/g) || []).length, 12);
  assert.ok(css.includes('[data-chat-theme="system"] .chat-custom-pane :is(h3,h4,strong,label)'));
});
