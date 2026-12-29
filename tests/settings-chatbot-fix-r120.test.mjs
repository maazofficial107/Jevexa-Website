// r120 Settings+Chatbot round-3 regressions (2026-12-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const credits = read('credits.js');
const turnstile = read('turnstile.js');
const index = read('index.html');

test('R120-1 stale persisted uid cannot pin chat language to Auto', () => {
  // loadCustomSettings + openModal adopt i18n preference unless the
  // signed-in user is confirmed (window.currentUser matches).
  const adopt = /adoptStoredLanguage\(\);|window\.currentUser\?\.id !== (?:userId|historyUserId)/g; // r124: adoption also without i18n engine
  assert.ok((credits.match(adopt) || []).length >= 2, 'language adoption guard in load + open');
  const guestWrite = /localStorage\.setItem\('jevexa_language_guest'/g;
  assert.ok((credits.match(guestWrite) || []).length >= 1, 'guest/device key written on explicit choice (r122/r124 persist helper)');
});

test('R120-2 thinking subtitles exact, alternate labels absent', () => {
  for (const sub of ['Ultra-Fast Responses', 'Efficient Reasoning', 'Balanced Performance',
    'Advanced Reasoning', 'Extended Reasoning']) assert.ok(index.includes(sub), sub);
  assert.doesNotMatch(index + credits, /Fastest replies|Deep Thinking|Thinking Step-by-step/);
});

test('R120-3 View All empty history gives honest feedback', () => {
  const fn = credits.slice(credits.indexOf('function showAllHistory'), credits.indexOf('function showHistorySearch'));
  assert.match(fn, /!chatSessions\.length/);
  assert.match(fn, /notifyChat/);
});

test('R120-4 security-check terminal copy single sign-in sentence + i18n parity', () => {
  assert.match(credits, /\/sign in\/i\.test\(recoveryMessage\) \? recoveryMessage/);
  const key = 'Security check could not verify this browser in time, so press Retry or sign in free to continue — your message was not sent and no guest try was used.';
  assert.ok(credits.includes(key) && turnstile.includes(key));
  for (const f of ['i18n-roman-urdu.js','i18n-urdu.js','i18n-hindi.js','i18n-es.js','i18n-fr.js','i18n-de.js','i18n-ar.js']) {
    assert.ok(read(f).includes(JSON.stringify(key)), `${f} missing terminal key`);
  }
});

test('R120-5 turnstile script-load fail cannot hang on undeclared deadlineTimer', () => {
  const once = turnstile.slice(turnstile.indexOf('function loadTurnstileOnce'), turnstile.indexOf('function loadTurnstile('));
  assert.doesNotMatch(once, /deadlineTimer/, 'loadTurnstileOnce must not reference out-of-scope deadlineTimer');
  assert.match(turnstile, /clearTimeout\(deadlineTimer\); deadlineTimer = null;/, 'settle clears deadline');
});
