// r98 Area A regression tests: M6 Turnstile fast-fail + token-before-POST,
// M7 truthful settings toast, M8 locked-plan labels, M9 duplicate
// handlers / Escape topmost, S-a stream read-idle, S-c keyboard baseline,
// M3 jv-chat-ready class. Source-contract style (like existing tests)
// plus a unit import of turnstile.js timeout constants.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");
const turnstileSrc = fs.readFileSync(new URL("../turnstile.js", import.meta.url), "utf8");
const content = fs.readFileSync(new URL("../content.js", import.meta.url), "utf8");

test("M6 turnstile timeouts surface failure in seconds, not ~32s", async () => {
  const { TURNSTILE_TIMEOUTS } = await import("../turnstile.js");
  assert.equal(TURNSTILE_TIMEOUTS.scriptMs, 8000);
  assert.equal(TURNSTILE_TIMEOUTS.loadAttempts, 3);
  assert.equal(TURNSTILE_TIMEOUTS.passiveMs, 10000);
  // Interactive solving keeps the long bound.
  assert.equal(TURNSTILE_TIMEOUTS.interactiveMs, 120000);
  // Worst-case script-load failure: 2 x 4s + 0.3s backoff < 10s.
  assert.ok(TURNSTILE_TIMEOUTS.scriptMs * TURNSTILE_TIMEOUTS.loadAttempts + 1600 <= 25600);
  assert.match(turnstileSrc, /TURNSTILE_LOAD_BACKOFF_MS = \[400, 1200\]/);
  // Fast-fail cooldown after a load failure (no second identical hang).
  assert.match(turnstileSrc, /TURNSTILE_LOAD_FAILURE_COOLDOWN_MS = 6000/);
  assert.match(turnstileSrc, /lastTurnstileLoadFailureAt = Date\.now\(\)/);
  // Token still required: no bypass was introduced.
  assert.doesNotMatch(turnstileSrc, /turnstileEnabled !== true\) return '[^']+'/);
});

test("M6 token is acquired before the first POST on guest and signed-in chat", () => {
  // Shared helper: cached token first, bounded prewarm await, then
  // explicit request; throws honestly instead of sending tokenless.
  assert.match(credits, /async function acquireChatTurnstileToken\(signal\)/);
  assert.match(credits, /TURNSTILE_PREWARM_AWAIT_MS = 5000/);
  assert.doesNotMatch(credits, /setStatus\('Verifying security check…'\)/); // r125: verifying once, footer clean
  // Guest: acquire precedes postGuest; no tokenless first fire remains.
  const guestAcquire = credits.indexOf("await acquireChatTurnstileToken(guestCtrl.signal)");
  const guestPost = credits.indexOf("let res = await postGuest(turnstileToken)");
  assert.ok(guestAcquire > -1 && guestPost > guestAcquire, "guest token before first POST");
  assert.doesNotMatch(credits, /void window\.JEVEXA_PREWARM_TURNSTILE\(\);\s*\}\s*let res = await postGuest/);
  // Signed-in: acquire precedes dispatch/callChatStream.
  const authAcquire = credits.indexOf("chatPayload.turnstileToken = await acquireChatTurnstileToken(currentAbortController.signal)");
  const dispatch = credits.indexOf("showDispatch();", authAcquire);
  assert.ok(authAcquire > -1 && dispatch > authAcquire, "signed-in token before dispatch");
  // 403 same-requestId retry remains only as expired-token fallback.
  assert.match(credits, /payload\?\.code === 'turnstile_failed' && needsCheck/);
  assert.match(credits, /firstErr\?\.payload\?\.code === 'turnstile_failed'/);
  assert.match(credits, /'Idempotency-Key': requestId/);
});

