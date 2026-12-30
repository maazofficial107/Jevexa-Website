import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const css = read("chat-flagship.css");
const styles = read("styles.css");
const index = read("index.html");

// r128 (1) security dialog heading + cancellation banner dark-on-dark
// in Light theme (live r127 re-check): dialog is body-level with dark
// surface both themes; heading/status/button/toast/failed-pill pinned.
test("r128: security dialog + banner contrast both themes", () => {
  assert.match(css, /r128 security dialog \+ cancellation banner contrast/);
  assert.match(css, /body #securityCheckDialog h2,body #jevexaTurnstileDialog h2\{color:#f8fafc!important/);
  assert.match(css, /body #jevexaTurnstileDialog \.security-instruction/);
  assert.match(css, /body \.toast\{background:rgba\(15,19,38,\.96\)!important;color:#f8fafc!important/);
  assert.match(css, /\[data-chat-theme="light"\] \.chat-send-status-pill\.is-failed/);
  assert.match(css, /\[data-chat-theme="system"\] \.chat-send-status-pill\.is-failed/);
  assert.match(styles, /#jevexaTurnstileDialog h2 \{ font-size: 1\.2rem; color: #f8fafc; \}/);
});

// r128 (2) remaining untranslated Settings strings localized x7 parity.
test("r128: settings strings localized x7 parity 1328", () => {
  const files = {
    roman_urdu: "i18n-roman-urdu.js", urdu: "i18n-urdu.js",
    hindi: "i18n-hindi.js", es: "i18n-es.js", fr: "i18n-fr.js",
    de: "i18n-de.js", ar: "i18n-ar.js"
  };
  const keys = ["Data Controls", "✓ Saved", "Preview", "Guest preview",
    "Security check", "Auto (detect from my message)",
    "Auto (match my message)",
    "Auto (Match User Language) — Automatically mirrors your language & script",
    "Free preview: {remaining} of {total} guest tries left"];
  for (const [code, file] of Object.entries(files)) {
    const sandbox = { window: {} };
    vm.runInNewContext(read(file), sandbox);
    const dict = sandbox.window.JEVEXA_I18N_LOCALES[code];
    assert.equal(Object.keys(dict).length, 1328, `${code} count`);
    for (const key of keys) {
      assert.ok(key in dict, `${code} missing ${key}`);
      assert.notEqual(dict[key], key, `${code} untranslated ${key}`);
    }
  }
  const sandbox = { window: {} };
  vm.runInNewContext(read("i18n-roman-urdu.js"), sandbox);
  assert.notEqual(sandbox.window.JEVEXA_I18N_LOCALES.roman_urdu["Settings"], "Settings");
});

// r128 (3) copy truth in served source: engines/thinking/search/image.
test("r128: copy truth + asset r128", () => {
  assert.match(index, /Jevexa Core \(1\.0x\)/);
  assert.match(index, /Instant — Ultra-Fast Responses/);
  assert.match(index, /Maximum — Extended Reasoning · Ultra/);
  assert.match(index, /r139-20261230/);
  assert.doesNotMatch(index, /r128-20261230/);
});
