import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calculateUsageCredits, generationRange } from "../credit-policy.mjs";

const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const pricing = readFileSync(new URL("../pricing.html", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const terms = readFileSync(new URL("../terms.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");

// r183 halal/fair billing (owner-approved 2027-01-02): JEVEXA system
// instructions are never charged; only the user's message, conversation
// history, saved context and the reply count.
test("tiny reply: system prompt excluded, owner example 3.23 -> 0.10 minimum", () => {
  const usage = calculateUsageCredits({
    tier: "lite", promptTokens: 3228, completionTokens: 5, excludedPromptTokens: 3175
  });
  assert.equal(usage.billablePromptTokens, 53);
  assert.equal(usage.totalTokens, 58);
  assert.equal(usage.providerTokens, 3233);
  assert.equal(usage.credits, 0.1);
  // Same turn on Smart 2.5x.
  assert.equal(calculateUsageCredits({
    tier: "pro", promptTokens: 3228, completionTokens: 5, excludedPromptTokens: 3175
  }).credits, 0.15);
});

test("output tokens always bill in full — huge reply can never be free", () => {
  const usage = calculateUsageCredits({
    tier: "lite", promptTokens: 3200, completionTokens: 10000, excludedPromptTokens: 3175
  });
  assert.equal(usage.totalTokens, 10025);
  assert.equal(usage.credits, 10.03);
});

test("failed run charges 0 even with system exclusion; search/document add-ons exact", () => {
  assert.equal(calculateUsageCredits({
    tier: "lite", promptTokens: 3228, completionTokens: 5,
    excludedPromptTokens: 3175, executed: false
  }).credits, 0);
  // 3,500 billable prompt + 200 output = 3,700 tokens x2.5 = 9.25 + 6 search.
  assert.equal(calculateUsageCredits({
    tier: "pro", promptTokens: 5000, completionTokens: 200,
    excludedPromptTokens: 1500, searches: 1
  }).credits, 15.25);
  assert.equal(calculateUsageCredits({
    tier: "lite", promptTokens: 3400, completionTokens: 100,
    excludedPromptTokens: 3000, documents: 1
  }).credits, 1.5);
});

test("quote basis matches settlement basis (user input only, no system)", () => {
  const range = generationRange({ tier: "lite", inputTokens: 53 });
  assert.equal(range.inputCredits, 0.05);
  assert.equal(range.low, 0.1);
  const settled = calculateUsageCredits({
    tier: "lite", promptTokens: 3228, completionTokens: 5, excludedPromptTokens: 3175
  }).credits;
  assert.ok(range.low <= settled && settled <= range.high);
});

test("worker wires exclusion into chat + tools, reserve holds billable only", () => {
  assert.match(worker, /excludedPromptTokens: chatSystemFreeTokens/);
  assert.match(worker, /parsed\.billableEstimatedTokens/);
  assert.match(worker, /excludedPromptTokens: estimateTokens\(contentSystemPrompt\)/);
  assert.match(worker, /excludedPromptTokens: estimateTokens\(CRM_SCORE_SYSTEM_PROMPT\)/);
  assert.match(worker, /excludedPromptTokens: estimateTokens\(outreachSystemPrompt\)/);
  assert.match(worker, /excludedPromptTokens: estimateTokens\(OCR_SYSTEM_PROMPT\)/);
  assert.match(worker, /excludedPromptTokens: estimateTokens\(socialSystemPrompt\)/);
  assert.match(worker, /excludedPromptTokens: estimateTokens\(ANALYTICS_SYSTEM_PROMPT\)/);
  assert.match(worker, /excludedPromptTokens: estimateTokens\(WORKFLOW_AI_SYSTEM_PROMPT\)/);
  assert.match(worker, /system_tokens_free: usage\.excludedPromptTokens/);
  // Slimmed chat system prompt (was ~2,576 est. tokens).
  const start = worker.indexOf("const SYSTEM_PROMPT = `");
  const end = worker.indexOf("`;", start);
  assert.ok(end - start < 6000, `SYSTEM_PROMPT ${end - start} chars`);
  assert.match(worker, /JEVEXA system instructions are never charged/);
});

test("formula disclosed on pricing, homepage and terms", () => {
  for (const html of [pricing, index, terms]) {
    assert.match(html, /system instructions are never charged/);
    assert.match(html, /Failed runs and greetings cost 0/);
  }
  assert.doesNotMatch(pricing + index, /including system\/context tokens/);
});

test("premium model/thinking menu colours present, light + dark", () => {
  assert.match(css, /r183 premium model\/thinking menus/);
  assert.match(css, /data-value="ultra"[\s\S]{0,120}--jv-accent:#fbbf24/);
  assert.match(css, /data-value="maximum"[\s\S]{0,120}--jv-accent:#fbbf24/);
  assert.match(css, /chat-option-title::before/);
  assert.match(css, /\[data-chat-theme="light"\][\s\S]{0,200}aria-selected="true"\]\{background:color-mix/);
});
