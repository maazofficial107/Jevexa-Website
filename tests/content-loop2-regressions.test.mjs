// Content Loop 2 regressions — behavioural tests for the four confirmed
// live defects on /tools/content-generator:
//  1. empty-topic validation duplicated (inline + status) and stale
//  2. preset overwrite confirm unavailable (shared confirm needs the
//     chatbot modal, absent on the tool page) -> self-contained dialog,
//     Yes applies preset preserving Length, No keeps the brief
//  3. Generate button balloons on FIRST generation attempt
//  4. Retry prompt flush/clipped at the output panel's left edge
// Same minimal fake-DOM harness style as content-frontend-r150.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const contentCode = await readFile(new URL('../content.js', import.meta.url), 'utf8');
const stylesCss = await readFile(new URL('../styles.css', import.meta.url), 'utf8');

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
  chip.dataset = { topic: 'Preset topic about launching', type: 'blog', tone: 'professional', length: 'medium' };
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


/* ---------------- Loop 2 tests ---------------- */

test('1: empty topic shows ONE inline validation, nothing below guest bar, clears on valid input', async () => {
  const env = loadContent({ fetch: guestOk() });
  await flush();
  env.topic.value = '   ';
  await env.submit();
  const err = env.doc.getElementById('contentTopicError');
  assert.ok(err, 'inline error exists');
  assert.equal(err.textContent, 'Please enter a topic or brief before generating content.');
  assert.equal(err.style.display, 'block');
  assert.equal(env.status.textContent, '', 'status below guest-preview bar must not duplicate the message');
  const occurrences = env.form.textContent.split('Please enter a topic or brief').length - 1;
  assert.equal(occurrences, 1, 'exactly one copy in the whole form');
  assert.equal(env.fetches.filter(f => f.url === '/api/guest/content').length, 0, 'no fetch / no try burned');
  // Valid text clears the single message (no stale copy anywhere).
  env.topic.value = 'A real brief';
  env.topic.dispatchEvent({ type: 'input' });
  assert.equal(err.textContent, '');
  assert.equal(err.style.display, 'none');
  assert.equal(env.status.textContent, '');
  assert.equal(env.topic.getAttribute('aria-invalid'), null);
  // Re-submit empty after a stale status copy was planted: still single.
  env.status.textContent = 'Please enter a topic or brief before generating content.';
  env.topic.value = '';
  await env.submit();
  assert.equal(env.status.textContent, '', 'stale status copy removed on re-validation');
  assert.equal(env.form.textContent.split('Please enter a topic or brief').length - 1, 1);
});

test('2: preset confirm dialog works without shared JEVEXA_CONFIRM; No keeps brief, Yes applies preserving Length', async () => {
  let sharedConfirmCalls = 0;
  const env = loadContent({
    fetch: guestOk(),
    // Simulate the live tool page: shared confirm exists but cancels
    // (its chatbot modal is unavailable). Content must not rely on it.
    confirm: async () => { sharedConfirmCalls++; return false; }
  });
  await flush();
  env.topic.value = 'My existing brief';
  env.length.value = 'short';
  env.chip.dispatchEvent({ type: 'click' });
  await flush();
  const dialog = env.doc.getElementById('contentConfirmDialog');
  assert.ok(dialog, 'self-contained dialog appears');
  assert.equal(dialog.getAttribute('role'), 'alertdialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.match(dialog.textContent, /Replace your brief\?/);
  assert.match(dialog.textContent, /SaaS Launch/);
  assert.equal(sharedConfirmCalls, 0, 'broken shared confirm not used');
  assert.equal(env.doc.activeElement, env.doc.getElementById('contentConfirmYes'), 'focus moves into dialog');
  // No: brief + Length unchanged, dialog gone, focus back on chip.
  env.doc.getElementById('contentConfirmCancel').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.doc.getElementById('contentConfirmDialog'), null, 'dialog removed after No');
  assert.equal(env.topic.value, 'My existing brief');
  assert.equal(env.length.value, 'short');
  assert.match(env.status.textContent, /Preset not applied — your brief is unchanged\./);
  assert.equal(env.doc.activeElement, env.chip, 'focus returns to preset chip');
  // Yes: preset topic applied, Length Short preserved (preset is Medium).
  env.chip.dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(env.doc.getElementById('contentConfirmDialog'), 'dialog appears again');
  env.doc.getElementById('contentConfirmYes').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.topic.value, 'Preset topic about launching');
  assert.equal(env.length.value, 'short', 'user Length preserved, preset length not applied');
  assert.equal(env.doc.getElementById('contentConfirmDialog'), null);
  assert.match(env.status.textContent, /Loaded preset: “SaaS Launch”\. Ready to generate\./);
});

