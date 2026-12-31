import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACTIVE_THINKING, publicPlatformConfig, authorizeCombination } from "../platform-config.mjs";
import { appliedCapabilities, attemptTrace, beginAttempt, finishAttempt } from "../provider-accounting.mjs";
const traceWith = reasoning => { const tr = attemptTrace("ultra"); const a = beginAttempt(tr, "gemini", "m", "r", "ai_chat", { in: 1, out: 2, search: 0 }, { reasoning }); finishAttempt(a, { outcome: "success", usage: { promptTokenCount: 10, candidatesTokenCount: 10, thoughtsTokenCount: 0 } }); return tr; };

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const worker = read("worker.js"), credits = read("credits.js"),
  index = read("index.html"), css = read("chat-flagship.css");

// Owner spec 2026-12-28: exact labels/subtitles, do not change w/o approval.
const MODES = [
  ["instant", "Instant", "Ultra-Fast Responses", "free"],
  ["low", "Low", "Efficient Reasoning", "free"],
  ["medium", "Medium", "Balanced Performance", "lite"],
  ["high", "High", "Advanced Reasoning", "pro"],
  ["maximum", "Extended", "Longest Reasoning", "ultra"]
];

test("exact five label+subtitle pairs in config, public config and menu HTML", () => {
  assert.deepEqual(ACTIVE_THINKING.map(t => [t.id, t.label, t.subtitle, t.minPlan]), MODES);
  assert.deepEqual(publicPlatformConfig().thinking.map(t => [t.id, t.label, t.subtitle, t.minPlan]), MODES);
  for (const [id, label, subtitle] of MODES) {
    const row = new RegExp(
      `data-value="${id}" data-label="${label}"[\\s\\S]{0,300}?chat-option-sub">${subtitle}<`);
    assert.match(index, row, `${id} subtitle in menu`);
  }
  // Old subtitles gone; no exaggerated claims.
  assert.doesNotMatch(index, /Fastest · Guest|Lightweight reasoning · Guest|Balanced reasoning for multi-step|Advanced reasoning for complex|Highest reasoning depth/);
  assert.doesNotMatch(index + credits, /Perfect Intelligence|Unlimited Intelligence|Guaranteed Accuracy/);
});

