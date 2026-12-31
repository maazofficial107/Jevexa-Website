// r150 Content Generation frontend — behavioural tests.
// No jsdom in this repo, so a minimal fake DOM drives the real
// content.js in a vm sandbox: real submit/retry/preset/history flows,
// stubbed fetch/Turnstile/session, captured timers and Blobs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const contentCode = await readFile(new URL('../content.js', import.meta.url), 'utf8');

/* ---------------- minimal DOM ---------------- */
class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.listeners = {};
    this._text = '';
    this._classes = new Set();
    this.disabled = false;
    this.hidden = false;
    this.value = '';
    this.id = '';
    this.offsetHeight = 44;
    const self = this;
    this.classList = {
      add: (...c) => c.forEach(x => self._classes.add(x)),
      remove: (...c) => c.forEach(x => self._classes.delete(x)),
      toggle: (c, force) => { if (force === undefined ? !self._classes.has(c) : force) self._classes.add(c); else self._classes.delete(c); },
      contains: c => self._classes.has(c)
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n._isRoot === true; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  set innerHTML(html) { this._text = ''; this.children = []; parseHtml(this, String(html)); }
  get innerHTML() { return this.textContent; }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  insertBefore(child, ref) {
    child.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i === -1) this.children.push(child); else this.children.splice(i, 0, child);
    return child;
  }
  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i !== -1) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'id') this.id = String(v);
    if (k === 'class') this.className = v;
    if (k.startsWith('data-')) {
      const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = String(v);
    }
    if (k === 'disabled') this.disabled = true;
    if (k === 'hidden') this.hidden = true;
  }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  removeAttribute(k) { delete this.attributes[k]; if (k === 'hidden') this.hidden = false; if (k === 'disabled') this.disabled = false; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent(ev) {
    ev.target = ev.target || this;
    ev.preventDefault = ev.preventDefault || (() => { ev.defaultPrevented = true; });
    for (const fn of [...(this.listeners[ev.type] || [])]) fn(ev);
    return true;
  }
  focus() { if (this._doc) this._doc.activeElement = this; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => { for (const c of node.children) { if (matchesSelector(c, sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  get selectedOptions() {
    const opt = this.children.find(c => c.tagName === 'OPTION' && c.value === this.value);
    return opt ? [opt] : [];
  }
}
function matchesSimple(el, simple) {
  const nots = [];
  simple = simple.replace(/:not\(([^)]+)\)/g, (_, inner) => { nots.push(inner); return ''; });
  const parts = simple.match(/(^[a-zA-Z][\w-]*)|([.#][\w-]+)|(\[[^\]]+\])/g) || [];
  for (const part of parts) {
    if (part.startsWith('.')) { if (!el._classes.has(part.slice(1))) return false; }
    else if (part.startsWith('#')) { if (el.id !== part.slice(1)) return false; }
    else if (part.startsWith('[')) {
      const m = part.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
      if (!m) return false;
      const val = m[1] === 'disabled' ? (el.disabled ? '' : null) : el.getAttribute(m[1]);
      if (val === null) return false;
      if (m[2] !== undefined && val !== m[2]) return false;
    } else if (el.tagName !== part.toUpperCase()) return false;
  }
  return nots.every(n => !matchesSimple(el, n));
}
function matchesSelector(el, sel) {
  return sel.split(/,(?![^\[]*\])/).some(group => {
    const steps = group.trim().split(/\s+/);
    if (!matchesSimple(el, steps[steps.length - 1])) return false;
    let node = el.parentNode;
    for (let i = steps.length - 2; i >= 0; i--) {
      while (node && !matchesSimple(node, steps[i])) node = node.parentNode;
      if (!node) return false;
      node = node.parentNode;
    }
    return true;
  });
}
function parseHtml(root, html) {
  const stack = [root];
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[5] !== undefined) { stack[stack.length - 1]._text += m[5]; continue; }
    const [, closing, tag, attrs, selfClose] = m;
    if (closing) { if (stack.length > 1) stack.pop(); continue; }
    const el = new El(tag);
    el._doc = root._doc;
    for (const a of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) el.setAttribute(a[1], a[2] ?? '');
    stack[stack.length - 1].appendChild(el);
    if (!selfClose && !['BR', 'IMG', 'INPUT', 'HR'].includes(el.tagName)) stack.push(el);
  }
}

/* ---------------- fixture + sandbox ---------------- */
function el(doc, tag, id, parent, text) {
  const e = new El(tag);
  e._doc = doc;
  if (id) e.setAttribute('id', id);
  if (text !== undefined) e._text = text;
  if (parent) parent.appendChild(e);
  return e;
}
function buildDom() {
  const doc = {
    readyState: 'complete', activeElement: null, listeners: {},
    createElement(tag) { const e = new El(tag); e._doc = doc; return e; },
    createTextNode(text) { const e = new El('#text'); e._doc = doc; e._text = String(text); return e; },
    getElementById(id) { return doc.body.querySelectorAll('#' + id)[0] || null; },
    querySelector(sel) { return doc.body.querySelector(sel); },
    addEventListener(type, fn) { (doc.listeners[type] ||= []).push(fn); }
  };
  const body = new El('body'); body._doc = doc; body._isRoot = true; doc.body = body;
  const credits = el(doc, 'span', 'creditsCount', body, '100');
  const pill = el(doc, 'div', 'contentWorkspaceCredits', body);
  const pillVal = el(doc, 'strong', null, pill, '…'); pillVal.className = 'workspace-credits-val';
  el(doc, 'span', null, pill, 'Credits Remaining');

  const form = el(doc, 'form', 'contentForm', body);
  const topicWrap = el(doc, 'div', null, form);
  el(doc, 'span', 'contentCharCount', topicWrap, '0 / 1000').setAttribute('aria-live', 'polite');
  const topic = el(doc, 'textarea', 'contentTopic', topicWrap);
  topic.setAttribute('aria-describedby', 'contentTopicHelp contentCharWarning');
  topic.setAttribute('required', '');
  el(doc, 'small', 'contentTopicHelp', topicWrap, 'help');
  const charWarn = el(doc, 'small', 'contentCharWarning', topicWrap);
  charWarn.hidden = true; charWarn.style.display = 'block';
  const presets = el(doc, 'div', 'contentPresetsRow', form);
  const chip = el(doc, 'button', null, presets, 'SaaS Launch');
  chip.className = 'content-preset-chip';
  chip.dataset = { topic: 'Preset topic about launching', type: 'blog', tone: 'professional', length: 'short' };
  const mkSelect = (id, values, selected) => {
    const s = el(doc, 'select', id, el(doc, 'div', null, form));
    for (const v of values) { const o = el(doc, 'option', null, s, v[0].toUpperCase() + v.slice(1)); o.value = v; }
    s.value = selected;
    return s;
  };
  const type = mkSelect('contentType', ['blog', 'caption', 'email', 'product', 'social'], 'blog');
  const tone = mkSelect('contentTone', ['professional', 'friendly', 'casual', 'persuasive'], 'professional');
  const length = mkSelect('contentLength', ['short', 'medium', 'long'], 'medium');
  const generate = el(doc, 'button', 'contentGenerate', form);
  el(doc, 'span', null, generate, 'Generate content');
  const banner = el(doc, 'div', 'contentGuestBanner', form); banner.hidden = true;
  el(doc, 'span', 'contentGuestText', banner, '');
  el(doc, 'button', 'contentGuestSignUpBtn', banner, 'Sign up free');
  const status = el(doc, 'p', 'contentStatus', form);

  const outWrap = el(doc, 'div', null, body);
  const copy = el(doc, 'button', 'contentCopy', outWrap, 'Copy'); copy.disabled = true;
  const download = el(doc, 'button', 'contentDownload', outWrap, 'Download .txt'); download.disabled = true;
  const downloadMd = el(doc, 'button', 'contentDownloadMd', outWrap, 'Download .md'); downloadMd.disabled = true;
  const historyBtn = el(doc, 'button', 'contentHistoryBtn', outWrap, 'History');
  el(doc, 'span', 'contentHistoryCount', historyBtn);
  const output = el(doc, 'pre', 'contentOutput', outWrap);

  const drawer = el(doc, 'div', 'contentHistoryDrawer', body); drawer.hidden = true;
  el(doc, 'div', 'contentHistoryBackdrop', drawer);
  const panel = el(doc, 'div', null, drawer);
  const close = el(doc, 'button', 'contentHistoryClose', panel, '×');
  const list = el(doc, 'div', 'contentHistoryList', panel);
  el(doc, 'span', 'contentHistoryFooterCount', panel, '0 saved items');
  const clear = el(doc, 'button', 'contentClearHistoryBtn', panel, 'Clear History');
  return { doc, body, credits, pillVal, form, topic, charWarn, chip, type, tone, length, generate, banner, status, outWrap, copy, download, downloadMd, historyBtn, output, drawer, close, list, clear };
}

async function flush(times = 12) {
  for (let i = 0; i < times; i++) await new Promise(r => setImmediate(r));
}

function loadContent(opts = {}) {
  const dom = buildDom();
  const store = new Map(Object.entries(opts.storage || {}));
  const timers = [];
  const intervals = [];
  const blobs = [];
  const fetches = [];
  let uuid = 0;
  const sandbox = {
    console, AbortController, AbortSignal, Event: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    document: dom.doc,
    navigator: { onLine: true },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}` },
    matchMedia: () => ({ matches: true }),
    setTimeout: (fn, delay) => { const t = { fn, delay, cleared: false }; timers.push(t); return t; },
    clearTimeout: t => { if (t) t.cleared = true; },
    setInterval: (fn, delay) => { const t = { fn, delay, cleared: false }; intervals.push(t); return t; },
    clearInterval: t => { if (t) t.cleared = true; },
    Blob: class { constructor(parts, o) { this.parts = parts; this.type = o?.type; blobs.push(this); } },
    URL: { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} },
    fetch: async (url, init) => { fetches.push({ url, init }); return opts.fetch(url, init, fetches.length); },
    supabaseClient: { auth: { getSession: async () => ({ data: { session: opts.session || null }, error: null }) } },
    JEVEXA_REQUEST_TURNSTILE: opts.turnstile || (async () => 'token-1'),
    JEVEXA_CONFIRM: opts.confirm,
    showToast: () => {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = (type, fn) => { (sandbox._winListeners ||= {})[type] = [...(sandbox._winListeners?.[type] || []), fn]; };
  sandbox.dispatchEvent = () => true;
  vm.createContext(sandbox);
  vm.runInContext(contentCode, sandbox);
  const submit = async () => { dom.form.dispatchEvent({ type: 'submit' }); await flush(); };
  const fireTimers = (delay) => timers.filter(t => t.delay === delay && !t.cleared).forEach(t => { t.cleared = true; t.fn(); });
  return { ...dom, sandbox, store, timers, intervals, blobs, fetches, submit, fireTimers, flush };
}
const jsonRes = (payload, ok = true, status = 200) => ({ ok, status, json: async () => payload });
const guestOk = (extra = {}) => async (url) => {
  if (url === '/api/guest/status') return jsonRes({ content: { triesUsed: 0 } });
  return jsonRes({ content: '# Title\n\n**Bold** launch copy with [link](https://example.com).', triesUsed: 1, ...extra });
};

/* ---------------- tests ---------------- */
test('guest success: honest states, 75s timeout, params locked, try decremented once, raw markdown kept', async () => {
  let lockedDuringFetch = null;
  const env = loadContent({
    fetch: async (url, init) => {
      if (url === '/api/guest/status') return jsonRes({ content: { triesUsed: 0 } });
      lockedDuringFetch = {
        topic: env.topic.disabled, type: env.type.disabled, tone: env.tone.disabled,
        length: env.length.disabled, chip: env.chip.disabled, generate: env.generate.disabled,
        flex: env.generate.style.flex, height: env.generate.style.height,
        processing: env.output.textContent
      };
      return jsonRes({ content: '# Title\n\n**Bold** launch copy.', triesUsed: 1 });
    }
  });
  await flush();
  env.topic.value = 'Launch our product';
  await env.submit();
  assert.equal(lockedDuringFetch.topic, true);
  assert.equal(lockedDuringFetch.type, true);
  assert.equal(lockedDuringFetch.tone, true);
  assert.equal(lockedDuringFetch.length, true);
  assert.equal(lockedDuringFetch.chip, true);
  assert.equal(lockedDuringFetch.generate, true);
  assert.equal(lockedDuringFetch.flex, '0 0 auto', 'button flex pinned so it cannot balloon');
  assert.equal(lockedDuringFetch.height, '44px', 'button height pinned during loading');
  assert.match(lockedDuringFetch.processing, /Preparing your brief/);
  assert.doesNotMatch(lockedDuringFetch.processing, /Searching the web/);
  assert.ok(env.timers.some(t => t.delay === 75000), 'guest client timeout 75s > server 60s');
  assert.equal(env.output.textContent, 'Title\n\nBold launch copy.');
  assert.equal(JSON.parse(env.store.get('jevexa_guest_content_tries_used')).count, 1);
  assert.match(env.doc.getElementById('contentGuestText').textContent, /2 of 3/);
  assert.equal(env.topic.disabled, false, 'params unlocked after completion');
  const history = JSON.parse(env.store.get('jevexa_content_history'));
  assert.equal(history[0].contentRaw, '# Title\n\n**Bold** launch copy.', 'raw markdown stored for .md');
});

test('processing states cycle honestly (never claims web search)', async () => {
  let release;
  const env = loadContent({
    fetch: (url) => url === '/api/guest/status'
      ? Promise.resolve(jsonRes({ content: { triesUsed: 0 } }))
      : new Promise(r => { release = () => r(jsonRes({ content: 'Done copy.', triesUsed: 1 })); })
  });
  await flush();
  env.topic.value = 'Topic';
  env.form.dispatchEvent({ type: 'submit' });
  await flush();
  assert.match(env.output.textContent, /Preparing your brief/);
  env.intervals.filter(i => !i.cleared).forEach(i => i.fn());
  env.fireTimers(180);
  assert.match(env.output.textContent, /Generating your content/);
  assert.doesNotMatch(env.output.textContent, /Searching/);
  release();
  await flush();
  assert.equal(env.output.textContent, 'Done copy.');
});

test('guest timeout: brief kept, no try burned, contextual retry reuses requestId, success decrements once', async () => {
  let attempt = 0;
  const env = loadContent({
    fetch: (url, init) => {
      if (url === '/api/guest/status') return Promise.resolve(jsonRes({ content: { triesUsed: 0 } }));
      attempt++;
      if (attempt === 1) {
        return new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      return Promise.resolve(jsonRes({ content: 'Recovered copy.', triesUsed: 1 }));
    }
  });
  await flush();
  env.topic.value = 'Slow topic';
  env.form.dispatchEvent({ type: 'submit' });
  await flush();
  env.fireTimers(75000);
  await flush();
  assert.match(env.status.textContent, /timed out/);
  assert.equal(env.topic.value, 'Slow topic');
  assert.equal(env.store.has('jevexa_guest_content_tries_used'), false, 'timeout burns no local try');
  const retry = env.doc.getElementById('contentRetryAction');
  assert.ok(retry, 'retry shown');
  assert.match(retry.textContent, /Retry generation for “Slow topic”/);
  retry.querySelector('button').dispatchEvent({ type: 'click' });
  await flush();
  const bodies = env.fetches.filter(f => f.url === '/api/guest/content').map(f => JSON.parse(f.init.body));
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].requestId, bodies[1].requestId, 'retry reuses requestId');
  assert.equal(env.output.textContent, 'Recovered copy.');
  assert.equal(JSON.parse(env.store.get('jevexa_guest_content_tries_used')).count, 1, 'decremented exactly once');
});

test('turnstile cancel: brief preserved, no fetch, no try, no verifying text, contextual retry works', async () => {
  let tokenCalls = 0;
  const env = loadContent({
    fetch: guestOk(),
    turnstile: async () => {
      tokenCalls++;
      if (tokenCalls === 1) throw new Error('Security check cancelled.');
      return 'fresh-token';
    }
  });
  await flush();
  env.topic.value = 'Cancel me not';
  await env.submit();
  assert.equal(env.fetches.filter(f => f.url === '/api/guest/content').length, 0);
  assert.equal(env.topic.value, 'Cancel me not');
  assert.doesNotMatch(env.status.textContent + env.output.textContent, /Verifying security check/);
  assert.match(env.status.textContent, /brief is kept/);
  const retry = env.doc.getElementById('contentRetryAction');
  assert.match(retry.textContent, /Cancel me not/);
  retry.querySelector('button').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.fetches.filter(f => f.url === '/api/guest/content').length, 1);
  assert.match(env.output.textContent, /Bold launch copy/);
});

test('double submit is single-flight', async () => {
  let release;
  const env = loadContent({
    fetch: (url) => url === '/api/guest/status'
      ? Promise.resolve(jsonRes({ content: { triesUsed: 0 } }))
      : new Promise(r => { release = () => r(jsonRes({ content: 'Once.', triesUsed: 1 })); })
  });
  await flush();
  env.topic.value = 'Once only';
  env.form.dispatchEvent({ type: 'submit' });
  env.form.dispatchEvent({ type: 'submit' });
  await flush();
  assert.equal(env.fetches.filter(f => f.url === '/api/guest/content').length, 1);
  release();
  await flush();
});

test('branded inline validation: novalidate, inline message, aria, focus, no fetch', async () => {
  const env = loadContent({ fetch: guestOk() });
  await flush();
  env.topic.value = '   ';
  await env.submit();
  assert.equal(env.form.noValidate, true);
  const err = env.doc.getElementById('contentTopicError');
  assert.ok(err);
  assert.match(err.textContent, /Please enter a topic/);
  assert.equal(err.style.display, 'block');
  assert.equal(env.topic.getAttribute('aria-invalid'), 'true');
  assert.match(env.topic.getAttribute('aria-describedby'), /contentTopicError/);
  assert.equal(env.doc.activeElement, env.topic);
  assert.equal(env.fetches.filter(f => f.url === '/api/guest/content').length, 0);
  env.topic.value = 'Now valid';
  env.topic.dispatchEvent({ type: 'input' });
  assert.equal(err.textContent, '');
  assert.equal(env.topic.getAttribute('aria-invalid'), null);
});

test('char counter: pageshow resync, single paste warning, shortening clears stale warning', async () => {
  const env = loadContent({ fetch: guestOk() });
  await flush();
  env.topic.value = 'x'.repeat(140);
  (env.sandbox._winListeners.pageshow || []).forEach(fn => fn({}));
  assert.equal(env.doc.getElementById('contentCharCount').textContent, '140 / 1000');
  assert.equal(env.doc.getElementById('contentCharCount').getAttribute('aria-live'), 'off');
  env.topic.value = 'x'.repeat(1000);
  env.topic.selectionStart = 1000; env.topic.selectionEnd = 1000;
  const statusBefore = env.status.textContent;
  env.topic.dispatchEvent({ type: 'paste', clipboardData: { getData: () => 'y'.repeat(50) } });
  env.fireTimers(0);
  assert.match(env.charWarn.textContent, /50 character\(s\) were trimmed/);
  assert.equal(env.charWarn.style.display, 'block');
  assert.equal(env.status.textContent, statusBefore, 'no duplicate status banner');
  env.topic.value = 'short now';
  env.topic.dispatchEvent({ type: 'input' });
  assert.equal(env.charWarn.textContent, '', 'stale trim warning cleared');
  assert.equal(env.charWarn.style.display, 'none');
  assert.equal(env.charWarn.hidden, true);
});

test('preset: dirty form needs confirmation; decline keeps brief+length, accept preserves length', async () => {
  // Loop 2: self-contained confirm dialog (shared chat confirm modal is
  // absent on the tool page); Yes applies preset but preserves user Length.
  const env = loadContent({ fetch: guestOk() });
  await flush();
  env.topic.value = 'My own brief';
  env.length.value = 'long';
  env.chip.dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(env.doc.getElementById('contentConfirmDialog'), 'confirm dialog appears');
  env.doc.getElementById('contentConfirmCancel').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.topic.value, 'My own brief', 'declined preset does not overwrite');
  assert.equal(env.length.value, 'long', 'selected length preserved');
  assert.match(env.status.textContent, /unchanged/);
  env.chip.dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(env.doc.getElementById('contentConfirmDialog'), 'confirm dialog appears again');
  env.doc.getElementById('contentConfirmYes').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.topic.value, 'Preset topic about launching');
  assert.equal(env.length.value, 'long', 'preset never changes user Length');
  assert.equal(env.doc.getElementById('contentCharCount').textContent, `${env.topic.value.length} / 1000`);
});

test('preset on clean form applies without confirmation', async () => {
  let confirmCalls = 0;
  const env = loadContent({ fetch: guestOk(), confirm: async () => { confirmCalls++; return true; } });
  await flush();
  env.chip.dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(confirmCalls, 0);
  assert.equal(env.topic.value, 'Preset topic about launching');
});

test('guest pill and banner render known number immediately (no … pill)', async () => {
  const env = loadContent({
    storage: { jevexa_guest_content_tries_used: JSON.stringify({ count: 1, startedAt: Date.now() }) },
    fetch: () => new Promise(() => {}) // server sync never resolves
  });
  assert.equal(env.pillVal.textContent, '2');
  assert.equal(env.banner.hidden, false);
  assert.match(env.doc.getElementById('contentGuestText').textContent, /2 of 3/);
});

test('guest local lock never outlives server window (expiry + server reset clears it)', async () => {
  const env = loadContent({
    storage: { jevexa_guest_content_tries_used: JSON.stringify({ count: 3, startedAt: Date.now() - 1000, expiresAt: Date.now() - 1 }) },
    fetch: async (url) => url === '/api/guest/status'
      ? jsonRes({ content: { triesUsed: 0 } })
      : jsonRes({ content: 'Fresh window copy.', triesUsed: 1 })
  });
  await flush();
  assert.match(env.doc.getElementById('contentGuestText').textContent, /3 of 3/);
  assert.equal(env.store.has('jevexa_guest_content_tries_used'), false, 'server reset drops local lock');
  env.topic.value = 'After reset';
  await env.submit();
  assert.equal(env.output.textContent, 'Fresh window copy.');
});

test('length help discloses signed-in and guest caps incl. guest Long 750', async () => {
  const env = loadContent({ fetch: guestOk() });
  await flush();
  env.length.value = 'long';
  env.length.dispatchEvent({ type: 'change' });
  const help = env.doc.getElementById('contentLengthHelp');
  assert.match(help.textContent, /1200 tokens signed in/);
  assert.match(help.textContent, /750 tokens in guest preview/);
});

test('guest truncation flag shows honest notice with guest Long cap fallback', async () => {
  const env = loadContent({ fetch: guestOk({ truncated: true }) });
  await flush();
  env.topic.value = 'Long please';
  env.length.value = 'long';
  await env.submit();
  const notice = env.doc.getElementById('contentTruncationNotice');
  assert.ok(notice);
  assert.match(notice.textContent, /cut off at the 750-token output limit/);
  assert.match(env.status.textContent, /cut off/);
});

test('.md download is real markdown; .txt is cleaned display text', async () => {
  const env = loadContent({ fetch: guestOk() });
  await flush();
  env.topic.value = 'Download me';
  await env.submit();
  env.downloadMd.dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.blobs.at(-1).parts[0], '# Title\n\n**Bold** launch copy with [link](https://example.com).');
  env.download.dispatchEvent({ type: 'click' });
  await flush();
  assert.match(env.blobs.at(-1).parts[0], /^Title\n\nBold launch copy with link \(https:\/\/example\.com\)\./);
});

test('history: clear disabled when empty, dialog semantics, focus trap/return, labelled delete', async () => {
  const env = loadContent({ fetch: guestOk() });
  await flush();
  assert.equal(env.clear.disabled, true, 'clear disabled when empty');
  env.topic.value = 'History topic';
  await env.submit();
  assert.equal(env.clear.disabled, false, 'clear re-enabled with items');
  env.historyBtn.focus();
  env.historyBtn.dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.drawer.getAttribute('role'), 'dialog');
  assert.equal(env.drawer.getAttribute('aria-modal'), 'true');
  assert.match(env.drawer.getAttribute('aria-label'), /Content History/);
  assert.equal(env.doc.activeElement, env.close, 'focus moves into drawer');
  const del = env.list.querySelector('.delete-content-history-btn');
  assert.match(del.getAttribute('aria-label'), /Delete history item: History topic/);
  // Tab trap: focus last focusable, Tab wraps to first.
  const focusables = env.drawer.querySelectorAll('button:not([disabled])');
  focusables.at(-1).focus();
  let prevented = false;
  env.drawer.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(env.doc.activeElement, focusables[0]);
  env.doc.listeners.keydown.forEach(fn => fn({ key: 'Escape' }));
  assert.equal(env.drawer.hidden, true);
  assert.equal(env.doc.activeElement, env.historyBtn, 'focus returns to History button');
});

const signedSession = { user: { id: 'user-1' }, access_token: 'tok' };

test('signed-in success: 105s timeout, settlement credits, truncation limit from server', async () => {
  const env = loadContent({
    session: signedSession,
    fetch: async () => jsonRes({
      content: 'Signed copy.', credits_used: 2, remaining_credits: 98,
      truncated: true, outputTokenLimit: 1200
    })
  });
  await flush();
  env.topic.value = 'Signed topic';
  env.length.value = 'long';
  await env.submit();
  assert.ok(env.timers.some(t => t.delay === 105000), 'signed client timeout 105s > server 90s');
  assert.match(env.status.textContent, /Used credit: 2/);
  assert.match(env.doc.getElementById('contentTruncationNotice').textContent, /1200-token/);
});

test('signed-in HTTP error: previous result preserved, contextual Retry reuses requestId', async () => {
  let attempt = 0;
  const env = loadContent({
    session: signedSession,
    fetch: async () => {
      attempt++;
      if (attempt === 1) return jsonRes({ content: 'First result.', credits_used: 1, remaining_credits: 99 });
      if (attempt === 2) return jsonRes({ error: 'Provider unavailable.' }, false, 500);
      return jsonRes({ content: 'Second result.', credits_used: 1, remaining_credits: 98 });
    }
  });
  await flush();
  env.topic.value = 'First topic';
  await env.submit();
  assert.equal(env.output.textContent, 'First result.');
  env.topic.value = 'Second topic';
  await env.submit();
  assert.equal(env.output.textContent, 'First result.', 'failed regeneration keeps previous result');
  assert.equal(env.copy.disabled, false);
  assert.match(env.status.textContent, /Provider unavailable/);
  const retry = env.doc.getElementById('contentRetryAction');
  assert.match(retry.textContent, /Second topic/);
  retry.querySelector('button').dispatchEvent({ type: 'click' });
  await flush();
  const bodies = env.fetches.filter(f => f.url === '/api/content').map(f => JSON.parse(f.init.body));
  assert.equal(bodies[1].requestId, bodies[2].requestId, 'HTTP retry reuses requestId');
  assert.notEqual(bodies[0].requestId, bodies[1].requestId);
  assert.equal(env.output.textContent, 'Second result.');
});

test('signed-in timeout preserves previous result and brief; retry same requestId', async () => {
  let attempt = 0;
  const env = loadContent({
    session: signedSession,
    fetch: (url, init) => {
      // Timeout retry passes the reconciliation gate first (money
      // safety): server reports the reservation released, then the
      // same requestId is resent.
      if (url === '/api/credits/reconcile') return Promise.resolve(jsonRes({ status: 'released' }));
      attempt++;
      if (attempt === 1) return Promise.resolve(jsonRes({ content: 'Kept result.', credits_used: 1, remaining_credits: 99 }));
      if (attempt === 2) {
        return new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      return Promise.resolve(jsonRes({ content: 'After retry.', credits_used: 1, remaining_credits: 98 }));
    }
  });
  await flush();
  env.topic.value = 'Keep me';
  await env.submit();
  env.topic.value = 'Slow signed topic';
  env.form.dispatchEvent({ type: 'submit' });
  await flush();
  assert.match(env.output.textContent, /Kept result\./, 'previous result visible during regeneration');
  env.fireTimers(105000);
  await flush();
  assert.equal(env.output.textContent, 'Kept result.');
  assert.match(env.status.textContent, /timed out/);
  assert.match(env.status.textContent, /previous result is kept/);
  env.doc.getElementById('contentRetryAction').querySelector('button').dispatchEvent({ type: 'click' });
  await flush();
  const bodies = env.fetches.filter(f => f.url === '/api/content').map(f => JSON.parse(f.init.body));
  assert.equal(bodies.length, 3, JSON.stringify(env.fetches.map(f=>f.url)) + ' status=' + env.status.textContent);
  assert.equal(bodies[1].requestId, bodies[2].requestId);
  assert.equal(env.output.textContent, 'After retry.');
});

test('credits-used is settlement-only: no balance-delta inference', async () => {
  const env = loadContent({
    session: signedSession,
    fetch: async () => jsonRes({ content: 'Unverified copy.', remaining_credits: 90 })
  });
  await flush();
  env.credits.textContent = '100';
  env.topic.value = 'No settlement fields';
  await env.submit();
  assert.match(env.status.textContent, /could not be verified/);
  assert.doesNotMatch(env.status.textContent, /Used credit: 10/, 'balance delta 100-90 must not be presented as used');
  assert.ok(env.doc.getElementById('contentRetryAction'), 'retry offered');
});

test('editing the brief after failure makes retry a new requestId', async () => {
  let attempt = 0;
  const env = loadContent({
    fetch: async (url) => {
      if (url === '/api/guest/status') return jsonRes({ content: { triesUsed: 0 } });
      attempt++;
      if (attempt === 1) return jsonRes({ error: 'Boom.' }, false, 500);
      return jsonRes({ content: 'Edited copy.', triesUsed: 1 });
    }
  });
  await flush();
  env.topic.value = 'Original topic';
  await env.submit();
  assert.ok(env.doc.getElementById('contentRetryAction'));
  env.topic.value = 'Edited topic';
  await env.submit();
  const bodies = env.fetches.filter(f => f.url === '/api/guest/content').map(f => JSON.parse(f.init.body));
  assert.notEqual(bodies[0].requestId, bodies[1].requestId);
  assert.equal(env.output.textContent, 'Edited copy.');
});
