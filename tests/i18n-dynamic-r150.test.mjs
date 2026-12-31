// r150: chatbot + content dynamic-string i18n coverage.
// - Extracts UI strings from the index.html content section, thinking
//   picker, content.js t('...') calls and known credits.js chrome, and
//   fails if any is missing from any locale dictionary.
// - Behaviourally proves i18n.js translates in-message chrome
//   (Thinking/Copy/credits-used/sources) without translating user/AI
//   message bodies, source titles or code.
// - Pins exact owner Thinking subtitles and Turnstile blank-widget
//   recovery / silent-prewarm contract.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { ACTIVE_THINKING } from "../platform-config.mjs";

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");
const LOCALES = ["roman_urdu", "urdu", "hindi", "es", "fr", "de", "ar"];
const LOCALE_FILES = {
  roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js", hindi: "i18n-hindi.js",
  es: "i18n-es.js", fr: "i18n-fr.js", de: "i18n-de.js", ar: "i18n-ar.js"
};

async function loadDicts() {
  const dicts = {};
  for (const code of LOCALES) {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(await read(LOCALE_FILES[code]), sandbox);
    dicts[code] = sandbox.window.JEVEXA_I18N_LOCALES[code];
    assert.ok(dicts[code], `${code} dictionary missing`);
  }
  return dicts;
}

function assertInAllDicts(dicts, keys, label) {
  const missing = [];
  for (const key of keys) {
    for (const code of LOCALES) {
      if (!(key in dicts[code])) missing.push(`${code}: ${JSON.stringify(key)}`);
    }
  }
  assert.deepEqual(missing, [], `${label} missing dictionary keys:\n${missing.join("\n")}`);
}

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const isUiString = (s) => /[A-Za-z]/.test(s) && !/^\d+\s*\/\s*\d+$/.test(s)
  && !/^\d+ of \d+$/.test(s);

test("r150 dictionaries: parity preserved after dynamic-string additions", async () => {
  const dicts = await loadDicts();
  const base = Object.keys(dicts.roman_urdu).sort();
  assert.ok(base.length >= 1479, `expected >=1479 keys after r150, got ${base.length}`);
  for (const code of LOCALES) {
    assert.deepEqual(Object.keys(dicts[code]).sort(), base, `${code} key set differs`);
    for (const [k, v] of Object.entries(dicts[code])) {
      assert.equal(typeof v, "string", `${code} ${k} not a string`);
      assert.ok(v.trim().length > 0, `${code} ${k} empty`);
      // Numbers in a source key (prices/credits/limits) survive verbatim.
      for (const n of k.match(/\d[\d,]*\.?\d*/g) || []) {
        assert.ok(v.includes(n), `${code}: number ${n} altered in "${k}" -> "${v}"`);
      }
    }
  }
});

test("r150 thinking subtitles: exact owner spec in config, HTML and dictionaries", async () => {
  const expected = [
    ["instant", "Instant", "Ultra-Fast Responses"],
    ["low", "Low", "Efficient Reasoning"],
    ["medium", "Medium", "Balanced Performance"],
    ["high", "High", "Advanced Reasoning"],
    ["maximum", "Extended", "Longest Reasoning"]
  ];
  assert.deepEqual(
    ACTIVE_THINKING.map(t => [t.id, t.label, t.subtitle]), expected,
    "platform-config ACTIVE_THINKING must carry exact owner subtitles");
  const html = await read("index.html");
  const credits = await read("credits.js");
  const content = await read("content.js");
  for (const [, label, sub] of expected) {
    assert.ok(html.includes(`<span class="chat-option-sub">${sub}</span>`),
      `picker subtitle missing: ${label} — ${sub}`);
    assert.ok(html.includes(`${label} — ${sub}`), `combined label missing: ${label} — ${sub}`);
  }
  // The different wording seen live must exist nowhere in source.
  for (const stale of ["Fastest, no thinking", "Quick thinking", "Balanced thinking",
    "Deeper reasoning", "Maximum thinking"]) {
    assert.ok(!html.includes(stale) && !credits.includes(stale) && !content.includes(stale),
      `stale thinking wording present: ${stale}`);
  }
  const dicts = await loadDicts();
  assertInAllDicts(dicts, expected.flatMap(([, label, sub]) => [sub, `${label} — ${sub}`]),
    "thinking subtitles");
});

test("r150 extraction: content section strings all in dictionaries", async () => {
  const html = await read("index.html");
  const start = html.indexOf('id="contentWorkspace"');
  const end = html.indexOf('id="crmWorkspace"');
  assert.ok(start > 0 && end > start, "content workspace section not found");
  const section = html.slice(start, end);
  const strings = new Set();
  for (const m of section.matchAll(/>([^<]+)</g)) {
    const t = decode(m[1].replace(/\s+/g, " ").trim());
    if (t && isUiString(t)) strings.add(t);
  }
  for (const m of section.matchAll(/(?:placeholder|aria-label|title|data-empty-text)="([^"]+)"/g)) {
    const t = decode(m[1].trim());
    if (t && isUiString(t)) strings.add(t);
  }
  assert.ok(strings.size >= 40, `extraction too small: ${strings.size}`);
  assertInAllDicts(await loadDicts(), [...strings], "content section");
  // Empty-state text is attribute-driven so i18n can translate it.
  assert.match(html, /id="contentOutput"[^>]*data-empty-text="Your generated content will appear here\."/);
  const css = await read("styles.css");
  assert.match(css, /#contentOutput:empty::before\s*\{[^}]*content:\s*attr\(data-empty-text/);
  // Clear History starts disabled (nothing saved yet on first paint).
  assert.match(html, /id="contentClearHistoryBtn"[^>]*\bdisabled\b/);
});