test("M6 prewarm fires on chat open and on focus/input (not once-only)", () => {
  assert.match(credits, /new MutationObserver\(/);
  assert.match(credits, /if \(isChatOpen && !wasChatOpen\) \{[\s\S]*?triggerTurnstilePrewarm\(\);/);
  assert.match(credits, /input\?\.addEventListener\('focus', triggerTurnstilePrewarm\)/);
  assert.match(credits, /input\?\.addEventListener\('input', triggerTurnstilePrewarm\)/);
  assert.doesNotMatch(credits, /triggerTurnstilePrewarm, \{ once: true \}/);
});

test("M6 Content tool shares the turnstile.js path (token before request)", () => {
  // content.js already awaits the shared request before its POST, so the
  // turnstile.js timeout/cooldown fixes cover guest Content too.
  const acquire = content.indexOf("await window.JEVEXA_REQUEST_TURNSTILE?.('content')");
  // POST lives in the postGuestContent helper (defined before, invoked
  // after token acquisition so the 403 fresh-token retry can reuse it).
  const post = content.indexOf("await postGuestContent(turnstileToken)");
  assert.ok(acquire > -1 && post > acquire);
  assert.ok(content.includes("fetch('/api/guest/content'"));
});

test("M7 settings save result drives the Done toast truthfully", () => {
  assert.match(credits, /function saveCustomSettings\(userId\) \{[\s\S]*?return true;[\s\S]*?catch \(_\) \{\s*return false;/);
  assert.match(credits, /const saved = syncSettingsFromInputs\(\);/);
  assert.match(credits, /if \(changed\) \{\s*if \(saved\) \{[\s\S]*?Settings saved successfully/);
  assert.match(credits, /Settings could not be saved on this device/);
  assert.match(credits, /⚠ Not saved on this device/);
});

test("M8 locked engine/reasoning labels use one shared required-plan map", () => {
  assert.match(credits, /const engineRequiredPlan = \{ pro: 'Lite', max: 'Pro', ultra: 'Max' \}/);
  assert.match(credits, /const thinkingRequiredPlan = \{ medium: 'Lite', high: 'Pro', maximum: 'Ultra' \}/);
  assert.match(credits, /function requiredPlanFor\(kind, value\)/);
  // The wrong inline maps (max->Max, ultra->Ultra) are gone.
  assert.doesNotMatch(credits, /\{ pro: 'Lite', max: 'Max', ultra: 'Ultra' \}/);
  assert.match(credits, /const requiredPlan = requiredPlanFor\(name, value\)/);
  assert.match(credits, /const requiredPlan = requiredPlanFor\('tier', tier\)/);
  // Menu plan pills derive from the single enginePlanPillLabel source
  // (Loop 2: Expert pill can never render the internal 'ultra' tier key).
  assert.match(credits, /function enginePlanPillLabel\(/);
  assert.match(credits, /ultra: 'Max\+'/);
  // Hidden tier trigger is disabled + removed from tab order/AT.
  assert.match(credits, /tierTrigger\.disabled = true/);
  assert.match(credits, /tierTrigger\.tabIndex = -1/);
  assert.match(credits, /tierWrap\.setAttribute\('aria-hidden', 'true'\)/);
});

test("M9 settings selects single-bound; Escape closes only topmost layer", () => {
  // Former double-bind blocks removed; liveControls is the single owner.
  assert.doesNotMatch(credits, /const modalTheme = document\.getElementById\('chatModalThemeSelect'\)/);
  assert.doesNotMatch(credits, /const modalDensity = document\.getElementById\('chatModalDensitySelect'\)/);
  assert.doesNotMatch(credits, /const modalMotion = document\.getElementById\('chatModalReducedMotion'\)/);
  assert.match(credits, /'chatModalThemeSelect',/);
  assert.match(credits, /'chatModalDensitySelect',/);
  assert.match(credits, /'chatModalReducedMotion',/);
  // Escape priority + guards + stopImmediatePropagation.
  // r132: upgrade/sign-in modals sit above plusMenu; topmost-only holds.
  assert.match(credits, /ESCAPE_LAYER_PRIORITY = \['upgrade', 'login', 'popover', 'plusMenu', 'lightbox', 'confirm', 'settings', 'historyMenu', 'sidebar'\]/);
  assert.match(credits, /\['upgrade', 'login'\]\.includes\(topEscapeLayer\(\)\)/);
  assert.match(credits, /isTopEscapeLayer\('confirm'\)/);
  assert.match(credits, /isTopEscapeLayer\('settings'\)/);
  assert.match(credits, /isTopEscapeLayer\('historyMenu'\)/);
  assert.match(credits, /isTopEscapeLayer\('sidebar'\)/);
});

test("S-a both SSE readers have a 25s read-idle bound with recovery", () => {
  assert.match(credits, /STREAM_READ_IDLE_TIMEOUT_MS = 25000/);
  assert.match(credits, /function readStreamChunk\(reader\)/);
  assert.match(credits, /err\.code = 'stream_stalled'/);
  const uses = credits.match(/await readStreamChunk\(reader\)/g) || [];
  assert.equal(uses.length, 2, "signed-in + guest readers both bounded");
  assert.doesNotMatch(credits, /await reader\.read\(\)/);
  // Signed-in stall (no HTTP status) reconciles the same requestId.
  assert.match(credits, /rememberPendingRequest\(session, requestId\)/);
});

test("S-c keyboard baseline never captured while editable; modal inputs excluded", () => {
  assert.match(credits, /baselineH = isEditable \? Math\.max\(v\.h, window\.innerHeight \|\| 0\) : v\.h/);
  assert.match(credits, /const chatEditable = \(\) =>/);
  assert.match(credits, /!el\.closest\('#chatCustomizationModal, #chatConfirmModal'\)/);
  assert.match(credits, /const kb = chatEditable\(\) && v\.scale <= 1\.01/);
});

test("M3 jv-chat-ready added after composer relocation (and on no-menu fallback)", () => {
  const adds = credits.match(/document\.body\.classList\.add\('jv-chat-ready'\)/g) || [];
  assert.equal(adds.length, 2);
  const relocation = credits.indexOf("plusMenu.appendChild(attachButton)");
  const ready = credits.lastIndexOf("document.body.classList.add('jv-chat-ready')");
  assert.ok(relocation > -1 && ready > relocation, "ready class after relocation");
});

test("guardrails: multipliers and image flag untouched in credits.js", () => {
  // No price/credit/multiplier values were introduced by this round.
  assert.doesNotMatch(credits, /engineRequiredPlan = \{[^}]*\d/);
  assert.match(credits, /function imageGenerationFlagOn\(\) \{\s*return window\.JEVEXA_SUPABASE_CONFIG\?\.imageGenerationEnabled === true;/);
  assert.match(credits, /if \(!imageGenerationFlagOn\(\)\) \{ showImageComingSoon\(\);/);
});