test('2b: Escape cancels preset confirm; clean form and length-only change apply without dialog', async () => {
  const env = loadContent({ fetch: guestOk() }); // no JEVEXA_CONFIRM at all
  await flush();
  env.topic.value = 'Keep me';
  env.length.value = 'short';
  env.chip.dispatchEvent({ type: 'click' });
  await flush();
  const overlay = env.doc.getElementById('contentConfirmOverlay');
  assert.ok(overlay);
  overlay.dispatchEvent({ type: 'keydown', key: 'Escape' });
  await flush();
  assert.equal(env.topic.value, 'Keep me', 'Escape = No');
  assert.equal(env.doc.getElementById('contentConfirmDialog'), null);

  const clean = loadContent({ fetch: guestOk() });
  await flush();
  clean.length.value = 'short'; // length-only: preserved, nothing at risk
  clean.chip.dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(clean.doc.getElementById('contentConfirmDialog'), null, 'no dialog when brief untouched');
  assert.equal(clean.topic.value, 'Preset topic about launching');
  assert.equal(clean.length.value, 'short');
});

test('2c: Clear History uses the same working dialog (danger starts on Cancel)', async () => {
  const env = loadContent({
    fetch: guestOk(),
    storage: { jevexa_content_history: JSON.stringify([{ id: 'h1', topic: 'Old', type: 'blog', tone: 'professional', length: 'short', content: 'Old copy', creditsUsed: 0, timestamp: Date.now() }]) }
  });
  await flush();
  assert.equal(env.clear.disabled, false);
  env.clear.dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(env.doc.getElementById('contentConfirmDialog'), 'clear-history dialog appears');
  assert.equal(env.doc.activeElement, env.doc.getElementById('contentConfirmCancel'), 'destructive confirm starts on Cancel');
  env.doc.getElementById('contentConfirmCancel').dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(env.store.has('jevexa_content_history'), 'Cancel keeps history');
  env.clear.dispatchEvent({ type: 'click' });
  await flush();
  env.doc.getElementById('contentConfirmYes').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(env.store.has('jevexa_content_history'), false, 'Yes clears history');
  assert.equal(env.clear.disabled, true, 'Clear History disabled when empty (PASS preserved)');
});

