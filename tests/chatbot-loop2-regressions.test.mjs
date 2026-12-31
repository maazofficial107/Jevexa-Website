// Loop2 chatbot regressions: (5) security-error banner must not persist
// into New Chat; (6) Expert engine label/gate is Max+ (Smart Lite+,
// Deep Pro+), Extended thinking stays Ultra. Behavioural where possible:
// pure helpers + the real clearTurnstileNotice body extracted from
// credits.js, and the real platform-config gate the worker derives from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACTIVE_ENGINES, ACTIVE_PLAN_TIER_CEILING, authorizeCombination,
} from '../platform-config.mjs';

const credits = readFileSync(new URL('../credits.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const pureBlock = credits.match(/\/\* r150-pure:start \*\/([\s\S]*?)\/\* r150-pure:end \*\//)[1];
const pure = new Function(`${pureBlock}
  return { requiredPlanLabel, enginePlanPillLabel, THINKING_SUBTITLES };`)();

function functionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} exists`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name}`);
}

// --- 6: labels -----------------------------------------------------------
test('engine plan pills: Fast Free / Smart Lite+ / Deep Pro+ / Expert Max+', () => {
  assert.equal(pure.enginePlanPillLabel('lite'), 'Free');
  assert.equal(pure.enginePlanPillLabel('pro'), 'Lite+');
  assert.equal(pure.enginePlanPillLabel('max'), 'Pro+');
  assert.equal(pure.enginePlanPillLabel('ultra'), 'Max+');
  assert.notEqual(pure.enginePlanPillLabel('ultra'), 'Ultra');
});

test('aria required-plan labels match; Extended thinking stays Ultra', () => {
  assert.equal(pure.requiredPlanLabel('engine', 'pro'), 'Lite+');
  assert.equal(pure.requiredPlanLabel('engine', 'max'), 'Pro+');
  assert.equal(pure.requiredPlanLabel('engine', 'ultra'), 'Max+');
  assert.equal(pure.requiredPlanLabel('thinking', 'maximum'), 'Ultra');
  assert.equal(pure.THINKING_SUBTITLES.maximum, 'Longest Reasoning');
});

test('pill is enforced on every tier render, not only at relocation', () => {
  const display = functionBody(credits, 'updateSelectorDisplay');
  assert.match(display, /name === 'tier'/);
  assert.match(display, /enginePlanPillLabel\(option\.dataset\.value\)/);
  assert.match(display, /\.chat-option-plan/);
  // Relocation creation derives from the same single source.
  assert.match(credits, /ultra: enginePlanPillLabel\('ultra'\)/);
  assert.doesNotMatch(credits, /Expert 8\.0x Ultra|enginePlan = \{[^}]*'Ultra'/);
});

test('static Expert row in index.html already reads Max+', () => {
  const row = index.slice(index.indexOf('data-value="ultra" data-label="Expert 8.0x"'));
  const rowHtml = row.slice(0, row.indexOf('</div>'));
  assert.match(rowHtml, /Max\+/);
  assert.doesNotMatch(rowHtml, />Ultra</);
});

// --- 6: server gate (worker derives ACCOUNT_PLAN_TIER from platform-config)
test('worker gate wiring derives from ACTIVE_PLAN_TIER_CEILING', () => {
  assert.match(worker, /const ACCOUNT_PLAN_TIER = ACTIVE_PLAN_TIER_CEILING;/);
  assert.match(worker, /function requestedTierIsAllowed\(requestedTier, accountTier\)/);
  assert.equal(ACTIVE_ENGINES.find(e => e.tier === 'ultra').minPlan, 'max');
  assert.equal(ACTIVE_ENGINES.find(e => e.tier === 'max').minPlan, 'pro');
  assert.equal(ACTIVE_ENGINES.find(e => e.tier === 'pro').minPlan, 'lite');
});

