import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");

test("r168: landscape guest line centred, plus subtitles balanced", () => {
  assert.match(css, /r168 flagship polish/);
  assert.match(css, /orientation:landscape[^}]*\.chat-signin-prompt\{justify-content:center/);
  assert.match(css, /\.chat-plus-sub\{text-wrap:balance\}/);
});
