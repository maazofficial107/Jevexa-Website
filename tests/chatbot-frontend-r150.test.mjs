// r150 chatbot-frontend fixes (specialist B): behavioural tests for the
// pure helpers extracted from credits.js, plus wiring assertions for the
// DOM paths that cannot run without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const credits = readFileSync(new URL('../credits.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../chat-flagship.css', import.meta.url), 'utf8');

const pureBlock = credits.match(/\/\* r150-pure:start \*\/([\s\S]*?)\/\* r150-pure:end \*\//)[1];
const pure = new Function(`${pureBlock}
  return { settlementCreditsUsed, settlementRemainingCredits, clampTierToMaximum,
    requiredPlanLabel, THINKING_SUBTITLES, isAllowedHistoryDownloadUrl,
    sanitizeHistoryDownloadUrl, insufficientCreditsMessage, attachmentPushAllowance };`)();

// CB-M1: settlement-only credits-used
test('settlementCreditsUsed reads only settlement fields', () => {
  assert.equal(pure.settlementCreditsUsed({ charged_credits: 2.5 }), 2.5);
  assert.equal(pure.settlementCreditsUsed({ creditsUsed: 0 }), 0);
  assert.equal(pure.settlementCreditsUsed({ credits_used: '1.25' }), 1.25);
  assert.equal(pure.settlementCreditsUsed({ remainingCredits: 90 }), null);
  assert.equal(pure.settlementCreditsUsed({ balance: 90 }), null);
  assert.equal(pure.settlementCreditsUsed({ charged_credits: 3, unconfirmedSettlement: true }), null);
  assert.equal(pure.settlementCreditsUsed(null), null);
  assert.equal(pure.settlementCreditsUsed({ charged_credits: -1 }), null);
});
test('no balance-delta inference remains in credits.js', () => {
  assert.doesNotMatch(credits, /prevCreditsBeforeSend/);
  assert.doesNotMatch(credits, /fallbackToLiveBalance/);
  assert.match(credits, /settlementCreditsUsed\(result\)/);
  assert.match(credits, /settlementCreditsUsed\(meta\)/);
});
test('stopped partial does not hardcode creditsUsed 0', () => {
  const partial = credits.slice(credits.indexOf('const partialMeta'), credits.indexOf('conversation.push({ role: \'assistant\', text: partial'));
  assert.doesNotMatch(partial, /creditsUsed/);
});

// Forged tier clamp + required-plan labels + thinking subtitles
test('clampTierToMaximum clamps forged tier, defers when plan unknown', () => {
  assert.equal(pure.clampTierToMaximum('ultra', 'lite', false), 'lite');
  assert.equal(pure.clampTierToMaximum('max', 'pro', false), 'pro');
  assert.equal(pure.clampTierToMaximum('pro', 'ultra', false), 'pro');
  assert.equal(pure.clampTierToMaximum('ultra', 'lite', true), 'ultra');
  assert.equal(pure.clampTierToMaximum('bogus', 'ultra', false), 'lite');
});
test('requiredPlanLabel is exact Lite+/Pro+/Max+', () => {
  assert.equal(pure.requiredPlanLabel('engine', 'pro'), 'Lite+');
  assert.equal(pure.requiredPlanLabel('engine', 'max'), 'Pro+');
  assert.equal(pure.requiredPlanLabel('engine', 'ultra'), 'Max+');
  assert.equal(pure.requiredPlanLabel('thinking', 'medium'), 'Lite+');
  assert.equal(pure.requiredPlanLabel('thinking', 'high'), 'Pro+');
  assert.equal(pure.requiredPlanLabel('thinking', 'maximum'), 'Ultra');
  assert.doesNotMatch(credits, /a higher.*plan.*or higher/);
});
test('thinking subtitles are the exact owner spec', () => {
  assert.deepEqual(pure.THINKING_SUBTITLES, {
    instant: 'Ultra-Fast Responses',
    low: 'Efficient Reasoning',
    medium: 'Balanced Performance',
    high: 'Advanced Reasoning',
    maximum: 'Longest Reasoning'
  });
});

// History download URL allowlist
test('history download URLs are origin-allowlisted', () => {
  const origin = 'https://jevexaai.com';
  assert.equal(pure.isAllowedHistoryDownloadUrl('/api/files/abc/download', origin), true);
  assert.equal(pure.isAllowedHistoryDownloadUrl('https://jevexaai.com/api/files/download?key=x', origin), true);
  assert.equal(pure.isAllowedHistoryDownloadUrl('blob:https://jevexaai.com/123', origin), true);
  assert.equal(pure.isAllowedHistoryDownloadUrl('https://evil.example/api/files/x', origin), false);
  assert.equal(pure.isAllowedHistoryDownloadUrl('//evil.example/api/files/x', origin), false);
  assert.equal(pure.isAllowedHistoryDownloadUrl('javascript:alert(1)', origin), false);
  assert.equal(pure.isAllowedHistoryDownloadUrl('https://jevexaai.com/pricing', origin), false);
  assert.equal(pure.sanitizeHistoryDownloadUrl('https://evil.example/x', origin), '');
});

// Insufficient credits distinguishes engine vs plan + Boost
test('insufficientCreditsMessage names engine, balance and Boost', () => {
  const msg = pure.insufficientCreditsMessage({ engineLabel: 'Jevexa Smart 2.5x', minimum: 0.1, balance: 0 });
  assert.match(msg, /Jevexa Smart 2\.5x/);
  assert.match(msg, /Boost/);
  assert.match(msg, /upgrade your plan/);
  assert.doesNotMatch(msg, /LITE message/);
});

// Attachment push allowance
test('attachmentPushAllowance rechecks caps at push time', () => {
  assert.equal(pure.attachmentPushAllowance(4, 3, 5), 1);
  assert.equal(pure.attachmentPushAllowance(5, 3, 5), 0);
  assert.equal(pure.attachmentPushAllowance(0, 3, 5), 3);
});

// CB-M3 wiring: serialized intake, per-file skip, send waits
test('attachment intake is serialized and send waits for it', () => {
  assert.match(credits, /attachmentIntakeQueue = run\.catch/);
  assert.match(credits, /attachmentIntakePending > 0/);
  assert.match(credits, /Attaching file\(s\)…/);
  assert.match(credits, /skippedFiles\.push\(file\.name \|\| 'file'\);\s*\n\s*continue;/);
  assert.match(credits, /attachmentPushAllowance\(pendingAttachments\.length, prepared\.length, maxFiles\)/);
});

// CB-M2 wiring: retry preserves until accepted, attachment-only resend
test('retry removes failed message only onAccepted', () => {
  const retry = credits.slice(credits.indexOf("if (action === 'retry-user')"), credits.indexOf("if (action === 'regenerate' && conversation[index]?.meta?.isImageGeneration)"));
  assert.match(retry, /handleSend\(\{\s*\n\s*onAccepted:/);
  assert.match(retry, /retryAttachmentDrafts\.get/);
  assert.match(retry, /re-attach your file/);
  assert.match(credits, /const retryPromptText = text;/);
});
test('402/403/409/unconfirmed restore attachment draft', () => {
  for (const marker of ['error.status === 402', "error.payload?.code === 'tier_required'", 'error.status === 409', 'error.payload?.unconfirmedSettlement']) {
    const idx = credits.indexOf(marker);
    assert.ok(idx > 0, marker);
    assert.match(credits.slice(idx, idx + 1400), /restoreImageDraft\(\)/, marker);
  }
});

// CB-M4 wiring: plan lookup error is unknown, not Free
test('plan lookup checks error and defers gates', () => {
  assert.match(credits, /if \(error \|\| !data \|\| !accountTiers\[planKey\]\)/);
  assert.match(credits, /function planLookupUnknown\(\)/);
  assert.match(credits, /applyUnknownPlanState\(session\)/);
  assert.match(credits, /planLookupAttempts < 3/);
  assert.doesNotMatch(credits, /defaulting to lite/);
});

// QA-N06: verifying text is never written anywhere
test('QA-N06 routine send never shows verifying text; delayed fallback only', () => {
  const writes = credits.match(/textContent = 'Verifying security check…'/g) || [];
  assert.equal(writes.length, 1);
  assert.match(credits, /TURNSTILE_VERIFYING_PILL_DELAY_MS = 4000/);
  assert.doesNotMatch(credits, /turnstileNoticeText\.textContent = 'Verifying/);
  assert.match(credits, /JEVEXA_RESET_TURNSTILE/);
});

// Lows wiring
test('saveChatSessions returns false on total persistence failure', () => {
  const fn = credits.slice(credits.indexOf('function saveChatSessions'), credits.indexOf('function renderLoadEarlierControl'));
  assert.match(fn, /return false; \/\/ r150/);
});
test('New Chat / empty composer resets to single line', () => {
  assert.match(credits, /an empty composer is always the single-line bar/);
  assert.match(credits, /classList\.remove\('is-multiline'\)/);
});
test('Escape in Search Chats clears then closes', () => {
  const idx = credits.indexOf("getElementById('chatHistorySearch')?.addEventListener('keydown'");
  assert.ok(idx > 0);
  assert.match(credits.slice(idx, idx + 700), /searchInput\.value = ''/);
});
test('collapsed sidebar shows one toggle; light credits-used contrast', () => {
  assert.match(css, /data-sidebar-minimized="true"\] \.chat-sidebar-drawer-btn \{ display: none !important; \}/);
  const m = css.match(/data-chat-theme="light"\] \.chat-used-credits \{ color: (#[0-9a-f]{6}); \}/);
  assert.ok(m, 'light credits-used colour present');
  const lum = (hex) => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (lum('#ffffff') + 0.05) / (lum(m[1]) + 0.05);
  assert.ok(ratio >= 4.5, `contrast ${ratio.toFixed(2)} >= 4.5`);
});
test('guest tries indicator refreshes after server reset', () => {
  assert.match(credits, /resetWindow: serverUsed < getGuestChatTriesUsed\(\)/);
  assert.match(credits, /setInterval\(refreshGuestIndicatorIfGuest, 60000\)/);
  assert.match(credits, /await syncGuestChatIndicator\(\);\s*\n\s*if \(isSendingRef\.current/);
});
