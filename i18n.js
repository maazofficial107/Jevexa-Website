/* JEVEXA universal multilingual engine (r107).
   Central language registry + source-string dictionaries (English UI string
   is the key, gettext style) + lazy per-locale loading + RTL/LTR + Intl
   formatting + missing-key counting. Zero dependencies.
   Adding a language = one registry entry + one i18n-<code>.js dictionary
   file registering window.JEVEXA_I18N_LOCALES[code]. A language is only
   offered in the UI once its dictionary exists and is tested.
   User-generated content is never translated: chat message bodies
   (.msg-body), history titles, code, form values and [data-i18n-skip]
   subtrees are excluded; in-message chrome (Thinking/Copy/Retry/
   credits-used/sources) translates via CHROME_SELECTOR (r150). */
(function () {
  "use strict";
  if (window.JEVEXA_I18N) return;

  // r179: this registry is the single source of truth for supported UI
  // languages. Selectors elsewhere (profile/settings/chat/outreach)
  // must derive their options from JEVEXA_I18N.languages() /
  // selectorOptions() instead of hardcoding their own lists; adding a
  // language = one entry here + one dictionary file, nothing else.
  // Fields: label (selector text), native, dir, htmlLang, intl locale,
  // dictionary file, optional font, browserPrefixes (BCP 47 prefixes
  // for Auto resolution, longest match wins), aliases (normalize()).
  var REGISTRY = {
    auto: { label: "Auto — match my language", native: "Auto", dir: "ltr", htmlLang: "en", intl: "en-US", file: null, browserPrefixes: [], aliases: [] },
    en: { label: "English", native: "English", dir: "ltr", htmlLang: "en", intl: "en-US", file: null, browserPrefixes: ["en"], aliases: ["english"] },
    roman_urdu: { label: "Roman Urdu", native: "Roman Urdu", dir: "ltr", htmlLang: "ur-Latn", intl: "en-PK", file: "i18n-roman-urdu", browserPrefixes: ["ur-latn"], aliases: ["romanurdu", "hinglish", "ur_latn"] },
    urdu: { label: "Urdu", native: "اردو", dir: "rtl", htmlLang: "ur", intl: "ur-PK", file: "i18n-urdu", font: "Noto+Nastaliq+Urdu:wght@400;600;700", browserPrefixes: ["ur"], aliases: ["ur"] },
    hindi: { label: "Hindi", native: "हिन्दी", dir: "ltr", htmlLang: "hi", intl: "hi-IN", file: "i18n-hindi", font: "Noto+Sans+Devanagari:wght@400;600;700", browserPrefixes: ["hi"], aliases: ["hi"] },
    es: { label: "Spanish", native: "Español", dir: "ltr", htmlLang: "es", intl: "es-ES", file: "i18n-es", browserPrefixes: ["es"], aliases: ["spanish"] },
    fr: { label: "French", native: "Français", dir: "ltr", htmlLang: "fr", intl: "fr-FR", file: "i18n-fr", browserPrefixes: ["fr"], aliases: ["french"] },
    de: { label: "German", native: "Deutsch", dir: "ltr", htmlLang: "de", intl: "de-DE", file: "i18n-de", browserPrefixes: ["de"], aliases: ["german"] },
    ar: { label: "Arabic", native: "العربية", dir: "rtl", htmlLang: "ar", intl: "ar-EG", file: "i18n-ar", font: "Noto+Naskh+Arabic:wght@400;600;700", browserPrefixes: ["ar"], aliases: ["arabic"] }
  };
  var LANGUAGE_ORDER = Object.keys(REGISTRY);
  var STORAGE_KEY = "jevexa_language";
  var GUEST_KEY = "jevexa_language_guest";
  var CHOICE_AT_KEY = "jevexa_language_updated_at";
  // r150: .chat-messages/.msg-content are NOT skipped wholesale any more —
  // that left every in-message chrome string (Thinking pill, Copy/Retry/
  // Regenerate, credits-used, sources label, verified line) in English in
  // every locale. Only the actual user/AI message body (.msg-body,
  // .chat-user-text), source-link titles, timestamps and history titles
  // are protected; chrome around them translates normally. Known chrome
  // inside a protected body (code-block Copy button) is re-enabled via
  // CHROME_SELECTOR / [data-i18n-chrome]; explicit [data-i18n-skip] and
  // [data-user-content] always win over the chrome override.
  var SKIP_SELECTOR = "script,style,code,pre,textarea,[contenteditable],[data-i18n-skip],[data-user-content]," +
    ".support-ai-messages,.msg-body,.chat-user-text,.chat-source-pill,.chat-msg-timestamp," +
    ".chat-history-list,.chat-code-block";
  var HARD_SKIP_SELECTOR = "script,style,code,pre,textarea,[contenteditable],[data-i18n-skip],[data-user-content]";
  var CHROME_SELECTOR = "[data-i18n-chrome],.chat-message-actions,.chat-sources-label," +
    ".chat-used-credits,.chat-verify-indicator,.chat-web-grounded-badge,.live-status-text," +
    ".chat-send-status-pill,.studio-route,.chat-code-copy,.chat-capability-notice";
  var ATTRS = ["placeholder", "aria-label", "title", "data-empty-text"];

  var preference = "auto";      // what the user selected (auto/en/roman_urdu/...)
  var active = "en";            // resolved locale actually rendered
  var dict = null;              // active dictionary (null = English source)
  var patterns = [];            // compiled {count}-style pattern entries
  var missing = new Set();      // source strings with no translation (counted, never hidden)
  var originalText = new WeakMap();  // text node -> original English
  var lastApplied = new WeakMap();   // text node -> last value we wrote
  var originalAttr = new WeakMap();  // element -> {attr: original English}
  var applying = false;
  var observer = null;
  var loadPromises = {};
  var requestSeq = 0; // latest setLanguage call wins; older ones are superseded
  // Dictionary/RTL asset version follows this script's own ?v= (the HTML
  // asset version), so a version bump can never leave dictionaries pinned
  // to a stale immutable-cached file from a previous release (r110 fix:
  // hardcoded r109 URL + immutable cache = partial/stale language).
  var ASSET_VERSION = (function () {
    try {
      var src = (document.currentScript && document.currentScript.src) || "";
      var match = /[?&]v=([^&#]+)/.exec(src);
      if (match) return decodeURIComponent(match[1]);
    } catch (e) { /* fall through */ }
    return "r180-20270102";
  })();

  var ALIAS_MAP = {};
  LANGUAGE_ORDER.forEach(function (code) {
    (REGISTRY[code].aliases || []).forEach(function (alias) { ALIAS_MAP[alias] = code; });
  });

  function normalize(code) {
    var val = String(code || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (ALIAS_MAP[val]) val = ALIAS_MAP[val];
    return Object.prototype.hasOwnProperty.call(REGISTRY, val) ? val : null;
  }

  // Auto resolution from the registry's browserPrefixes; the longest
  // matching prefix wins so ur-Latn resolves to Roman Urdu, not Urdu.
  function resolveAuto() {
    var langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"]);
    for (var i = 0; i < langs.length; i++) {
      var tag = String(langs[i] || "").toLowerCase();
      var best = null;
      var bestLength = 0;
      LANGUAGE_ORDER.forEach(function (code) {
        (REGISTRY[code].browserPrefixes || []).forEach(function (prefix) {
          if (tag.indexOf(prefix) === 0 && prefix.length > bestLength) {
            best = code;
            bestLength = prefix.length;
          }
        });
      });
      if (best) return best;
    }
    return "en";
  }

  // Selector builders for every surface that lists languages: the
  // registry order and labels are authoritative, callers only render.
  function languages() {
    return LANGUAGE_ORDER.map(function (code) {
      var meta = REGISTRY[code];
      return {
        code: code, label: meta.label, native: meta.native,
        dir: meta.dir, htmlLang: meta.htmlLang
      };
    });
  }
  function selectorOptions() {
    return languages().map(function (entry) { return [entry.code, entry.label]; });
  }

  function compilePatterns(d) {
    patterns = [];
    if (!d) return;
    Object.keys(d).forEach(function (key) {
      if (key.indexOf("{") === -1) return;
      var names = [];
      var rx = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{(\w+)\\\}/g, function (_, name) {
        names.push(name);
        return "(.+?)";
      });
      patterns.push({ rx: new RegExp("^" + rx + "$"), names: names, value: d[key] });
    });
  }

  function translateString(source) {
    if (!dict || typeof source !== "string") return source;
    var trimmed = source.trim();
    if (!trimmed) return source;
    if (Object.prototype.hasOwnProperty.call(dict, trimmed)) {
      return source.replace(trimmed, dict[trimmed]);
    }
    for (var i = 0; i < patterns.length; i++) {
      var m = patterns[i].rx.exec(trimmed);
      if (m) {
        var out = patterns[i].value;
        patterns[i].names.forEach(function (name, idx) {
          out = out.split("{" + name + "}").join(m[idx + 1]);
        });
        return source.replace(trimmed, out);
      }
    }
    return source;
  }

  function t(source, params) {
    var out = translateString(source);
    if (dict && out === source && source && source.trim() && !Object.prototype.hasOwnProperty.call(dict, source.trim())) {
      missing.add(source.trim());
    }
    if (params) {
      Object.keys(params).forEach(function (k) { out = out.split("{" + k + "}").join(String(params[k])); });
    }
    return out;
  }

  function isSkipped(node) {
    var el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || !el.closest) return true;
    if (el.closest(HARD_SKIP_SELECTOR)) {
      // A textarea's own placeholder/aria-label/title are UI copy (r135);
      // its value text stays protected. Same for a <pre data-empty-text>
      // (content output): its attrs are UI copy, its text is generated
      // content and stays protected (text nodes never equal the element).
      return !(el === node && (el.tagName === "TEXTAREA"
        || (el.getAttribute && el.getAttribute("data-empty-text") != null)));
    }
    if (el.closest(CHROME_SELECTOR)) return false;
    return Boolean(el.closest(SKIP_SELECTOR));
  }

  function applyTo(root) {
    if (!root) return;
    applying = true;
    try {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: function (node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          return isSkipped(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        }
      });
      var nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(function (node) {
        // If app code swapped the text since our last write (e.g. pricing
        // monthly/annual toggle), the new value is the new English source.
        if (!originalText.has(node) || (lastApplied.has(node) && node.nodeValue !== lastApplied.get(node))) {
          originalText.set(node, node.nodeValue);
        }
        var original = originalText.get(node);
        var next = dict ? translateString(original) : original;
        if (node.nodeValue !== next) node.nodeValue = next;
        lastApplied.set(node, node.nodeValue);
      });
      var els = root.querySelectorAll ? root.querySelectorAll("[placeholder],[aria-label],[title],[data-empty-text]") : [];
      els.forEach(function (el) {
        // r135: a textarea's own placeholder/aria-label/title are UI copy,
        // not user content — the skip list protects its text value, but
        // self-skip left the composer aria/placeholder English forever.
        // r150: isSkipped() also re-enables known chat chrome attrs
        // (Copy/Retry aria-labels) inside the message list.
        if (isSkipped(el)) return;
        var stored = originalAttr.get(el) || {};
        ATTRS.forEach(function (attr) {
          var current = el.getAttribute(attr);
          if (current == null) return;
          var appliedKey = attr + "__applied";
          if (!(attr in stored) || (appliedKey in stored && current !== stored[appliedKey])) stored[attr] = current;
          var next = dict ? translateString(stored[attr]) : stored[attr];
          if (current !== next) el.setAttribute(attr, next);
          stored[appliedKey] = el.getAttribute(attr);
        });
        originalAttr.set(el, stored);
      });
    } finally {
      applying = false;
    }
  }

  function ensureRtlCss(meta) {
    if (meta.dir !== "rtl" && meta.htmlLang !== "hi") return;
    if (document.getElementById("jevexa-i18n-rtl-css")) return;
    var link = document.createElement("link");
    link.id = "jevexa-i18n-rtl-css";
    link.rel = "stylesheet";
    link.href = "/assets/i18n-rtl.min.css?v=" + encodeURIComponent(ASSET_VERSION);
    document.head.appendChild(link);
  }

  // QA-C02 (r132): kick the actual font faces (400/600/700) with a native
  // sample string so bold native-script UI does not flash/fall back while
  // the stylesheet loads. Runs parallel to dictionary load + render.
  function loadFontFaces(meta) {
    if (!meta.font || !document.fonts || !document.fonts.load) return;
    var family = meta.font.split(":")[0].replace(/\+/g, " ");
    var sample = meta.native || "Aa";
    ["400", "600", "700"].forEach(function (weight) {
      try {
        var p = document.fonts.load(weight + ' 16px "' + family + '"', sample);
        if (p && p.catch) p.catch(function () { /* stylesheet retry covers it */ });
      } catch (e) { /* Font Loading API unavailable: stylesheet still applies */ }
    });
  }

  // Font links already requested, by htmlLang. Tracked here (not only
  // via getElementById) so parallel ensureFont calls from setLanguage
  // + render can never append duplicate stylesheet links, and font
  // loading can never trigger a dictionary reload.
  var fontLinks = {};
  function ensureFont(meta, attempt) {
    // Font loading is an enhancement: it must never throw into
    // setLanguage/boot (a throw here broke guest-language boot
    // adoption, R119-B3) or block the dictionary load.
    try {
      if (!meta.font) return;
      var id = "jevexa-i18n-font-" + meta.htmlLang;
      if (fontLinks[meta.htmlLang]
          || (document.getElementById && document.getElementById(id))) {
        loadFontFaces(meta);
        return;
      }
      var link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = "https://fonts.googleapis.com/css2?family=" + meta.font + "&display=swap";
      link.onload = function () { loadFontFaces(meta); };
      link.onerror = function () {
        // Remove the failed link so it cannot block a retry forever, then
        // retry exactly once (CSP-compatible googleapis/gstatic only).
        delete fontLinks[meta.htmlLang];
        if (link.parentNode) link.parentNode.removeChild(link);
        else if (link.remove) link.remove();
        if (!attempt) ensureFont(meta, 1);
      };
      fontLinks[meta.htmlLang] = link;
      document.head.appendChild(link);
      loadFontFaces(meta);
    } catch (e) { /* dictionary/render proceed without the webfont */ }
  }

  function validDictionary(d) {
    return Boolean(d && typeof d === "object" && Object.keys(d).length > 0);
  }

  // One load attempt. A bad response can be immutable-cached for a year
  // (/assets/js/*), so the retry uses a cache-busting URL. Any failure
  // clears the cached promise: previously an onload-without-dictionary
  // rejection was cached forever and every retry instantly re-failed
  // (r110 root cause of the false "language could not load" toast).
  function loadDictionaryAttempt(code, attempt) {
    var meta = REGISTRY[code];
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      var bust = attempt > 0 ? "&retry=" + attempt + "-" + Date.now() : "";
      script.src = "/assets/js/" + meta.file + ".min.js?v=" + encodeURIComponent(ASSET_VERSION) + bust;
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("Dictionary timed out for " + code));
      }, 12000);
      function cleanup() {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        if (script.parentNode) script.parentNode.removeChild(script);
        else if (script.remove) script.remove();
      }
      script.onload = function () {
        if (settled) return;
        settled = true;
        var d = window.JEVEXA_I18N_LOCALES && window.JEVEXA_I18N_LOCALES[code];
        cleanup();
        if (validDictionary(d)) resolve(d);
        else reject(new Error("Dictionary missing for " + code));
      };
      script.onerror = function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("Dictionary failed to load for " + code));
      };
      document.head.appendChild(script);
    });
  }

  function loadDictionary(code) {
    var meta = REGISTRY[code];
    if (!meta.file) return Promise.resolve(null);
    var existing = window.JEVEXA_I18N_LOCALES && window.JEVEXA_I18N_LOCALES[code];
    if (validDictionary(existing)) return Promise.resolve(existing);
    if (loadPromises[code]) return loadPromises[code];
    loadPromises[code] = loadDictionaryAttempt(code, 0)
      .catch(function () { return loadDictionaryAttempt(code, 1); })
      .then(function (d) {
        if (!validDictionary(d)) throw new Error("Dictionary missing for " + code);
        return d;
      })
      .catch(function (err) {
        delete loadPromises[code]; // never cache a failure; retry stays possible
        throw err;
      });
    return loadPromises[code];
  }

  function render() {
    var meta = REGISTRY[active];
    document.documentElement.lang = meta.htmlLang;
    document.documentElement.dir = meta.dir;
    document.documentElement.setAttribute("data-jevexa-language", active);
    ensureFont(meta);
    ensureRtlCss(meta);
    if (document.body) applyTo(document.body);
  }

  function startObserver() {
    if (observer || !document.body || typeof MutationObserver === "undefined") return;
    var queued = false;
    observer = new MutationObserver(function () {
      if (applying || queued || !dict) return;
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        if (document.body) applyTo(document.body);
      });
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function setLanguage(code, options) {
    var opts = options || {};
    var normalized = normalize(code);
    if (!normalized) return Promise.resolve({ ok: false, error: "Unsupported language", preference: preference, active: active });
    var seq = ++requestSeq;
    var previousPreference = preference;
    var previousActive = active;
    var previousDict = dict;
    preference = normalized;
    // r118: persist the choice synchronously. Previously storage was
    // written only after the lazy dictionary loaded, so a reload (or a
    // dictionary failure) silently lost the guest's language. On load
    // failure below we roll storage back if this request is still current.
    var previousStored = null;
    try { previousStored = localStorage.getItem(STORAGE_KEY); } catch (e) { /* private mode */ }
    if (opts.persist !== false) {
      try { localStorage.setItem(STORAGE_KEY, normalized); } catch (e) { /* private mode */ }
    }
    // r122: an explicit user choice is timestamped and mirrored to the
    // guest/device key synchronously, whoever is signed in. Reload-time
    // account-metadata restore compares against this timestamp and can
    // never clobber a newer explicit choice back to stale Auto (the
    // live cloud-profile failure: stored Roman Urdu, displayed Auto).
    if (opts.userChoice) {
      try {
        localStorage.setItem(GUEST_KEY, normalized);
        localStorage.setItem(CHOICE_AT_KEY, String(Date.now()));
      } catch (e) { /* private mode */ }
    }
    var resolved = normalized === "auto" ? resolveAuto() : normalized;
    // QA-C02 (r132): start the native-script font in parallel with the
    // dictionary load, not after it (render() re-calls ensureFont, which
    // is idempotent), so text is not painted in a fallback face first.
    ensureFont(REGISTRY[resolved]);
    return loadDictionary(resolved).then(function (d) {
      if (seq !== requestSeq) {
        // A newer choice superseded this one while loading: do not apply
        // out of order, and do not report a false failure to the caller.
        return { ok: true, superseded: true, preference: preference, active: active };
      }
      try {
        active = resolved;
        dict = d;
        compilePatterns(d);
        render();
      } catch (renderError) {
        // Roll back fully: a half-applied language with a failure toast
        // (owner screenshot r110) must never be the end state.
        active = previousActive;
        dict = previousDict;
        compilePatterns(previousDict);
        try { render(); } catch (e) { /* previous render already in place */ }
        throw renderError;
      }
      startObserver();
      // Persist only after the language really loaded and rendered, so a
      // failed load never leaves storage claiming a language that is not
      // active (which also blocked the account-sync retry).
      if (opts.persist !== false) {
        try { localStorage.setItem(STORAGE_KEY, normalized); } catch (e) { /* private mode */ }
      }
      window.dispatchEvent(new CustomEvent("jevexa-language-changed", {
        detail: { preference: preference, language: active, dir: REGISTRY[active].dir }
      }));
      return { ok: true, preference: preference, active: active };
    }).catch(function (err) {
      if (seq !== requestSeq) {
        return { ok: true, superseded: true, preference: preference, active: active };
      }
      // r119: keep the user's persisted choice even if the dictionary
      // failed to load this time. Rolling storage/preference back made
      // a guest's Roman Urdu/Urdu selection silently revert to Auto on
      // reload despite a success toast. The rendered language stays on
      // the previous dictionary until a retry/boot load succeeds, and
      // the failure is reported honestly to the caller.
      if (opts.persist !== false) {
        try { localStorage.setItem(STORAGE_KEY, normalized); } catch (e) { /* private mode */ }
      }
      return { ok: false, error: String(err && err.message || err), preference: preference, active: active };
    });
  }

  function intlLocale() {
    // Latin digits everywhere so credit/price numbers stay exact and readable.
    return REGISTRY[active].intl + "-u-nu-latn";
  }

  window.JEVEXA_I18N = {
    registry: REGISTRY,
    languages: languages,
    selectorOptions: selectorOptions,
    normalize: normalize,
    setLanguage: setLanguage,
    getPreference: function () { return preference; },
    getChoiceUpdatedAt: function () {
      try { return Number(localStorage.getItem(CHOICE_AT_KEY)) || 0; } catch (e) { return 0; }
    },
    getLanguage: function () { return active; },
    getDirection: function () { return REGISTRY[active].dir; },
    t: t,
    applyTo: applyTo,
    // r150: exposed so dynamic renderers/tests can mark chrome safely
    // ([data-i18n-chrome]) and verify user/AI bodies stay untranslated.
    skipSelector: SKIP_SELECTOR,
    chromeSelector: CHROME_SELECTOR,
    missingKeys: missing,
    coverage: function () {
      return { language: active, keys: dict ? Object.keys(dict).length : 0, missing: missing.size };
    },
    formatNumber: function (n) { return new Intl.NumberFormat(intlLocale()).format(n); },
    formatDate: function (d) { return new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(d); },
    formatCurrency: function (n, currency) {
      return new Intl.NumberFormat(intlLocale(), { style: "currency", currency: currency || "USD" }).format(n);
    }
  };

  // Boot: restore persisted preference before app scripts render dynamic UI.
  var saved = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
    // r119: adopt the guest key when the main key is missing OR holds
    // stale "auto" while the guest key holds a real choice. An explicit
    // Auto choice in chat writes BOTH keys to auto, so a non-auto guest
    // key can only be a newer guest choice the main key failed to keep
    // (dictionary-failure rollback / sign-out writing auto).
    var legacyGuest = localStorage.getItem(GUEST_KEY);
    var legacyNorm = legacyGuest ? normalize(legacyGuest) : null;
    // r126: an explicit choice is timestamped and writes BOTH keys, so
    // guest="auto" with a choice timestamp means explicit Auto was the
    // last user choice; a non-auto main key beside it can only be a
    // later non-choice write (account-metadata restore). The boot
    // mirror previously overwrote the guest key with that stale main
    // value, resurrecting a language the user had explicitly cleared.
    var choiceAt = Number(localStorage.getItem(CHOICE_AT_KEY)) || 0;
    if (legacyNorm && choiceAt > 0 && normalize(saved) !== legacyNorm) {
      // Diverged keys with a choice timestamp: guest holds the last
      // explicit choice, main was overwritten non-explicitly. Trust
      // guest (explicit Auto clears; explicit Roman Urdu/Urdu stays).
      saved = legacyNorm;
      localStorage.setItem(STORAGE_KEY, saved);
    } else if (legacyNorm && (!saved || (normalize(saved) === "auto" && legacyNorm !== "auto"))) {
      saved = legacyNorm;
      localStorage.setItem(STORAGE_KEY, saved);
    } else if (saved && normalize(saved) && normalize(saved) !== "auto"
        && legacyNorm !== normalize(saved) && choiceAt === 0) {
      // Stored vs displayed consistency: a non-auto main preference is
      // an explicit device choice; mirror it so sign-out restore and
      // guest surfaces can never resurrect a stale Auto guest key.
      localStorage.setItem(GUEST_KEY, normalize(saved));
    }
  } catch (e) { /* ignore */ }
  // A-10: hreflang alternates point at ?lang=<code>; an explicit lang
  // parameter is a language choice, so it wins over the stored preference
  // and persists like a manual selection.
  var langParam = null;
  try { langParam = normalize(new URLSearchParams(location.search).get("lang")); } catch (e) { /* ignore */ }
  if (langParam) setLanguage(langParam, { persist: true });
  else setLanguage(saved || "auto", { persist: false });
})();
