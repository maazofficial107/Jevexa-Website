/* JEVEXA universal multilingual engine (r107).
   Central language registry + source-string dictionaries (English UI string
   is the key, gettext style) + lazy per-locale loading + RTL/LTR + Intl
   formatting + missing-key counting. Zero dependencies.
   Adding a language = one registry entry + one i18n-<code>.js dictionary
   file registering window.JEVEXA_I18N_LOCALES[code]. A language is only
   offered in the UI once its dictionary exists and is tested.
   User-generated content is never translated: chat messages, history
   titles, code, form values and [data-i18n-skip] subtrees are excluded. */
(function () {
  "use strict";
  if (window.JEVEXA_I18N) return;

  var REGISTRY = {
    auto: { label: "Auto — match my language", native: "Auto", dir: "ltr", htmlLang: "en", intl: "en-US", file: null },
    en: { label: "English", native: "English", dir: "ltr", htmlLang: "en", intl: "en-US", file: null },
    roman_urdu: { label: "Roman Urdu", native: "Roman Urdu", dir: "ltr", htmlLang: "ur-Latn", intl: "en-PK", file: "i18n-roman-urdu" },
    urdu: { label: "Urdu", native: "اردو", dir: "rtl", htmlLang: "ur", intl: "ur-PK", file: "i18n-urdu", font: "Noto+Nastaliq+Urdu:wght@400;600" },
    hindi: { label: "Hindi", native: "हिन्दी", dir: "ltr", htmlLang: "hi", intl: "hi-IN", file: "i18n-hindi", font: "Noto+Sans+Devanagari:wght@400;600" },
    es: { label: "Spanish", native: "Español", dir: "ltr", htmlLang: "es", intl: "es-ES", file: "i18n-es" },
    fr: { label: "French", native: "Français", dir: "ltr", htmlLang: "fr", intl: "fr-FR", file: "i18n-fr" },
    de: { label: "German", native: "Deutsch", dir: "ltr", htmlLang: "de", intl: "de-DE", file: "i18n-de" },
    ar: { label: "Arabic", native: "العربية", dir: "rtl", htmlLang: "ar", intl: "ar-EG", file: "i18n-ar", font: "Noto+Naskh+Arabic:wght@400;600" }
  };
  var STORAGE_KEY = "jevexa_language";
  var SKIP_SELECTOR = "script,style,code,pre,textarea,[contenteditable],[data-i18n-skip],[data-user-content]," +
    ".chat-messages,.support-ai-messages,.msg-content,.chat-history-list,.chat-code-block";
  var ATTRS = ["placeholder", "aria-label", "title"];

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
    return "r118-20261229";
  })();

  function normalize(code) {
    var val = String(code || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (val === "english") val = "en";
    if (val === "ur") val = "urdu";
    if (val === "hi") val = "hindi";
    if (val === "spanish") val = "es";
    if (val === "french") val = "fr";
    if (val === "german") val = "de";
    if (val === "arabic") val = "ar";
    if (val === "romanurdu" || val === "hinglish") val = "roman_urdu";
    return Object.prototype.hasOwnProperty.call(REGISTRY, val) ? val : null;
  }

  function resolveAuto() {
    var langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"]);
    for (var i = 0; i < langs.length; i++) {
      var tag = String(langs[i] || "").toLowerCase();
      if (tag.indexOf("ur") === 0) return "urdu";
      if (tag.indexOf("hi") === 0) return "hindi";
      if (tag.indexOf("ar") === 0) return "ar";
      if (tag.indexOf("es") === 0) return "es";
      if (tag.indexOf("fr") === 0) return "fr";
      if (tag.indexOf("de") === 0) return "de";
      if (tag.indexOf("en") === 0) return "en";
    }
    return "en";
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
    return !el || (el.closest && el.closest(SKIP_SELECTOR));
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
      var els = root.querySelectorAll ? root.querySelectorAll("[placeholder],[aria-label],[title]") : [];
      els.forEach(function (el) {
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

  function ensureFont(meta) {
    if (!meta.font) return;
    var id = "jevexa-i18n-font-" + meta.htmlLang;
    if (document.getElementById(id)) return;
    var link = document.createElement("link");
    link.id = id;
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=" + meta.font + "&display=swap";
    document.head.appendChild(link);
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
    var resolved = normalized === "auto" ? resolveAuto() : normalized;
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
      // Honest fallback: stay on previous language, report failure, never
      // fake success. Boot restore (persist:false) keeps the stored
      // preference so a later online retry/account sync can still apply it.
      if (opts.persist !== false) {
        preference = previousPreference;
        try {
          if (previousStored) localStorage.setItem(STORAGE_KEY, previousStored);
          else localStorage.removeItem(STORAGE_KEY);
        } catch (e) { /* private mode */ }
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
    normalize: normalize,
    setLanguage: setLanguage,
    getPreference: function () { return preference; },
    getLanguage: function () { return active; },
    getDirection: function () { return REGISTRY[active].dir; },
    t: t,
    applyTo: applyTo,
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
    if (!saved) {
      // r118 migration: guests whose choice only reached the legacy
      // write-only jevexa_language_guest key get it adopted.
      var legacyGuest = localStorage.getItem("jevexa_language_guest");
      if (legacyGuest && normalize(legacyGuest)) {
        saved = normalize(legacyGuest);
        localStorage.setItem(STORAGE_KEY, saved);
      }
    }
  } catch (e) { /* ignore */ }
  setLanguage(saved || "auto", { persist: false });
})();
