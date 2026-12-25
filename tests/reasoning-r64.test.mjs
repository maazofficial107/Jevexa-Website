import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTIVE_THINKING, FEATURE_FLAGS, authorizeCombination,
  canonicalThinking, reserveThinkingTokens, publicPlatformConfig
} from "../platform-config.mjs";
import { temperatureForThinking } from "../model-aware.mjs";

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const worker = read("worker.js"), credits = read("credits.js"),
  index = read("index.html"), pricing = read("pricing.html");

// Approved unlocking matrix (owner 2026-12-24): Guest/Free Instant+Low,
// Lite +Medium, Pro/Max +High, Ultra +Maximum.
const MATRIX = {
  free: ["instant", "low"],
  lite: ["instant", "low", "medium"],
  pro: ["instant", "low", "medium", "high"],
  max: ["instant", "low", "medium", "high"],
  ultra: ["instant", "low", "medium", "high", "maximum"]
};
const ENGINE_FOR_PLAN = { free: "jevexa_core", lite: "jevexa_pro", pro: "jevexa_max", max: "jevexa_ultra", ultra: "jevexa_ultra" };

test("r64 plan-wise reasoning matrix (backend authorization)", () => {
  for (const [plan, allowedLevels] of Object.entries(MATRIX)) {
    for (const level of ACTIVE_THINKING) {
      const verdict = authorizeCombination({
        plan, engineId: ENGINE_FOR_PLAN[plan], reasoningId: level.id
      });
      assert.equal(verdict.allowed, allowedLevels.includes(level.id),
        `${plan} x ${level.id}`);
    }
  }
  // DB plan aliases follow the same matrix.
  assert.equal(authorizeCombination({ plan: "starter", engineId: "jevexa_pro", reasoningId: "medium" }).allowed, true);
  assert.equal(authorizeCombination({ plan: "starter", engineId: "jevexa_pro", reasoningId: "high" }).allowed, false);
  assert.equal(authorizeCombination({ plan: "business", engineId: "jevexa_ultra", reasoningId: "maximum" }).allowed, false);
});

test("r64 legacy aliases canonicalize (saved prefs / old API ids)", () => {
  assert.equal(canonicalThinking("off"), "instant");
  assert.equal(canonicalThinking("none"), "instant");
  assert.equal(canonicalThinking("standard"), "medium");
  assert.equal(canonicalThinking("max"), "maximum");
  assert.equal(canonicalThinking("HIGH"), "high");
  assert.equal(reserveThinkingTokens("off"), 0);
  assert.equal(reserveThinkingTokens("standard"), 1536);
  assert.equal(reserveThinkingTokens("max"), 6144);
});

test("r64 genuine per-level provider budgets, reserve covers budget", () => {
  assert.deepEqual(ACTIVE_THINKING.map(l => [l.id, l.providerBudgetTokens]), [
    ["instant", 0], ["low", 512], ["medium", 1536], ["high", 3072], ["maximum", 6144]
  ]);
  for (const level of ACTIVE_THINKING) {
    assert.ok(level.reserveTokens >= level.providerBudgetTokens, level.id);
  }
  // Gemini 2.5 budgets + Gemini 3/4 levels in outgoing payload builder.
  assert.match(worker, /normThinking === "maximum"\s*\n?\s*\? 6144/);
  assert.match(worker, /instant: lowest, low: "LOW", medium: "MEDIUM", high: "HIGH", maximum: "HIGH"/);
  // Groq gpt-oss reasoning_effort only, Instant floor = low (disclosed).
  assert.match(worker, /payload\.reasoning_effort = \(lvl === "high" \|\| lvl === "maximum"\) \? "high"/);
  assert.match(worker, /lvl === "medium" \? "medium" : "low"/);
  // OpenRouter High vs Maximum distinct max_tokens + cap raise.
  assert.match(worker, /const budget = lvl === "maximum" \? 6144 : 3072;/);
  assert.match(worker, /payload\.reasoning = \{ max_tokens: budget \};/);
  assert.match(worker, /payload\.max_tokens = maxTokens \+ budget;/);
});