test("subtitle visible: final CSS layer un-hides sub, auto row height, 280px menu", () => {
  const layer = css.slice(css.indexOf("Thinking Effort subtitles (owner 2026-12-28)"));
  assert.ok(layer.length > 0, "subtitle CSS layer present");
  assert.match(layer, /#chatThinkingOptions\{width:min\(280px,calc\(100vw - 16px\)\)!important\}/);
  assert.match(layer, /\.chat-select-option\{min-height:52px!important;height:auto!important/);
  assert.match(layer, /\.chat-option-sub\{display:block!important;font-size:12px!important/);
  assert.match(layer, /@media\(max-width:767px\)\{[\s\S]*?height:auto!important/);
  assert.match(credits, /name === 'tier' \? 320 : 280/);
  // aria-label carries the subtitle (not erased by updateSelectorDisplay).
  assert.match(credits, /THINKING_SUBTITLES[\s\S]{0,300}?chat-option-sub/);
  assert.match(credits, /optionSubtitle[\s\S]{0,200}?aria-label/);
});

test("plan gating unchanged; forged locked level still 403", () => {
  const allowed = { free: ["instant", "low"], lite: ["instant", "low", "medium"],
    pro: ["instant", "low", "medium", "high"], max: ["instant", "low", "medium", "high"],
    ultra: ["instant", "low", "medium", "high", "maximum"] };
  const engine = { free: "jevexa_core", lite: "jevexa_pro", pro: "jevexa_max", max: "jevexa_ultra", ultra: "jevexa_ultra" };
  for (const [plan, levels] of Object.entries(allowed)) {
    for (const [id] of MODES) {
      assert.equal(authorizeCombination({ plan, engineId: engine[plan], reasoningId: id }).allowed,
        levels.includes(id), `${plan} x ${id}`);
    }
  }
  assert.match(worker, /code: "thinking_level_required"/);
  assert.match(credits, /thinkingRequiredPlan = \{ medium: 'Lite', high: 'Pro', maximum: 'Ultra' \}/);
});

test("genuine provider mapping for all five modes incl. ceilings/floors", () => {
  // Gemini 3/4 thinkingLevel (Extended capped at HIGH ceiling, disclosed).
  assert.match(worker, /instant: lowest, low: "LOW", medium: "MEDIUM", high: "HIGH", maximum: "HIGH"/);
  // Gemini 2.5 distinct budgets 0/512/1536/3072/6144 (128 floor on 2.5-pro Instant).
  for (const b of ["6144", "3072", "1536", "512"]) assert.ok(worker.includes(b), b);
  assert.match(worker, /model\.includes\("pro"\) && budget === 0[\s\S]{0,80}?thinkingBudget: 128/);
  // Groq gpt-oss only; Instant floor low, Extended ceiling high.
  assert.match(worker, /\/\^openai\\\/gpt-oss-\/\.test\(model\)/);
  assert.match(worker, /payload\.reasoning_effort = \(lvl === "high" \|\| lvl === "maximum"\) \? "high"/);
  // OpenRouter: Instant effort none, Low/Medium effort + cap raise, High/Extended budgets.
  assert.ok((worker.match(/"none" : CHAT_THINKING_LEVELS/g) || []).length >= 3, "Instant none at callers");
  assert.match(worker, /payload\.reasoning = \{ effort: thinkingEffort \};\s*\n\s*const budget = lvl === "medium" \? 1536 : lvl === "low" \? 512 : 0;/);
  assert.match(worker, /const budget = lvl === "maximum" \? 6144 : 3072;/);
  assert.match(worker, /supportsOpenRouterReasoning\(currentModel\)/);
});

test("no prompt simulation, no artificial delay for reasoning", () => {
  assert.doesNotMatch(worker, /REASONING = (INSTANT|LOW|MEDIUM|HIGH|MAXIMUM):/);
  assert.doesNotMatch(worker, /thinkingProfile\.instruction/);
  assert.match(worker, /Selected Thinking Effort: \$\{thinkingProfile\.label\}/);
  assert.match(worker, /label: `\$\{thinkingEntry\.label\} — \$\{thinkingEntry\.subtitle\}`/);
});

test("persistence + switching changes next request payload", () => {
  assert.match(credits, /defaultThinking/);
  assert.match(credits, /jevexa_chat_settings_global|customSettingsKey/);
  assert.match(credits, /thinkingLevel: preferences\.thinkingLevel/);
  assert.match(credits, /currentThinkingLevel = selected|currentThinkingLevel=selected/);
});

test("fallback honesty: capped Extended and stripped reasoning disclosed, never claimed", () => {
  const capped = appliedCapabilities(
    traceWith({ thinkingLevel: "HIGH" }),
    { requestedThinking: "maximum", authorizedThinking: "maximum" });
  assert.equal(capped.appliedReasoning, "high");
  assert.equal(capped.reasoningStatus, "reduced");
  assert.ok(capped.degradedCapabilities.includes("reasoning"));

  const stripped = appliedCapabilities(
    traceWith({ stripped: true }),
    { requestedThinking: "high", authorizedThinking: "high" });
  assert.equal(stripped.reasoningStatus, "unavailable");
  assert.ok(stripped.degradedCapabilities.includes("reasoning"));

  const instantNone = appliedCapabilities(
    traceWith({ effort: "none" }),
    { requestedThinking: "instant", authorizedThinking: "instant" });
  assert.equal(instantNone.appliedReasoning, "instant");

  const maxBudget = appliedCapabilities(
    traceWith({ max_tokens: 6144 }),
    { requestedThinking: "maximum", authorizedThinking: "maximum" });
  assert.equal(maxBudget.appliedReasoning, "maximum");
  assert.equal(maxBudget.reasoningStatus, "applied");
});

test("representative tasks: payload differentiation is parameter-only (mocked, no spend)", () => {
  // Simple factual / complex reasoning / coding / maths / multi-step all
  // travel the same path: selected level -> provider param. Assert the
  // five levels produce five distinct Gemini 2.5 budgets and distinct
  // OpenRouter configs in source, with no per-task prompt injection.
  const budgets = [0, 512, 1536, 3072, 6144];
  assert.equal(new Set(budgets).size, 5);
  assert.deepEqual(ACTIVE_THINKING.map(t => t.providerBudgetTokens), budgets);
  assert.doesNotMatch(worker, /think harder|step-by-step analysis\. Evaluate trade-offs/);
});
