// r119 Settings+Chatbot live re-check defect regressions (2026-12-30).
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
const support = read('support.js');

test('R119-A Escape with no overlay never exits chat', () => {
  const handler = script.slice(script.indexOf('// Keyboard ESC handler'));
  const block = handler.slice(0, handler.indexOf('// Browser History Navigation'));
  assert.doesNotMatch(block, /chatbotWindow\?\.classList\.contains\('open'\) \|\|/,
    'global Escape must not returnToStudio when chatbot open and nothing else is');
  assert.match(block, /chatbotWindow\?\.classList\.contains\('open'\)\) \{\s*\/\/ r119/);
});

test('R119-B guest language choice survives reload (no rollback/clobber)', () => {
  // Persisted choice must not be rolled back on dictionary load failure:
  // preference stays, storage stays, honest failure reported.
  const setLang = i18n.slice(i18n.indexOf('function setLanguage'), i18n.indexOf('function intlLocale'));
  assert.doesNotMatch(setLang, /localStorage\.removeItem\(STORAGE_KEY\)/,
    'dictionary failure must not delete persisted language');
  assert.match(credits, /jevexa_language_guest/);
  assert.match(credits, /Settings saved on this device/);
});

test('R119-C Web Search locked disclosure + visible sub-line, Lite quota truth', () => {
  assert.match(credits, /Requires Pro \(15\/day\), Max \(50\/day\), or Ultra \(150\/day\) · \+2 credits per search query/);
  assert.match(index, /id="chatWebSearchSub"/);
  assert.match(index, /Current info from the web · \+2 credits per search query/);
  assert.match(index, /Pro 15\/day · Max 50\/day · Ultra 150\/day/);
  assert.doesNotMatch(credits + index + support + worker, /Lite gets 3|Lite \(3\/day\)|lite[^\n]{0,40}3 searches\/day/i);
  assert.match(worker, /lite: \{[\s\S]{0,700}webSearchDailyLimit: 0/);
});

test('R119-D Turnstile bounded terminal state (absolute deadline, generation guard)', () => {
  assert.match(turnstile, /TURNSTILE_EXPLICIT_DEADLINE_MS/);
  assert.match(turnstile, /deadlineTimer/);
  assert.match(turnstile, /renderGeneration/);
  assert.match(credits, /TURNSTILE_ACQUIRE_WATCHDOG_MS/);
});

test('R119-E history empty state professional + View All shows chats', () => {
  assert.match(credits, /guest chats aren't saved/i);
  assert.match(credits, /function showAllHistory\(\)/);
  assert.doesNotMatch(credits, /action === 'history'\) \{\s*event\.stopPropagation\(\);\s*showHistorySearch\(\);/);
});

test('R119-B2 behavioral: guest language survives reload even if dictionary fails', async () => {
  const { runInNewContext } = await import('node:vm');
  const store = new Map();
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  const boot = () => {
    const window = { dispatchEvent() {}, localStorage };
    const document = {
      currentScript: { src: 'https://jevexaai.com/assets/js/i18n.min.js?v=r167-20270101' },
      documentElement: { setAttribute() {} },
      head: { appendChild(el) { queueMicrotask(() => el.onerror && el.onerror()); } },
      createElement: () => ({ remove() {} }),
      body: null
    };
    const ctx = { window, document, localStorage, navigator: { languages: ['en'], language: 'en' },
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
      console, setTimeout, clearTimeout, Promise, Set, WeakMap, Intl, MutationObserver: undefined };
    window.window = window;
    runInNewContext(i18n, ctx);
    return window.JEVEXA_I18N;
  };
  const first = boot();
  const result = await first.setLanguage('roman_urdu');
  assert.equal(result.ok, false, 'dictionary load failure reported honestly');
  assert.equal(store.get('jevexa_language'), 'roman_urdu', 'choice persisted despite dictionary failure');
  assert.equal(first.getPreference(), 'roman_urdu');
  // Reload: fresh boot with same storage must restore the choice, not Auto.
  const second = boot();
  assert.equal(second.getPreference(), 'roman_urdu', 'reload restores guest language');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(store.get('jevexa_language'), 'roman_urdu', 'boot failure must not clobber stored choice');
});

test('R119-B3 boot adoption: stale auto main key + guest choice -> guest wins', async () => {
  const { runInNewContext } = await import('node:vm');
  const store = new Map([['jevexa_language', 'auto'], ['jevexa_language_guest', 'urdu']]);
  const localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const window = { dispatchEvent() {}, localStorage };
  const document = { currentScript: { src: 'https://jevexaai.com/assets/js/i18n.min.js?v=r167-20270101' },
    documentElement: { setAttribute() {} }, head: { appendChild(el) { queueMicrotask(() => el.onerror && el.onerror()); } },
    createElement: () => ({ remove() {} }), body: null };
  runInNewContext(i18n, { window, document, localStorage, navigator: { languages: ['en'], language: 'en' },
    CustomEvent: class {}, console, setTimeout, clearTimeout, Promise, Set, WeakMap, Intl, MutationObserver: undefined });
  assert.equal(window.JEVEXA_I18N.getPreference(), 'urdu');
  assert.equal(store.get('jevexa_language'), 'urdu');
  // Explicit Auto (both keys auto) must stay Auto.
  const store2 = new Map([['jevexa_language', 'auto'], ['jevexa_language_guest', 'auto']]);
  const ls2 = { getItem: k => store2.get(k) ?? null, setItem: (k, v) => store2.set(k, String(v)), removeItem: k => store2.delete(k) };
  const w2 = { dispatchEvent() {}, localStorage: ls2 };
  runInNewContext(i18n, { window: w2, document, localStorage: ls2, navigator: { languages: ['en'], language: 'en' },
    CustomEvent: class {}, console, setTimeout, clearTimeout, Promise, Set, WeakMap, Intl, MutationObserver: undefined });
  assert.equal(w2.JEVEXA_I18N.getPreference(), 'auto');
});