test("r64 server gate: forged locked level 403, no silent downgrade", () => {
  assert.match(worker, /function thinkingLevelIsAllowed\(level, accountTier, userPlan\) \{\s*return planAllows\(canonicalPlan\(userPlan\), requiredPlanForThinking\(level\)\);/);
  assert.match(worker, /code: "thinking_level_required"/);
  assert.doesNotMatch(worker, /Force thinking = OFF on Free and Lite/);
  assert.doesNotMatch(worker, /reasoning_staged_disabled/);
  assert.match(worker, /return canonicalThinking\(requestedLevel\) \|\| "instant";/);
  // Four-engine target activated r69; reasoning gates unchanged.
  assert.equal(FEATURE_FLAGS.targetArchitecture, true);
  assert.equal(publicPlatformConfig().targetArchitectureEnabled, true);
  assert.deepEqual(publicPlatformConfig().thinking.map(t => t.id),
    ["instant", "low", "medium", "high", "maximum"]);
});

test("r64 guest: Instant+Low execute, Medium+ rejected before inference", () => {
  assert.match(worker, /thinkingLevel: typeof body\.thinkingLevel === "string" \? body\.thinkingLevel : "instant"/);
  assert.match(worker, /if \(!thinkingLevelIsAllowed\(parsed\.thinkingLevel, "lite", "free"\)\) \{\s*return thinkingTierError\(parsed\.thinkingLevel, "lite"\);/);
  assert.ok((worker.match(/thinkingLevel: parsed\.thinkingLevel/g) || []).length >= 5);
  // Frontend guest payload actually sends the selected level.
  assert.match(credits, /thinkingLevel: preferences\.thinkingLevel, \.\.\.\(token \? \{ turnstileToken: token \} : \{\}\)/);
});

test("r64 frontend menu names, locks and plan mapping match backend", () => {
  for (const [value, label] of [["instant", "Instant"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["maximum", "Maximum"]]) {
    assert.match(index, new RegExp(`data-value="${value}" data-label="${label}"`));
  }
  assert.doesNotMatch(index, /data-value="(off|standard)"|data-value="max" data-label="Max"/);
  assert.match(index, /Medium \(Lite\+\)/);
  assert.match(index, /High \(Pro\+\)/);
  assert.match(index, /Maximum \(Ultra\)/);
  assert.match(credits, /thinkingMaximumByPlan = \{ free: 'low', starter: 'medium', lite: 'medium', pro: 'high', business: 'high', max: 'high', ultra: 'maximum' \}/);
  assert.match(credits, /thinkingRequiredPlan = \{ medium: 'Lite', high: 'Pro', maximum: 'Ultra' \}/);
  // Guest lock state: only above Low locked.
  assert.match(credits, /maximumThinkingLevel = 'low';/);
});

test("r64 pricing copy matches unlocking matrix", () => {
  assert.match(pricing, /Instant &amp; Low reasoning included/);
  assert.match(pricing, /Instant, Low &amp; Medium reasoning/);
  assert.match(pricing, /Reasoning up to High/);
  assert.match(pricing, /Maximum Reasoning/);
  assert.doesNotMatch(pricing, /Thinking Mode &amp; Live Web Search locked/);
  assert.doesNotMatch(index, /Off \(Fast\)|Low \(Pro\+\)|High \(Max\+\)|Max \(Ultra\)/);
});

test("r64 temperature differentiation is sampling-only, levels distinct", () => {
  assert.equal(temperatureForThinking("instant"), 0.6);
  assert.equal(temperatureForThinking("off"), 0.6);
  assert.equal(temperatureForThinking("low"), 0.55);
  assert.equal(temperatureForThinking("medium"), 0.55);
  assert.equal(temperatureForThinking("high"), 0.5);
  assert.equal(temperatureForThinking("maximum"), 0.45);
  assert.equal(temperatureForThinking("max"), 0.45);
});

test("r64 asset version bumped for cache refresh", () => {
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r73-20261226"/);
  assert.match(index, /r73-20261226/);
});
