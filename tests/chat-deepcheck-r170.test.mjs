import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const credits = readFileSync(new URL("../credits.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("r170: desktop header band reserved, bubble never in header zone", () => {
  assert.match(css, /r170 deep-check/);
  assert.match(css, /\.chat-main::before\{content:""!important;display:block!important;position:absolute;inset:0 0 auto 0;height:60px/);
  assert.match(css, /\.chat-messages\{padding-top:84px;scroll-padding-top:84px/);
});

test("r170: one column, icon-only actions everywhere, one-line meta", () => {
  assert.match(css, /\.chat-messages>\.message\{width:100%;max-width:var\(--jv-col\)/);
  assert.match(css, /\.chat-message-actions button span\{display:none!important\}/);
  assert.match(css, /\.studio-route\{display:block;white-space:nowrap;overflow:hidden/);
  assert.match(css, /\.chat-msg-timestamp\{display:none!important\}/);
});

test("r170: guest info deduplicated, counts from one source", () => {
  assert.doesNotMatch(credits, /Guest preview \(0 credits\)/);
  assert.match(credits, /free \$\{rem === 1 \? 'try' : 'tries'\} left/);
  assert.doesNotMatch(index, /Free preview · Sign in/);
  assert.match(credits, /Regenerate · 1 guest try/);
});

test("r170: GPT compose icon for New Chat with label", () => {
  assert.match(credits, /M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7/);
  assert.match(credits, /newBtn\.setAttribute\('aria-label', 'New chat'\)/);
  assert.match(credits, /newBtn\.title = 'New chat'/);
  assert.match(index, /fa-pen-to-square/);
});

test("r170: deterministic greeting, no stock line, language pools", () => {
  assert.match(worker, /function pureGreetingReply/);
  assert.match(worker, /welcome to Jevexa/);
  assert.match(worker, /Wa-Alaikum-Assalam\$\{named\}! Jevexa mein khush amdeed/);
  assert.doesNotMatch(worker, /never the stock line 'Hello! How can I help you today\?'/);
  assert.match(worker, /pureGreetingFor\(parsed, requestId\)/);
});

import { generationRange } from "../credit-policy.mjs";
test("r170 credits: quote high covers worst-case search settle", () => {
  const base = { tier: "lite", thinkingLevel: "instant", inputTokens: 1000, webSearch: true, groundingTokens: 2000, queries: 1 };
  const typical = generationRange(base);
  const worst = generationRange({ ...base, maxQueries: 3, maxGroundingTokens: 6000 });
  assert.equal(worst.low, typical.low);
  assert.ok(worst.high >= typical.high + 4, `${worst.high} vs ${typical.high}`);
  const noSearch = generationRange({ tier: "lite", inputTokens: 1000 });
  assert.ok(noSearch.high > noSearch.low);
});