test("r150 extraction: content.js t() strings and known dynamic keys", async () => {
  const content = await read("content.js");
  const extracted = new Set();
  for (const m of content.matchAll(/\bt\('((?:[^'\\]|\\.)*)'\)/g)) {
    extracted.add(m[1].replace(/\\'/g, "'"));
  }
  assert.ok(extracted.size >= 10, `content t() extraction too small: ${extracted.size}`);
  const credits = await read("credits.js");
  for (const m of credits.matchAll(/\b(?:chatT|tDesc)\('((?:[^'\\]|\\.)*)'/g)) {
    extracted.add(m[1].replace(/\\'/g, "'"));
  }
  const knownDynamic = [
    // Content processing / guest / history / presets / options
    "Short social post", "Workspace memo & reply draft", "SaaS Launch",
    "Client Onboarding", "Product Digest", "Feature Announcement",
    "Content History", "Clear History", "Retry Generation", "Close content history",
    "0 saved items", "{count} saved item", "{count} saved items",
    "No saved content generations yet.", "Restore", "Untitled",
    "Analyzing context & tone...", "Synthesizing & generating...",
    "Preparing your content...", "Generating your content...",
    "Your generated content will appear here.", "Copied!",
    "Free guest preview: {remaining} of {total} tries remaining · Sign up for 100 free credits",
    "All {total} free guest tries used · Tries reset after 24 hours, or sign up free for 100 welcome credits",
    "Describe the product, audience, key points, or idea.",
    "Enter a topic or brief of up to 1,000 characters. Do not include sensitive information.",
    // Chatbot in-message chrome (credits.js)
    "Thinking...", "Thinking…", "Sources", "{count} credits used", "{count} credit used",
    "Copy", "Retry", "Regenerate", "Regenerate · {count} credits",
    "Copy response", "Copy message", "Copy code", "Retry failed prompt",
    "Regenerate response", "Read aloud", "Web sources", "Web Grounded",
    "✓ Verified · sources below", "⚠ No live sources — may be outdated",
    "✕ Error — not verified", "Cancelled", "Failed", "Not sent",
    // Turnstile dialog
    "Complete the check to continue.",
    "Please complete the security check below to continue. Your request is kept.",
    "Loading security check…"
  ];
  assertInAllDicts(await loadDicts(), [...extracted, ...knownDynamic], "dynamic strings");
});

// --- Minimal fake DOM for behavioural i18n applyTo proof ---
class FakeText {
  constructor(value, parent) { this.nodeType = 3; this.nodeValue = value; this.parentElement = parent; }
}
class FakeEl {
  constructor(tag, cls = "", parent = null) {
    this.nodeType = 1; this.tagName = tag.toUpperCase();
    this.classes = new Set(cls.split(/\s+/).filter(Boolean));
    this.children = []; this.parentElement = parent; this.attrs = {};
  }
  append(child) { child.parentElement = this; this.children.push(child); return child; }
  text(value) { const t = new FakeText(value, this); this.children.push(t); return t; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  matchesOne(sel) {
    if (sel.startsWith(".")) return this.classes.has(sel.slice(1));
    if (sel.startsWith("[")) return sel.slice(1, -1) in this.attrs;
    return this.tagName === sel.toUpperCase();
  }
  closest(selector) {
    let el = this;
    while (el) {
      if (selector.split(",").some(s => el.matchesOne(s.trim()))) return el;
      el = el.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const wanted = selector.split(",").map(s => s.trim().replace(/^\[|\]$/g, ""));
    const out = [];
    const walk = (el) => {
      for (const c of el.children) {
        if (c.nodeType !== 1) continue;
        if (wanted.some(a => a in c.attrs)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

test("r150 behaviour: chat chrome translates, message bodies never do", async () => {
  const dicts = await loadDicts();
  const body = new FakeEl("body");
  const messages = body.append(new FakeEl("div", "chat-messages"));
  // AI message: body (protected) + chrome (translates)
  const content = messages.append(new FakeEl("div", "msg-content"));
  const msgBody = content.append(new FakeEl("div", "msg-body"));
  const aiText = msgBody.text("Copy"); // AI literally wrote "Copy"
  const codeBlock = msgBody.append(new FakeEl("div", "chat-code-block"));
  const codeCopyBtn = codeBlock.append(new FakeEl("button", "chat-code-copy"));
  codeCopyBtn.setAttribute("aria-label", "Copy code");
  const codeCopyText = codeCopyBtn.text("Copy");
  const code = codeBlock.append(new FakeEl("code"));
  const codeText = code.text("Retry");
  const used = content.append(new FakeEl("small", "chat-used-credits"));
  const usedText = used.text("0.1 credits used");
  const sources = content.append(new FakeEl("div", "chat-sources-strip"));
  const sourcesLabel = sources.append(new FakeEl("span", "chat-sources-label"));
  const sourcesText = sourcesLabel.text(" Sources");
  const pill = sources.append(new FakeEl("a", "chat-source-pill"));
  pill.setAttribute("title", "Copy — example.com");
  const pillText = pill.text("1. Copy");
  const actions = messages.append(new FakeEl("div", "chat-message-actions"));
  const copyBtn = actions.append(new FakeEl("button", "chat-action-btn"));
  copyBtn.setAttribute("aria-label", "Copy response");
  const copyText = copyBtn.text("Copy");
  const live = messages.append(new FakeEl("span", "live-status-text"));
  const liveText = live.text("Thinking...");
  const output = body.append(new FakeEl("pre"));
  output.setAttribute("data-empty-text", "Your generated content will appear here.");
  output.setAttribute("aria-label", "Generated content output");

  const sandbox = {
    console, setTimeout, clearTimeout, Promise, Set, WeakMap, Map,
    navigator: { languages: ["en"], language: "en" },
    localStorage: { getItem: () => null, setItem: () => {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    document: {
      currentScript: { src: "https://jevexaai.com/assets/js/i18n.min.js?v=r150" },
      documentElement: new FakeEl("html"),
      body,
      getElementById: () => null,
      createElement: (tag) => new FakeEl(tag),
      head: { appendChild: (script) => {
        sandbox.window.JEVEXA_I18N_LOCALES = { roman_urdu: dicts.roman_urdu };
        script.onload && script.onload();
      } },
      createTreeWalker: (root, _what, filter) => {
        const nodes = [];
        const walk = (el) => {
          for (const c of el.children) {
            if (c.nodeType === 3) {
              if (filter.acceptNode(c) === 1) nodes.push(c);
            } else walk(c);
          }
        };
        walk(root);
        let i = 0;
        return { nextNode: () => (i < nodes.length ? nodes[i++] : null),
                 get currentNode() { return nodes[i - 1]; } };
      }
    }
  };
  sandbox.window = { dispatchEvent: () => true, addEventListener: () => {} };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(await read("i18n.js"), sandbox);
  const i18n = sandbox.window.JEVEXA_I18N;
  assert.ok(i18n, "i18n engine did not initialise");
  const res = await i18n.setLanguage("roman_urdu");
  assert.equal(res.ok, true);
  const dict = dicts.roman_urdu;
  // Chrome translated
  assert.equal(copyText.nodeValue, dict["Copy"]);
  assert.equal(copyBtn.getAttribute("aria-label"), dict["Copy response"]);
  assert.equal(codeCopyText.nodeValue, dict["Copy"]);
  assert.equal(codeCopyBtn.getAttribute("aria-label"), dict["Copy code"]);
  assert.equal(usedText.nodeValue, dict["{count} credits used"].replace("{count}", "0.1"));
  assert.equal(sourcesText.nodeValue.trim(), dict["Sources"]);
  assert.equal(liveText.nodeValue, dict["Thinking..."]);
  assert.equal(output.getAttribute("data-empty-text"),
    dict["Your generated content will appear here."]);
  // User/AI content, code and source titles untouched
  assert.equal(aiText.nodeValue, "Copy");
  assert.equal(codeText.nodeValue, "Retry");
  assert.equal(pillText.nodeValue, "1. Copy");
  assert.equal(pill.getAttribute("title"), "Copy — example.com");
  // Skip selector no longer excludes the whole message list
  assert.ok(!i18n.skipSelector.includes(".chat-messages"));
  assert.ok(i18n.skipSelector.includes(".msg-body"));
});

test("r150 turnstile: blank-widget recovery + silent/explicit contract", async () => {
  const src = await read("turnstile.js");
  assert.match(src, /TURNSTILE_BLANK_WIDGET_MS = 5000/);
  assert.match(src, /turnstileWidgetPainted/);
  assert.match(src, /blank-widget-recreate/);
  assert.match(src, /scheduleBlankWatchdog\(\)/);
  // Blank visible widget is destroyed and re-created, bounded, then
  // fails as a render error into the fresh-script recovery cycle.
  assert.match(src, /escalateToVisible\?\.\(\)/);
  assert.match(src, /'blank-widget', 'render'/);
  // Silent attempt never opens a dialog/escalates (QA-N06).
  assert.match(src, /explicit = true/);
  assert.match(src, /if \(!explicit\)/);
  // Widget error/expiry invalidates cached prewarm token (no stale reuse).
  assert.match(src, /onWidgetError = \(widgetCode\) => \{\s*\/\/ r150[^\n]*\n\s*\/\/[^\n]*\n\s*clearPrewarmToken\(\)/);
  // Token still required: no bypass path introduced.
  assert.doesNotMatch(src, /return ['"]bypass|skipTurnstile|turnstileBypass/);
});
