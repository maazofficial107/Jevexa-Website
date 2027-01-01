// r122 guest language persistence vs stale account metadata (2026-12-30).
// Live cloud profile: select Roman Urdu -> Done toast -> reload -> Auto,
// while site copy behind the dialog was already Roman Urdu. Root cause:
// stale account metadata (language=auto) restored on auth clobbered the
// explicit device choice, and the account-sync queue never fired when
// prevStored already matched the choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const i18nSrc = read('i18n.js');
const credits = read('credits.js');
const script = read('script.js');

function bootI18n(store) {
  const listeners = {};
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    navigator: { languages: ['en-US'], language: 'en-US' },
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    document: {
      currentScript: { src: 'https://jevexaai.com/assets/js/i18n.min.js?v=r166-20270101' },
      documentElement: { setAttribute() {}, lang: '', dir: '' },
      body: null, head: { appendChild(el) { if (el && el.onerror) queueMicrotask(() => el.onerror()); } },
      createElement: () => ({ setAttribute() {}, style: {} }),
      getElementById: () => null,
      createTreeWalker: () => ({ nextNode: () => false })
    },
    MutationObserver: class { observe() {} },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    requestAnimationFrame: fn => fn()
  };
  sandbox.window = sandbox;
  sandbox.window.addEventListener = (t, fn) => { listeners[t] = fn; };
  sandbox.window.dispatchEvent = () => true;
  vm.createContext(sandbox);
  vm.runInContext(i18nSrc, sandbox);
  return sandbox.window.JEVEXA_I18N;
}

test('R122-1 explicit choice persists across reload with stale session keys present', async () => {
  const store = {
    jevexa_persisted_session: JSON.stringify({ user: { id: 'stale-uid', email: 'x@y.z', user_metadata: {} }, timestamp: 1 }),
    jevexa_language: 'auto',
    jevexa_language_guest: 'auto',
    'jevexa_stale-uid_chat_settings': JSON.stringify({ language: 'roman_urdu', _personalizationUpdatedAt: 1000 })
  };
  const first = bootI18n(store);
  const res = await first.setLanguage('roman_urdu', { userChoice: true });
  // Dictionary script cannot load in vm; choice must persist regardless.
  assert.equal(store.jevexa_language, 'roman_urdu');
  assert.equal(store.jevexa_language_guest, 'roman_urdu');
  assert.ok(Number(store.jevexa_language_updated_at) > 0, 'choice timestamped');
  assert.equal(first.getPreference(), 'roman_urdu');
  // Reload: fresh engine, same profile storage.
  const second = bootI18n(store);
  assert.equal(second.getPreference(), 'roman_urdu', 'displayed = stored after reload');
  assert.ok(second.getChoiceUpdatedAt() > 0);
  void res;
});

test('R122-2 Urdu choice persists; explicit Auto stays Auto', async () => {
  const store = { jevexa_language: 'auto', jevexa_language_guest: 'auto' };
  const first = bootI18n(store);
  await first.setLanguage('urdu', { userChoice: true });
  assert.equal(bootI18n(store).getPreference(), 'urdu');
  const again = bootI18n(store);
  await again.setLanguage('auto', { userChoice: true });
  assert.equal(store.jevexa_language, 'auto');
  assert.equal(store.jevexa_language_guest, 'auto');
  assert.equal(bootI18n(store).getPreference(), 'auto', 'explicit Auto not resurrected');
});

test('R122-3 boot mirrors non-auto main preference to guest key (stored=displayed)', () => {
  const store = { jevexa_language: 'roman_urdu', jevexa_language_guest: 'auto' };
  const api = bootI18n(store);
  assert.equal(api.getPreference(), 'roman_urdu');
  assert.equal(store.jevexa_language_guest, 'roman_urdu');
});

test('R122-4 auth restore cannot clobber explicit device choice with stale Auto metadata', () => {
  const auth = script.slice(script.indexOf('function applyAuthState'), script.indexOf('// Immediate synchronous UI restoration'));
  assert.match(auth, /getChoiceUpdatedAt/);
  assert.match(auth, /legacyLocalNonAuto/); // r126 paired timestamps replace unconditional Auto clause
  assert.match(auth, /Heal stale metadata/);
  const sync = script.slice(script.indexOf('JEVEXA_SYNC_PERSONALIZATION_FROM_ACCOUNT ='), script.indexOf('function openSettingsView'));
  assert.match(sync, /choiceAt > 0 && choiceAt >= remoteAt/);
});

test('R122-5 chat language select is explicit choice; account sync fires on metadata mismatch', () => {
  assert.match(credits, /sourceEl\?\.id === 'chatLanguageSelect'/);
  assert.match(credits, /persistLanguageChoice\(chatCustomSettings\.language\)/);
  assert.match(credits, /metaLangDiffers/);
  assert.match(script, /applyJevexaLanguage\(language, \{ userChoice: true \}\)/);
  assert.match(script, /applyJevexaLanguage\(updated\.language, \{ userChoice: true \}\)/);
});
