import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const credits = readFileSync(new URL("../credits.js", import.meta.url), "utf8");
test("r169: opaque mobile header bar, no overlap", () => {
  assert.match(css, /r169 GPT-parity/);
  assert.match(css, /\.chatbot-header\{position:relative;z-index:35/);
  assert.match(css, /background:#0a0a0a!important/);
});
test("r169: disclaimer not hidden by browser chrome", () => {
  assert.match(credits, /kb > Math\.max\(120, baselineH \* 0\.22\)/);
  assert.match(css, /orientation:portrait\) and \(max-height:500px\)\{\s*#chatbotWindow \.chat-disclaimer\{display:block!important\}/);
});
test("r169: one meta line, guest note, icon actions, new chat", () => {
  assert.match(credits, /isGuestMeta/);
  assert.match(credits, /chat-new-top-btn/);
  assert.match(css, /\.chat-message-actions button span\{display:none!important\}/);
  assert.match(css, /\.chat-msg-timestamp\{display:none!important\}/);
});

import { calculateUsageCredits } from "../credit-policy.mjs";
test("r169 credits: missing provider usage never free", () => {
  const u = calculateUsageCredits({ tier: "ultra", inputText: "hi", outputText: "hello", fallbackTokens: 20000 });
  assert.ok(u.credits >= 100, String(u.credits));
  const p = calculateUsageCredits({ tier: "lite", promptTokens: 5000, completionTokens: null, outputText: "x".repeat(400) });
  assert.ok(p.totalTokens >= 5100);
  assert.equal(calculateUsageCredits({ tier: "lite", executed: false, fallbackTokens: 20000 }).credits, 0);
});