test('3: Generate box pinned (width/height/min/max/flex) during FIRST generation incl. skeleton; label change cannot resize', async () => {
  let release;
  let during = null;
  const env = loadContent({
    fetch: (url) => {
      if (url === '/api/guest/status') return Promise.resolve(jsonRes({ content: { triesUsed: 0 } }));
      during = { ...env.generate.style, disabled: env.generate.disabled, skeleton: Boolean(env.output.querySelector('.content-processing-container')) };
      return new Promise(r => { release = () => r(jsonRes({ content: 'First copy.', triesUsed: 1 })); });
    }
  });
  await flush();
  env.generate.offsetHeight = 44;
  env.generate.offsetWidth = 212;
  env.topic.value = 'First attempt brief';
  env.form.dispatchEvent({ type: 'submit' });
  await flush();
  assert.ok(during, 'fetch reached');
  assert.equal(during.skeleton, true, 'first attempt inserts skeleton (the balloon trigger)');
  assert.equal(during.disabled, true);
  assert.equal(during.flex, '0 0 auto');
  assert.equal(during.flexGrow, '0');
  assert.equal(during.flexShrink, '0');
  assert.equal(during.height, '44px');
  assert.equal(during.minHeight, '44px');
  assert.equal(during.maxHeight, '44px');
  assert.equal(during.width, '212px');
  assert.equal(during.minWidth, '212px');
  assert.equal(during.maxWidth, '212px');
  assert.equal(during.whiteSpace, 'nowrap');
  // A longer loading label must not resize the pinned box.
  env.generate.children[0].textContent = 'Generating your content, please wait…';
  assert.equal(env.generate.style.height, '44px');
  assert.equal(env.generate.style.width, '212px');
  release();
  await flush();
  assert.equal(env.output.textContent, 'First copy.');
  assert.equal(env.generate.style.height, '', 'pin released after completion');
  assert.equal(env.generate.style.width, '');
  assert.equal(env.generate.disabled, false);
});

test('3b: already-ballooned captured height is clamped to design height, never locked huge', async () => {
  let during = null;
  const env = loadContent({
    fetch: (url) => {
      if (url === '/api/guest/status') return Promise.resolve(jsonRes({ content: { triesUsed: 0 } }));
      during = { ...env.generate.style };
      return Promise.resolve(jsonRes({ content: 'Copy.', triesUsed: 1 }));
    }
  });
  await flush();
  env.generate.offsetHeight = 320; // stretched first-attempt box
  env.generate.offsetWidth = 212;
  env.topic.value = 'Brief';
  await env.submit();
  assert.equal(during.height, '48px', 'clamped to 48px design height');
  assert.equal(during.minHeight, '48px');
  assert.equal(during.maxHeight, '48px');
});

test('3c: CSS fixes Generate height/min/max + flex none in all states incl. aria-busy loading', () => {
  const base = stylesCss.match(/#contentGenerate\s*\{([^}]*)\}/);
  assert.ok(base, '#contentGenerate rule exists in bundle source styles.css');
  assert.match(base[1], /height:\s*48px/);
  assert.match(base[1], /min-height:\s*48px/);
  assert.match(base[1], /max-height:\s*48px/);
  assert.match(base[1], /flex:\s*0 0 auto/);
  assert.match(base[1], /flex-shrink:\s*0/);
  assert.match(base[1], /white-space:\s*nowrap/);
  const busy = stylesCss.match(/#contentForm\[aria-busy="true"\]\s*#contentGenerate\s*\{([^}]*)\}/);
  assert.ok(busy, 'loading-state rule exists');
  assert.match(busy[1], /max-height:\s*48px/);
  assert.match(busy[1], /flex:\s*0 0 auto/);
});

test('4: Retry prompt is inset from output panel left edge (inline + CSS padding)', async () => {
  const env = loadContent({
    fetch: guestOk(),
    turnstile: async () => { throw new Error('Security check cancelled.'); }
  });
  await flush();
  env.topic.value = 'Retry me please';
  await env.submit();
  const retry = env.doc.getElementById('contentRetryAction');
  assert.ok(retry, 'contextual Retry shown (PASS preserved)');
  assert.match(retry.textContent, /Retry generation for “Retry me please”/);
  assert.match(retry.style.cssText, /padding:4px 16px/, '16px inline inset matches output text padding');
  assert.match(retry.style.cssText, /box-sizing:border-box/);
  const context = retry.querySelector('.content-retry-context');
  assert.match(context.style.cssText, /min-width:0/);
  assert.match(context.style.cssText, /overflow-wrap:anywhere/);
  const rule = stylesCss.match(/\.content-retry-action\s*\{([^}]*)\}/);
  assert.ok(rule, '.content-retry-action rule in bundle source');
  assert.match(rule[1], /padding:\s*4px 16px/);
  assert.match(rule[1], /box-sizing:\s*border-box/);
});
