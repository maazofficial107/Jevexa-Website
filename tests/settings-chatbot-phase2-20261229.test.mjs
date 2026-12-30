// Regression tests for the 2026-12-29 Settings + Chatbot Phase 2 round.
// Scope: Settings and Chatbot only. Search limits/caps/UI/charge, pricing,
// credits and image settings must remain untouched (asserted at the end).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { handleChatFeedback } from "../worker.js";

const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const credits = fs.readFileSync(path.join(root, "credits.js"), "utf8");
const script = fs.readFileSync(path.join(root, "script.js"), "utf8");
const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
const worker = fs.readFileSync(path.join(root, "worker.js"), "utf8");
const css = fs.readFileSync(path.join(root, "chat-flagship.css"), "utf8");

// --- Behavioral markdown harness: extract renderer from credits.js ---
function loadRenderer() {
  const lines = credits.split("\n");
  const start = lines.findIndex(l => l.includes("function escapeMarkdownHtml("));
  const end = lines.findIndex(l => l.includes("function trimConversationToMax("));
  const code = lines.slice(start, end).join("\n") + "\nreturn renderMarkdown;";
  return new Function("chatCustomSettings", code)({ markdownEnabled: true, mathEnabled: true });
}
const renderMarkdown = loadRenderer();

test("S2: intra-modal duplicate mirrors removed, one control each", () => {
  assert.doesNotMatch(index, /chatGeneralThemeMirror/);
  assert.doesNotMatch(index, /chatA11yReducedMotionMirror/);
  assert.doesNotMatch(credits, /chatGeneralThemeMirror|chatA11yReducedMotionMirror/);
  assert.equal((index.match(/id="chatModalThemeSelect"/g) || []).length, 1);
  assert.equal((index.match(/id="chatModalReducedMotion"/g) || []).length, 1);
});

test("S2: font size round-trips xlarge <-> xl without loss", () => {
  assert.match(index, /<option value="xl">Extra large/);
  assert.match(script, /xl: 'xlarge'/);
  assert.match(script, /xlarge: 'xl'/);
  assert.doesNotMatch(script, /xlarge: 'lg'/);
  assert.match(credits, /fontSize: \['sm','md','lg','xl'\]/);
  assert.match(css, /data-chat-font-size="xl"/);
});

