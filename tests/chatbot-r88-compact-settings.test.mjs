import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const css = fs.readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const r88 = css.slice(css.indexOf("r88 compact composer"));
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");

test("r88 composer compact, engine label not truncated", () => {
  assert.match(r88, /\.chat-composer-dock\{padding:8px 10px 6px/);
  assert.match(r88, /textarea\{min-height:30px/);
  assert.match(r88, /\.chat-tier-controls\{min-height:38px/);
  assert.match(r88, /\.chat-select-trigger\{max-width:none;white-space:nowrap\}/);
  assert.ok(html.includes('id="chatTierValue" data-compact="Core 1.0x">Core 1.0x<'));
  assert.ok(html.includes('data-label="Core 1.0x"'));
  assert.ok(html.includes('<span class="chat-option-title">Jevexa Core (1.0x)</span>'));
});

test("r88 settings flat neutral, opens on General, nav labels visible", () => {
  assert.match(r88, /\.chat-custom-dialog\{background:#212121!important/);
  assert.match(r88, /\.chat-custom-nav\{background:#171717!important/);
  assert.match(r88, /grid-template-columns:244px/);
  assert.match(r88, /\.chat-plan-pill\{background:#2f2f2f!important/);
  assert.match(r88, /\.chat-memory-progress-bar\{background:#ececec!important/);
  assert.match(r88, /\.chat-custom-save-btn\{background:#ececec!important;color:#171717!important/);
  assert.match(r88, /\.chat-custom-footer\{background:#212121!important/);
  assert.doesNotMatch(r88, /linear-gradient|radial-gradient|#7c6cff|navy|purple/i);
  assert.ok(html.includes('class="chat-custom-tab active" data-tab="general"'));
  assert.ok(html.includes('class="chat-custom-pane active" id="pane-general"'));
  assert.ok(html.includes('class="chat-custom-pane" id="pane-memory" role="tabpanel" hidden'));
  assert.ok(credits.includes(`modal.querySelector('.chat-custom-tab[data-tab="general"]')?.click();`));
});
