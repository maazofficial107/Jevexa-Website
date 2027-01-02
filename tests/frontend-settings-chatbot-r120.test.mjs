// r120 Specialist C — frontend Settings+Chatbot regressions.
// S-11, S-10, S-08, S-04 (frontend), C-02, C-03, C-05, C-08.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const script = read('script.js');
const support = read('support.js');
const credits = read('credits.js');
const admin = read('admin.html');

function extract(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

/* ---------------- S-11: plan resolution failure injection ---------------- */

function loadPlanResolver() {
  const code = extract(script, 'window.JEVEXA_RESOLVE_PROFILE_PLAN', '\nfunction profileEditorHtml');
  const window = {};
  runInNewContext(code, { window });
  return window.JEVEXA_RESOLVE_PROFILE_PLAN;
}

test('S-11 DB error never defaults/persists Free over cached paid plan', () => {
  const resolve = loadPlanResolver();
  const r = resolve({
    walletResult: { data: null, error: { message: 'db down' } },
    profileResult: { data: null, error: { message: 'db down' } },
    cachedPlan: 'pro'
  });
  assert.equal(r.state, 'unavailable');
  assert.equal(r.label, 'Unavailable');
  assert.equal(r.plan, null);
  assert.equal(r.persist, false, 'failure must not overwrite cached plan');
  assert.equal(r.showManage, true, 'Manage plan preserved for cached paid plan');
});

test('S-11 rejected query + no cache: Unavailable, no persist, no Manage', () => {
  const resolve = loadPlanResolver();
  const r = resolve({
    walletResult: { data: null, error: new Error('network') },
    profileResult: { data: null, error: null },
    cachedPlan: null
  });
  assert.equal(r.state, 'unavailable');
  assert.equal(r.persist, false);
  assert.equal(r.showManage, false);
});

test('S-11 missing row is distinct from genuine Free and from failure', () => {
  const resolve = loadPlanResolver();
  const missing = resolve({
    walletResult: { data: null, error: null },
    profileResult: { data: null, error: null },
    cachedPlan: 'lite'
  });
  assert.equal(missing.state, 'missing');
  assert.equal(missing.label, 'Initializing');
  assert.equal(missing.persist, false);
  assert.equal(missing.showManage, true);

  const genuineFree = resolve({
    walletResult: { data: { plan: 'free', balance: 100 }, error: null },
    profileResult: { data: null, error: null },
    cachedPlan: 'pro'
  });
  assert.equal(genuineFree.state, 'resolved');
  assert.equal(genuineFree.label, 'Free');
  assert.equal(genuineFree.persist, true, 'genuine Free row may persist');
  assert.equal(genuineFree.showManage, false);
  assert.equal(genuineFree.balance, 100);
});

test('S-11 one source failing, other giving paid plan: resolved paid', () => {
  const resolve = loadPlanResolver();
  const r = resolve({
    walletResult: { data: null, error: { message: 'x' } },
    profileResult: { data: { plan: 'business', credits: 5000 }, error: null },
    cachedPlan: 'free'
  });
  assert.equal(r.state, 'resolved');
  assert.equal(r.label, 'Max');
  assert.equal(r.persist, true);
  assert.equal(r.showManage, true);
  assert.equal(r.balance, 5000);
});

test('S-11 Profile/Settings wiring reads .error and persists only when resolved', () => {
  assert.doesNotMatch(script, /ucData\?\.plan \|\| profData\?\.plan \|\| 'free'/);
  assert.match(script, /readCreditWallet\(user\.id\)\.then\(walletResult => \{[\s\S]*?JEVEXA_RESOLVE_PROFILE_PLAN\(\{\s*walletResult: walletResult \|\| \{ data: null, error: null \}/); assert.doesNotMatch(script, /from\('profiles'\)/); // profiles client grants OFF (#48)
  assert.match(script, /if \(resolved\.persist\) window\.JEVEXA_PERSIST_PLAN\(resolved\.plan, user\.id\)/);
  // Settings Account same family
  assert.match(script, /walletResult: result \|\| \{ data: null, error: null \}/);
  assert.doesNotMatch(script, /settingsAccountPlan[\s\S]{0,400}\|\| 'Free'/);
});

/* ---------------- S-10: confirmations precedence ---------------- */

function confirmationsOn({ store, userId }) {
  const code = extract(script, 'window.JEVEXA_CONFIRMATIONS_ON', '\n// Chat modal -> Settings sync');
  const window = {};
  const localStorage = { getItem: k => (store.has(k) ? store.get(k) : null) };
  runInNewContext(code, { window, localStorage, currentUser: userId ? { id: userId } : null });
  return window.JEVEXA_CONFIRMATIONS_ON();
}

test('S-10 per-user confirmation choice wins over global (auth)', () => {
  assert.equal(confirmationsOn({
    store: new Map([['jevexa_u1_confirmations', 'false'], ['jevexa_appearance_global', '{"confirmations":true}']]),
    userId: 'u1'
  }), false);
  assert.equal(confirmationsOn({
    store: new Map([['jevexa_u1_confirmations', 'true'], ['jevexa_appearance_global', '{"confirmations":false}']]),
    userId: 'u1'
  }), true);
});

test('S-10 guest + auth-without-per-user fall through to global, then default on', () => {
  assert.equal(confirmationsOn({
    store: new Map([['jevexa_appearance_global', '{"confirmations":false}']]), userId: null
  }), false);
  assert.equal(confirmationsOn({
    store: new Map([['jevexa_appearance_global', '{"confirmations":false}']]), userId: 'u1'
  }), false);
  assert.equal(confirmationsOn({ store: new Map(), userId: null }), true);
  assert.equal(confirmationsOn({ store: new Map(), userId: 'u1' }), true);
});

/* ---------------- S-04 frontend: 409/503 honest ---------------- */

test('S-04 profile save: 409 taken + 503 unavailable stop with clear errors', () => {
  const block = extract(script, "const claimRes = await fetch('/api/profile/username'", 'if (!claimOk) return;');
  assert.match(block, /claimRes\.status === 503 && claimBody\?\.code === 'username_not_enabled'/);
  assert.match(block, /claimRes\.status === 409 \|\| claimBody\?\.code === 'username_taken'/);
  assert.match(block, /That username is already taken/);
  assert.match(block, /Username saving is temporarily unavailable/);
  assert.match(block, /claimBody\?\.error\?\.message/, 'object-shaped error handled');
});

/* ---------------- support.js helpers (vm) ---------------- */

function loadSupport(store = new Map()) {
  const window = { addEventListener() {}, dispatchEvent() {} };
  const document = {
    readyState: 'loading',
    addEventListener() {},
    getElementById: () => null,
    querySelectorAll: () => []
  };
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  runInNewContext(support, {
    window, document, localStorage, console, setTimeout, clearTimeout,
    navigator: { onLine: true }
  });
  return window;
}

test('C-02 support error messages: 429 wait-60, 400/413 honest, 5xx unavailable', () => {
  const w = loadSupport();
  assert.match(w.JEVEXA_SUPPORT_ERROR_MESSAGE(429, {}), /wait 60 seconds/);
  assert.match(w.JEVEXA_SUPPORT_ERROR_MESSAGE(429, {}), /Retry/);
  assert.match(w.JEVEXA_SUPPORT_ERROR_MESSAGE(400, { error: 'Enter a support question of up to 1,200 characters.' }), /1,200/);
  assert.match(w.JEVEXA_SUPPORT_ERROR_MESSAGE(413, {}), /too long/);
  assert.match(w.JEVEXA_SUPPORT_ERROR_MESSAGE(503, {}), /temporarily unavailable/);
  assert.match(w.JEVEXA_SUPPORT_ERROR_MESSAGE(500, {}), /Talk to Human/);
});

test('C-02 submit checks response.ok, failures not recorded as assistant turns', () => {
  const block = extract(support, "bindSafe(aiForm, 'submit'", 'document.querySelectorAll(\'[data-support-chip]\')');
  assert.match(block, /if \(!response\.ok\) \{\s*showSupportFailure\(jevexaSupportErrorMessage\(response\.status, result\)\)/);
  assert.match(block, /showSupportFailure\(jevexaSupportErrorMessage\(502, result\)\)/, 'empty reply is a failure, not generic success');
  assert.doesNotMatch(block, /couldn't reach live support AI, so here's a quick local answer/);
  // Exactly two history pushes remain: deterministic known-fact + real reply.
  assert.equal((block.match(/aiHistory\.push/g) || []).length, 2);
  const failureFn = extract(block, 'const showSupportFailure', 'try {');
  assert.doesNotMatch(failureFn, /aiHistory\.push/);
  assert.match(failureFn, /Retry question/);
});

test('C-08 tone enum only, from per-user main-chat settings', () => {
  const store = new Map([
    ['jevexa_u1_chat_settings', JSON.stringify({ tone: 'concise', aboutUser: 'secret-ish', responseStyle: 'x' })],
    ['jevexa_u2_chat_settings', JSON.stringify({ tone: 'not-a-tone' })]
  ]);
  const w = loadSupport(store);
  assert.equal(w.JEVEXA_SUPPORT_TONE_FOR('u1'), 'concise');
  assert.equal(w.JEVEXA_SUPPORT_TONE_FOR('u2'), 'default');
  assert.equal(w.JEVEXA_SUPPORT_TONE_FOR(null), 'default');
  const body = extract(support, "const response = await fetch('/api/support/ai'", 'const result = await response.json()');
  assert.match(body, /customSettings: \{ tone: jevexaSupportToneFor\(supportUserId\) \}/);
  assert.doesNotMatch(body, /aboutUser|responseStyle/);
});

test('C-03 deterministic reply not mislabelled; internal reason never rendered (r122)', () => {
  const w = loadSupport();
  assert.equal(w.JEVEXA_SUPPORT_GENERATION_NOTE({ generation_mode: 'deterministic' }), '');
  assert.equal(w.JEVEXA_SUPPORT_GENERATION_NOTE({ generation_mode: 'deterministic', generation_reason: 'known_fact' }), '');
  assert.equal(w.JEVEXA_SUPPORT_GENERATION_NOTE({ generation_mode: 'ai', generation_reason: 'x' }), '');
  const note = w.JEVEXA_SUPPORT_GENERATION_NOTE({ generation_mode: 'deterministic', generation_reason: 'security_check_disabled' });
  assert.equal(note, 'Note: answered with built-in support guidance.');
  assert.doesNotMatch(note, /security|turnstile|provider/i);
});

/* ---------------- C-05: server tombstones ---------------- */

function loadTombstoneParser() {
  const code = extract(credits, 'function parseTombstoneTimestamp', 'window.JEVEXA_PARSE_SERVER_TOMBSTONES = parseServerTombstones;');
  const window = {};
  runInNewContext(code + '\nwindow.JEVEXA_PARSE_SERVER_TOMBSTONES = parseServerTombstones;', { window });
  return window.JEVEXA_PARSE_SERVER_TOMBSTONES;
}

test('C-05 parses assumed tombstone contract shapes + watermark', () => {
  const parse = loadTombstoneParser();
  const at = Date.parse('2026-12-30T00:00:00.000Z');
  const chat = parse({ tombstones: { ids: ['a', { id: 'b', deleted_at: '2026-12-30T00:00:00.000Z' }], clearedBefore: at } }, 'chat');
  assert.equal(chat.present, true);
  assert.equal(chat.clearedBefore, at);
  assert.equal(chat.ids.b, at);
  assert.ok(chat.ids.a > 0);
  const mem = parse({ memoryTombstones: [{ memory_id: 'm1', deletedAt: at }], memoryClearedBefore: '2026-12-30T00:00:00.000Z' }, 'memory');
  assert.equal(mem.ids.m1, at);
  assert.equal(mem.clearedBefore, at);
});

test('C-05 absent tombstones (pre-migration) degrade to local-only', () => {
  const parse = loadTombstoneParser();
  assert.deepEqual(
    (({ present, clearedBefore }) => ({ present, clearedBefore }))(parse({ ok: true, sessions: [] }, 'chat')),
    { present: false, clearedBefore: 0 });
  assert.equal(parse(null, 'chat').present, false);
});

test('C-05 sync wiring: consume on GET/PUT/DELETE, deletions carry tombstones', () => {
  assert.match(credits, /const tomb = applyServerChatTombstones\(userId, data\)/);
  assert.match(credits, /applyServerChatTombstones\(ownerId, syncResult\)/);
  assert.match(credits, /\{ all: true, clearedBefore: tomb\.clearedBefore \|\| Date\.now\(\) \}/);
  assert.match(credits, /\{ id: payload\.id, deletedAt: tomb\.ids\[payload\.id\] \|\| Date\.now\(\) \}/);
  assert.match(credits, /const memTomb = applyServerMemoryTombstones\(userId, data\)/);
  assert.match(credits, /applyServerMemoryTombstones\(owner, syncResult\)/);
  assert.match(credits, /\{ \.\.\.body, deletedAt: Date\.now\(\) \}/);
  // Local tombstone behaviour preserved
  assert.match(credits, /function recordChatTombstone/);
  assert.match(credits, /function recordClearAllWatermark/);
  assert.match(credits, /function recordMemoryTombstones/);
  // Deleted memories leave local use
  assert.match(credits, /localTomb\.has\(String\(m\.id\)\)/);
});

/* ---------------- S-08: admin refresh scope ---------------- */

test('S-08 telemetry window reloads telemetry only', () => {
  const block = extract(admin, 'windowButtons.forEach', 'refreshAllBtn?.addEventListener');
  assert.match(block, /loadTelemetrySummary\(token, selectedTelemetryDays\)/);
  assert.doesNotMatch(block, /loadRevenueSummary|loadSupportTickets|loadBillingAlerts/);
});

test('S-08 Refresh reloads all panels; loaders abort superseded requests', () => {
  const block = extract(admin, "refreshAllBtn?.addEventListener('click'", '/* =====================================================\n   LOGOUT');
  for (const loader of ['loadContacts', 'loadTelemetrySummary', 'loadPlatformHealth',
    'loadRevenueSummary', 'loadSupportTickets', 'loadBillingAlerts', 'renderPanel']) {
    assert.match(block, new RegExp(loader), `Refresh must reload ${loader}`);
  }
  assert.match(admin, /revenueController\.abort\(\)/);
  assert.match(admin, /adminListControllers\.get\(path\)/);
  assert.match(admin, /telemetryController\.abort\(\)/);
  // r122: success toast gated on EVERY panel, partial reported honestly.
  assert.match(block, /results\.every\(Boolean\)/);
  assert.match(block, /Dashboard partially refreshed/);
  assert.doesNotMatch(block, /if \(contactsOk\)/);
});

test('S-10 guest appearance sync writes global mirror before re-deriving state (r122)', () => {
  const code = extract(script, 'window.JEVEXA_SYNC_APPEARANCE_FROM_CHAT', '\n// Settings -> chat sync');
  const store = new Map([['jevexa_appearance_global', JSON.stringify({ theme: 'dark', confirmations: true })]]);
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };
  let globalAtApply = null;
  const window = { dispatchEvent() {} };
  runInNewContext(code, {
    window, localStorage, currentUser: null,
    applyJevexaDisplayPrefs: () => { globalAtApply = JSON.parse(store.get('jevexa_appearance_global')); },
    Event: class { constructor(type) { this.type = type; } }
  });
  window.JEVEXA_SYNC_APPEARANCE_FROM_CHAT({ theme: 'light', notifyToasts: false, density: 'compact' });
  const global = JSON.parse(store.get('jevexa_appearance_global'));
  assert.equal(global.theme, 'light');
  assert.equal(global.confirmations, false);
  assert.equal(global.compact, true);
  assert.equal(globalAtApply.theme, 'light', 'mirror written BEFORE applyJevexaDisplayPrefs re-reads it');
  assert.equal(store.get('jevexaTheme'), 'light');
});
