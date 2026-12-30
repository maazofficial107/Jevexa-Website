// r118 Settings+Chatbot root-cause fix regressions (2026-12-29).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const credits = read('credits.js');
const script = read('script.js');
const worker = read('worker.js');
const index = read('index.html');
const i18n = read('i18n.js');
const turnstile = read('turnstile.js');
const css = read('chat-flagship.css');

test('R118-1 Turnstile visible error re-renders fresh widget in-dialog, sign-in alternative', () => {
  assert.match(turnstile, /visibleRecoveryCount/);
  assert.match(turnstile, /Sign in free to continue/);
  assert.match(turnstile, /could not verify this browser/);
});

test('R118-2 Escape closes topmost overlay only (popover/plus), never navigates home', () => {
  assert.match(script, /#chatToolPanel:popover-open/);
  assert.match(script, /#chatPlusMenu:not\(\[hidden\]\)/);
  assert.match(credits, /'popover', 'plusMenu'/);
  assert.match(credits, /hidePopover\(\)/);
});

test('R118-3 search disclosure is per-query everywhere in chatbot/settings copy', () => {
  for (const src of [credits, index]) assert.doesNotMatch(src, /\+2 credits\/search/);
  assert.match(credits, /\+2 credits per search query/);
  assert.match(index, /\+2 credits per search query/);
  assert.doesNotMatch(script, /\+2 credits\/search/);
});

test('R118-4 menu multipliers and thinking locks match server truth', () => {
  assert.match(index, /Jevexa Smart \(2\.5x\)/);
  assert.match(index, /Jevexa Deep \(5\.0x\)/);
  assert.match(index, /Jevexa Expert \(8\.0x\)/);
  assert.doesNotMatch(index, /Jevexa Smart \(1\.5x\)/);
  assert.match(credits, /thinkingRequiredPlan = \{ medium: 'Lite', high: 'Pro', maximum: 'Ultra' \}/);
  assert.match(credits, /engineRequiredPlan = \{ pro: 'Lite', max: 'Pro', ultra: 'Max' \}/);
  for (const s of ['Instant — Ultra-Fast Responses','Low — Efficient Reasoning','Medium — Balanced Performance','High — Advanced Reasoning','Extended — Longest Reasoning'])
    assert.ok(index.includes(s) || credits.includes(s), s);
});

test('R118-5 guest language persists synchronously, legacy key migrated, honest toast', () => {
  assert.match(i18n, /jevexa_language_guest/);
  const setLang = i18n.slice(i18n.indexOf('function setLanguage'));
  assert.ok(setLang.indexOf('localStorage.setItem(STORAGE_KEY, normalized)') < setLang.indexOf('return loadDictionary'),
    'persist must happen before dictionary load resolves');
  assert.doesNotMatch(credits, /Appearance saved on this device/);
});

test('R118-6 guest /settings keeps context (sign-in acknowledges Settings, next preserved)', () => {
  assert.match(script, /Sign in to open Settings/);
});

test('R118-7 in-chat Settings has working search with keyboard', () => {
  assert.match(index, /id="chatSettingsSearch"/);
  assert.match(credits, /chatSettingsSearch/);
  assert.match(credits, /No settings found/);
});

test('R118-8 guest never labelled Free Plan in chat settings', () => {
  assert.match(credits, /Guest preview/);
  assert.match(credits, /historyUserId \? limits\.label : 'Guest preview'/);
});

test('R118-9 light-theme settings links/buttons/hints have contrast overrides', () => {
  assert.match(css, /data-chat-theme="light"\] \.chat-settings-link\{color:#5b21b6!important/);
  assert.match(css, /data-chat-theme="system"\] \.chat-settings-link/);
});

test('R118-10 export merges cloud memories and labels source honestly', () => {
  assert.match(script, /\/api\/memories/);
  assert.match(script, /memories_source/);
  assert.match(credits, /memories_source/);
});

test('R118-11 share label honest', () => {
  assert.match(credits, /<span>Share chatbot<\/span>/);
  assert.doesNotMatch(credits, /chat-menu-share[\s\S]{0,200}<span>Share<\/span>/);
});

test('R118-12 confirm modal missing fails closed', () => {
  const seg = credits.slice(credits.indexOf('const modal = document.getElementById(\'chatConfirmModal\')'));
  assert.doesNotMatch(seg.slice(0, 400), /onConfirm\(\)/);
  assert.match(seg.slice(0, 600), /onCancel/);
});

test('R118-13 support wording honest about email app', () => {
  assert.doesNotMatch(script, /Send a message to the JEVEXA support mailbox/);
  assert.match(script, /Prepare an email to JEVEXA support/);
});

test('R118-14 username claim fail-closed both sides, zero-row not unique', () => {
  assert.match(worker, /username_not_enabled/);
  assert.match(worker, /return=representation/);
  assert.match(worker, /rows\.length !== 1/);
  assert.match(script, /username_not_enabled/);
});