test('Expert gate: Max allowed, Pro denied, Ultra allowed', () => {
  const order = ACTIVE_ENGINES.map(e => e.tier);
  const allowed = (plan, tier) =>
    order.indexOf(tier) <= order.indexOf(ACTIVE_PLAN_TIER_CEILING[plan]);
  assert.equal(allowed('max', 'ultra'), true, 'Max plan may use Expert');
  assert.equal(allowed('business', 'ultra'), true, 'legacy Max db key may use Expert');
  assert.equal(allowed('pro', 'ultra'), false, 'Pro plan may not use Expert');
  assert.equal(allowed('ultra', 'ultra'), true, 'Ultra plan may use Expert');
  // Same truth through the authorization matrix (thinking held at High).
  assert.equal(authorizeCombination({ plan: 'max', engineId: 'jevexa_ultra', reasoningId: 'high' }).allowed, true);
  assert.equal(authorizeCombination({ plan: 'pro', engineId: 'jevexa_ultra', reasoningId: 'high' }).allowed, false);
  assert.equal(authorizeCombination({ plan: 'ultra', engineId: 'jevexa_ultra', reasoningId: 'high' }).allowed, true);
});

test('Smart/Deep gates match Lite+/Pro+', () => {
  assert.equal(authorizeCombination({ plan: 'lite', engineId: 'jevexa_pro', reasoningId: 'medium' }).allowed, true);
  assert.equal(authorizeCombination({ plan: 'free', engineId: 'jevexa_pro', reasoningId: 'low' }).allowed, false);
  assert.equal(authorizeCombination({ plan: 'pro', engineId: 'jevexa_max', reasoningId: 'high' }).allowed, true);
  assert.equal(authorizeCombination({ plan: 'lite', engineId: 'jevexa_max', reasoningId: 'medium' }).allowed, false);
  // Extended remains Ultra-only.
  assert.equal(authorizeCombination({ plan: 'max', engineId: 'jevexa_ultra', reasoningId: 'maximum' }).allowed, false);
  assert.equal(authorizeCombination({ plan: 'ultra', engineId: 'jevexa_ultra', reasoningId: 'maximum' }).allowed, true);
});

// --- 5: banner lifecycle -------------------------------------------------
test('clearTurnstileNotice hides banner, empties text, hides Retry', () => {
  const notice = { hidden: false };
  const text = { textContent: 'Security verification expired. Please retry the security check.' };
  const retry = { hidden: false };
  const clear = new Function(
    'turnstileNotice', 'turnstileNoticeText', 'turnstileRetryButton',
    `${functionBody(credits, 'clearTurnstileNotice')}\nreturn clearTurnstileNotice;`,
  )(notice, text, retry);
  clear();
  assert.equal(notice.hidden, true);
  assert.equal(text.textContent, '');
  assert.equal(retry.hidden, true);
});

test('New Chat (createChatSession) clears the banner after aborting', () => {
  const body = functionBody(credits, 'createChatSession');
  assert.match(body, /clearTurnstileNotice\(\)/);
  assert.ok(
    body.indexOf('abortInFlightChatRequest()') < body.indexOf('clearTurnstileNotice()'),
    'abort first so its catch cannot re-show the banner in the new chat',
  );
  // Draft preservation for the previous chat is untouched.
  assert.match(body, /saveChatDraft\(\)/);
  // Composer returns to single-line when empty.
  assert.match(body, /classList\.remove\('is-multiline'\)/);
  assert.match(body, /resizeChatInput\(\)/);
  assert.match(body, /setStatus\(formatMinimalStatus\(\)\)/);
});

test('switching saved chat / clearing account also drops the stale banner', () => {
  assert.match(functionBody(credits, 'hydrateChatSessionToCanvas'), /clearTurnstileNotice\(\)/);
  assert.match(functionBody(credits, 'clearAccountChatState'), /clearTurnstileNotice\(\)/);
});

test('in-chat failure still shows banner + Retry (only leaving clears)', () => {
  // Both send paths (guest + signed-in) still surface the honest error.
  assert.equal((credits.match(/showTurnstileNotice\(/g) || []).length >= 3, true);
  assert.match(credits, /isTurnstileError\(error\)/);
  // QA-N06 preserved: banner is never a routine verifying state.
  assert.doesNotMatch(credits, /turnstileNoticeText\.textContent = 'Verifying/);
  assert.doesNotMatch(credits, /showTurnstileNotice\('Verifying/);
});
