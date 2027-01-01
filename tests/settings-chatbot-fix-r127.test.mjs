import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const css = read("chat-flagship.css");
const credits = read("credits.js");
const index = read("index.html");
const config = read("platform-config.mjs");

// r127 (1) light model-menu titles near-white live at r126 re-check:
// final layer must win incl. locked/selected + text-fill/opacity.
test("r127: light menu titles final contrast layer", () => {
  assert.match(css, /r127 light model-menu titles/);
  assert.match(css, /\[data-chat-theme="light"\] :is\(#chatTierOptions,#chatThinkingOptions\) \.chat-select-option\.is-locked \.chat-option-title/);
  assert.match(css, /-webkit-text-fill-color:#171717!important;opacity:1!important/);
  assert.match(css, /\[data-chat-theme="system"\] :is\(#chatTierOptions,#chatThinkingOptions\) \.chat-select-option \.chat-option-title\{color:#171717!important/);
  // Dark pins unchanged.
  assert.match(css, /#chatTierOptions \.chat-option-title\{[^}]*color:#f2f2f2!important/);
});

// r127 (2) Roman Urdu Settings tabs were English values; new General
// pane labels localized x7 with parity; sidebar follows language
// change immediately (no reload lag in either direction).
test("r127: settings tabs/labels localized, sidebar immediate", () => {
  const files = {
    roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js",
    hindi: "i18n-hindi.js", es: "i18n-es.js", fr: "i18n-fr.js",
    de: "i18n-de.js", ar: "i18n-ar.js"
  };
  const tabKeys = ["General", "Language", "Chat Settings", "Voice",
    "Notifications", "Accessibility", "Cancel",
    "Personalization & Memory", "Customize & Instructions",
    "Tone & Behavior", "Appearance & Controls", "Privacy & Data",
    "General Preferences", "Default Engine for New Chats",
    "Available engines depend on your plan.",
    "Reasoning for this and future chats",
    "Show suggested prompt starters on empty chats"];
  for (const [code, file] of Object.entries(files)) {
    const sandbox = { window: {} };
    vm.runInNewContext(read(file), sandbox);
    const dict = sandbox.window.JEVEXA_I18N_LOCALES[code];
    assert.equal(Object.keys(dict).length, 1949, `${code} count`);
    for (const key of tabKeys) {
      assert.ok(key in dict, `${code} missing ${key}`);
      // Spanish "General" is genuinely identical; all else translated.
      if (!((code === "es" && key === "General")
        || (code === "fr" && key === "Notifications"))) {
        assert.notEqual(dict[key], key, `${code} untranslated ${key}`);
      }
    }
  }
  assert.match(credits, /jevexa-language-changed/);
  assert.match(credits, /__jevexaLanguageSidebarBound/);
});

// r127 (3) copy truth: owner Thinking subtitles/gates, Web Search
// quotas +2, image 12/45 coming soon, engines 1.0/2.5/5.0/8.0.
// Wrong live-report strings banned from source surfaces.
test("r127: thinking/search/image/engine copy truth", () => {
  for (const s of ["Instant", "Ultra-Fast Responses", "Low",
    "Efficient Reasoning", "Medium", "Balanced Performance", "High",
    "Advanced Reasoning", "Extended", "Longest Reasoning"]) {
    assert.ok(config.includes(s) && index.includes(s), s);
  }
  assert.match(config, /id: "medium"[^}]*minPlan: "lite"/);
  assert.match(config, /id: "high"[^}]*minPlan: "pro"/);
  assert.match(config, /id: "maximum"[^}]*minPlan: "ultra"/);
  assert.ok(index.includes("Pro 15/day · Max 50/day · Ultra 150/day"));
  assert.ok(index.includes("+2 credits per search query"));
  assert.ok(index.includes("Standard 12 credits Lite+ · Quality 45 Pro+ · coming soon"));
  for (const s of ["Jevexa Fast (1.0x)", "Jevexa Smart (2.5x)",
    "Jevexa Deep (5.0x)", "Jevexa Expert (8.0x)"]) {
    assert.ok(index.includes(s), s);
  }
  for (const bad of ["Extra High", "Fast answers for everyday questions",
    "15/mo Lite", "50/mo Pro", "150/mo Ultra", "12/mo Lite",
    "45/mo Pro", "Jevexa Lite (2.5x)"]) {
    assert.ok(!index.includes(bad) && !credits.includes(bad)
      && !config.includes(bad), `banned: ${bad}`);
  }
});