test("S2: toast/confirmations unified label; stale form cannot clobber", () => {
  assert.doesNotMatch(index, /Show confirmation toasts \(copy, save, export, archive\)/);
  assert.match(index, /id="chatNotifyToastsToggle" checked>\s*<span>Helpful confirmations<\/span>/);
  assert.match(script, /initialValues/);
  assert.match(script, /pickField\('tone'/);
});

test("S3: honest subtitle, Cancel revert, live saved status", () => {
  assert.match(index, /Changes save automatically on this device; personalization also syncs to your account when signed in\./);
  assert.match(index, /id="chatCustomCancelBtn">Cancel</);
  assert.match(credits, /chatCustomCancelBtn/);
  assert.match(credits, /settingsSnapshotOnOpen/);
  assert.match(credits, /saveStatus\.textContent = saved \? '✓ Saved'/);
});

test("S5: settings search combobox keyboard + ARIA + multilingual", () => {
  assert.match(script, /role="combobox" aria-expanded="false" aria-controls="settingsSearchResults"/);
  assert.match(script, /ArrowDown/);
  assert.match(script, /ArrowUp/);
  assert.match(script, /aria-activedescendant/);
  assert.match(script, /settingsSearchOpt-/);
  assert.match(script, /data-settings-card=/);
  assert.match(script, /JEVEXA_I18N\?\.t/);
  assert.match(script, /normalize\('NFD'\)/);
});

test("S9: billing CTA never derives from cached plan", () => {
  assert.match(script, /neutralBillingActions/);
  assert.match(script, /id="settingsPlanName">…<\/strong>/);
  assert.doesNotMatch(script, /settingsPlanName">\$\{escape\(persistedPlan/);
  assert.match(script, /Top up with Boost — Standard, 2,000 credits, \$10 one-time/);
  // No checkout link is rendered in the initial credits section markup.
  const creditsSection = script.slice(script.indexOf("section === 'credits'"), script.indexOf("section === 'notifications'"));
  assert.doesNotMatch(creditsSection, /\/checkout\?/);
});

test("S10: email disclosure follows live sender status", () => {
  assert.match(script, /settingsEmailDeliveryNote/);
  assert.match(script, /\/api\/notifications\/email-status/);
  assert.match(script, /sendsEmail === true/);
  assert.match(script, /Security and billing messages are sent by our sign-in and payment providers/);
});

test("S13: DP shrunk, username reserved + lowercase + honest hint", () => {
  assert.match(script, /for \(const size of \[256, 192\]\)/);
  assert.match(script, /dataUrl\.length <= 60000/);
  assert.match(script, /'admin','jevexa','jevexaai','support','official'/);
  assert.match(script, /That username is reserved/);
  assert.match(script, /Usernames are unique/);
  assert.match(script, /replace\(\/\^@\/, ''\)\.toLowerCase\(\)/);
});

test("S14: no whole-content live region; global mirror allowlist; logout clears", () => {
  assert.doesNotMatch(script, /id="settingsContent" aria-live/);
  assert.match(script, /id="settingsAnnouncer" class="sr-only" role="status"/);
  // r132 guest-device mirror survives sign-out by design; personal
  // fields are stripped by the allowlist before anything reaches it,
  // and script.js mirror merges use the identical field set.
  assert.doesNotMatch(script, /removeItem\('jevexa_chat_settings_global'\)/);
  const guestFields = credits.slice(credits.indexOf("GUEST_DEVICE_SETTINGS_FIELDS = ["));
  const guestList = guestFields.slice(0, guestFields.indexOf("];"));
  assert.deepEqual([...guestList.matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]), ['theme','density','fontSize','highContrast','reducedMotion','showWelcomePrompts','enterToSend','saveHistory','streamReplies','autoScroll','showTimestamps','markdownEnabled','mathEnabled','codeWrap','voiceURI','voiceRate','voiceAutoPlay','notifyToasts','notifySound','notifyErrors','defaultTier','defaultThinking','tone','behavior','codeDepth']);
  assert.doesNotMatch(guestList, /aboutUser|responseStyle|language|memory/);
  for (const f of ['theme','density','fontSize','highContrast','reducedMotion','showWelcomePrompts','enterToSend','saveHistory','streamReplies','autoScroll','showTimestamps','markdownEnabled','mathEnabled','codeWrap','voiceURI','voiceRate','voiceAutoPlay','notifyToasts','notifySound','notifyErrors','defaultTier','defaultThinking','tone','behavior','codeDepth']) assert.ok(script.includes(`'${f}'`), `script mirror keeps ${f}`);
  assert.match(credits, /const keysToTry = userId \? \[customSettingsKey\(userId\)\] : \[globalKey\];/);
});

test("C6: guest draft/session never stored; honest guest note", () => {
  assert.match(credits, /never store a guest draft/);
  assert.match(credits, /if \(!uid\) return;/);
  assert.doesNotMatch(credits, /jevexa_guest_chat_draft_\$\{bucket\}` : JSON/);
  assert.match(index, /Guest chats aren't saved — sign in to keep your history\./);
});

test("C8: feedback strict validation + auth rejection + durable buckets", async () => {
  const req = (body, headers = {}) => new Request("https://jevexaai.com/api/chat/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10", ...headers },
    body: JSON.stringify(body)
  });
  // Anonymous legit feedback still works.
  let res = await handleChatFeedback(req({ rating: "up", tier: "lite", messageIndex: 1 }), {}, null);
  assert.equal(res.status, 200);
  // Invalid tier/index rejected, not coerced.
  res = await handleChatFeedback(req({ rating: "up", tier: "bogus" }), {}, null);
  assert.equal(res.status, 400);
  res = await handleChatFeedback(req({ rating: "up", messageIndex: 9999 }), {}, null);
  assert.equal(res.status, 400);
  res = await handleChatFeedback(req({ rating: "meh" }), {}, null);
  assert.equal(res.status, 400);
  // Malformed Authorization rejected, never downgraded to anon.
  res = await handleChatFeedback(req({ rating: "up" }, { Authorization: "Token abc" }), {}, null);
  assert.equal(res.status, 401);
  // Source: durable buckets + fail-closed registration.
  assert.match(worker, /"chat_feedback_ip", ip, 60_000, 60/);
  assert.match(worker, /"chat_feedback_user" : "chat_feedback_anon"/);
  assert.match(worker, /"chat_feedback_ip", "chat_feedback_user", "chat_feedback_anon"/);
  assert.doesNotMatch(worker, /feedback remains non-blocking/);
});

test("C8: feedback identity rate limit 30/min per IP for guests", async () => {
  const mk = () => new Request("https://jevexaai.com/api/chat/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.99" },
    body: JSON.stringify({ rating: "down" })
  });
  let last = null;
  for (let i = 0; i < 31; i++) last = await handleChatFeedback(mk(), {}, null);
  assert.equal(last.status, 429);
});

test("C10: markdown autolink, _italic_, h5/h6, task + nested lists", () => {
  assert.match(renderMarkdown("visit https://example.com/path now"),
    /<a href="https:\/\/example\.com\/path" target="_blank" rel="noopener noreferrer">/);
  assert.match(renderMarkdown("see https://example.com/path."), /path<\/a>\./);
  assert.match(renderMarkdown("this is _italic_ text"), /<em>italic<\/em>/);
  assert.doesNotMatch(renderMarkdown("user_id_value stays"), /<em>/);
  assert.match(renderMarkdown("##### Deep"), /<h6 class="chat-h5">Deep<\/h6>/);
  assert.match(renderMarkdown("###### Deeper"), /<h6 class="chat-h6">Deeper<\/h6>/);
  const tasks = renderMarkdown("- [ ] todo\n- [x] done");
  assert.match(tasks, /type="checkbox"[^>]*disabled[^>]*> todo/);
  assert.match(tasks, /checked[^>]*> done/);
  const nested = renderMarkdown("- parent\n  - child\n  - child2\n- second");
  assert.match(nested, /<li>parent<ul><li>child<\/li><li>child2<\/li><\/ul><\/li><li>second<\/li>/);
  // Flat list output unchanged in shape.
  assert.equal(renderMarkdown("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
});

test("C10: markdown XSS adversarial inputs stay inert", () => {
  const xss = renderMarkdown('<script>alert(1)</script> [x](javascript:alert(1)) https://example.com" onclick="evil()');
  assert.doesNotMatch(xss, /<script>/);
  assert.doesNotMatch(xss, /href="javascript:/);
  assert.doesNotMatch(xss, /href="https:\/\/example\.com&quot/);
  assert.match(xss, /href="https:\/\/example\.com"/);
  const code = renderMarkdown("`https://example.com` and @@JEVEXA_INLINE_CODE_0@@");
  assert.doesNotMatch(code, /<a href="https:\/\/example\.com"/);
  assert.match(code, /@@JEVEXA_INLINE_CODE_0@@/);
});

test("C11: log semantics + announcer; estimate not live; image stage only", () => {
  assert.match(index, /id="chatMessages" role="log" aria-label="Chat messages" aria-live="off"/);
  assert.match(index, /id="chatAnnouncer"/);
  assert.doesNotMatch(index, /id="chatCreditEstimate"[^>]*aria-live/);
  assert.match(credits, /function announceChat\(message\)/);
  assert.match(credits, /announceChat\(meta\?\.isError \? 'The response failed\. Please retry\.' : 'Response complete\.'\)/);
  assert.match(credits, /id="liveImageProgressStage" role="status"/);
  assert.doesNotMatch(credits, /live-image-progress-msg[\s\S]{0,200}aria-live/);
});

test("C12: per-operation IP buckets; guest stream single durable check", () => {
  assert.match(worker, /`quote_ip:\$\{request\.headers\.get\("CF-Connecting-IP"\)\}`/);
  assert.match(worker, /`chat_ip:\$\{request\.headers\.get\("CF-Connecting-IP"\)\}`/);
  assert.doesNotMatch(worker, /allowWindowRateLimit\(guestRequests, ip, 60_000, 20\)/);
  assert.doesNotMatch(worker, /allowWindowRateLimit\(guestRequests, request\.headers\.get\("CF-Connecting-IP"\), 60_000, 60\)/);
  // Guest status metered, HEAD skips RPC.
  assert.match(worker, /"guest_status"/);
});

test("C13: streaming renders throttled to ~20fps both paths; final cancels", () => {
  assert.match(credits, /50 - \(Date\.now\(\) - lastStreamRenderAt\)/);
  assert.match(credits, /50 - \(Date\.now\(\) - guestLastRenderAt\)/);
  assert.match(credits, /a queued throttled frame must not overwrite/);
});

test("Scope guard: pricing/credits/search charge/image unchanged markers", () => {
  assert.match(worker, /webSearchSurcharge/);
  assert.doesNotMatch(worker, /chat_feedback.*search/i);
  // Search charge code untouched by this round: +2 per grounded query stays.
  assert.match(index, /Web Search/);
  assert.ok(!script.includes("pack=power"), "no new Boost preselect");
});
