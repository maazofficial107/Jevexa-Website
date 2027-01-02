import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  ACTIVE_ENGINES, ACTIVE_THINKING, FEATURE_FLAGS, PLAN_ORDER, CREDIT_FORMULA,
  authorizeCombination, computeCreditsForMultiplier,
  reserveThinkingTokens, publicPlatformConfig, CONFIG_VERSION
} from "../platform-config.mjs";
import {
  TARGET_ENGINES, TARGET_REASONING, TARGET_COMPATIBILITY,
  authorizeTargetCombination, targetEntitlementAllows
} from "../platform-target.mjs";
import { PLANS_TRUTH, BOOST_PACKS } from "../studio-truth.mjs";
import { rates, addOns, computeCreditsExact, calculateUsageCredits } from "../credit-policy.mjs";

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("active commercial values unchanged (annual $278/$470, credits, boost)", () => {
  assert.equal(PLANS_TRUTH.lite.monthlyPrice, 5);
  assert.equal(PLANS_TRUTH.lite.annualPrice, 48);
  assert.equal(PLANS_TRUTH.pro.monthlyPrice, 15);
  assert.equal(PLANS_TRUTH.pro.annualPrice, 144);
  assert.equal(PLANS_TRUTH.max.monthlyPrice, 29);
  assert.equal(PLANS_TRUTH.max.annualPrice, 278);
  assert.equal(PLANS_TRUTH.ultra.monthlyPrice, 49);
  assert.equal(PLANS_TRUTH.ultra.annualPrice, 470);
  assert.deepEqual(
    PLAN_ORDER.map(p => PLANS_TRUTH[p].monthlyCredits),
    [0, 1000, 3500, 7500, 15000]
  );
  assert.equal(PLANS_TRUTH.free.welcomeCredits, 100);
  assert.deepEqual(
    Object.values(BOOST_PACKS).map(p => [p.cents, p.credits]),
    [[500, 750], [1000, 2000], [2500, 5500]]
  );
  assert.deepEqual({ ...rates }, { lite: 1, pro: 2.5, max: 5, ultra: 8 });
  assert.deepEqual({ ...addOns }, { search: 6, image: 2, document: 1 });
  assert.equal(CREDIT_FORMULA.tokensPerCreditAt1x, 1000);
  assert.equal(CREDIT_FORMULA.minimumSuccessfulCredits, 0.1);
  assert.equal(CREDIT_FORMULA.failedRequestCredits, 0);
});

test("target architecture activated r69, rollback flag still rejects when off", () => {
  assert.equal(FEATURE_FLAGS.targetArchitecture, true);
  const pub = publicPlatformConfig();
  assert.equal(pub.targetArchitectureEnabled, true);
  assert.equal(pub.version, CONFIG_VERSION);
  // Public config exposes the four active engines incl. Jevexa Deep 5x.
  assert.deepEqual(pub.engines.map(e => e.multiplier), [1, 2.5, 5, 8]);
  assert.deepEqual(pub.engines.map(e => e.id),
    ["jevexa_core", "jevexa_pro", "jevexa_max", "jevexa_ultra"]);
  // Rollback path: with the flag passed off, every combination rejects.
  for (const plan of PLAN_ORDER) {
    for (const engine of TARGET_ENGINES) {
      for (const reasoning of TARGET_REASONING) {
        const verdict = authorizeTargetCombination({
          plan, engineId: engine.id, reasoningId: reasoning.id,
          enabled: false
        });
        assert.equal(verdict.allowed, false);
        assert.equal(verdict.reason, "staged-disabled");
      }
    }
  }
  // Enabled-matrix logic (production flag is on since r69):
  assert.equal(authorizeTargetCombination({ plan: "ultra", engineId: "jevexa_ultra", reasoningId: "maximum", enabled: true }).allowed, true);
  assert.equal(authorizeTargetCombination({ plan: "max", engineId: "jevexa_ultra", reasoningId: "maximum", enabled: true }).reason, "subscription-locked");
  assert.equal(authorizeTargetCombination({ plan: "ultra", engineId: "jevexa_core", reasoningId: "maximum", enabled: true }).reason, "engine-incompatible");
  const worker = read("worker.js");
  assert.ok(worker.includes("engine_staged_disabled"));
  // r64: reasoning levels are active; only staged engines stay rejected.
  assert.ok(!worker.includes("reasoning_staged_disabled"));
});

test("100-combination target entitlement matrix: 56 authorized / 44 unauthorized", () => {
  let authorized = 0;
  let total = 0;
  const perPlan = {};
  for (const plan of PLAN_ORDER) {
    perPlan[plan] = 0;
    for (const engine of TARGET_ENGINES) {
      for (const reasoning of TARGET_REASONING) {
        total += 1;
        if (targetEntitlementAllows(plan, engine.id, reasoning.id)) {
          authorized += 1;
          perPlan[plan] += 1;
        }
      }
    }
  }
  assert.equal(total, 100);
  assert.equal(authorized, 56);
  assert.equal(total - authorized, 44);
  assert.deepEqual(perPlan, { free: 2, lite: 6, pro: 12, max: 16, ultra: 20 });
  // Spot-check the matrix corners.
  assert.equal(targetEntitlementAllows("free", "jevexa_core", "low"), true);
  assert.equal(targetEntitlementAllows("free", "jevexa_core", "medium"), false);
  assert.equal(targetEntitlementAllows("lite", "jevexa_pro", "medium"), true);
  assert.equal(targetEntitlementAllows("lite", "jevexa_max", "medium"), false);
  assert.equal(targetEntitlementAllows("pro", "jevexa_max", "high"), true);
  assert.equal(targetEntitlementAllows("pro", "jevexa_ultra", "high"), false);
  assert.equal(targetEntitlementAllows("max", "jevexa_ultra", "high"), true);
  assert.equal(targetEntitlementAllows("max", "jevexa_ultra", "maximum"), false);
  assert.equal(targetEntitlementAllows("ultra", "jevexa_ultra", "maximum"), true);
});

test("target compatibility matrix is separate and conservative", () => {
  assert.deepEqual(TARGET_COMPATIBILITY.jevexa_core, ["instant", "low"]);
  assert.deepEqual(TARGET_COMPATIBILITY.jevexa_ultra,
    ["instant", "low", "medium", "high", "maximum"]);
  for (const engine of TARGET_ENGINES) {
    for (const level of TARGET_COMPATIBILITY[engine.id]) {
      assert.ok(TARGET_REASONING.some(r => r.id === level));
    }
  }
  // Extended only compatible with Jevexa Expert engine.
  for (const engine of TARGET_ENGINES) {
    assert.equal(
      TARGET_COMPATIBILITY[engine.id].includes("maximum"),
      engine.id === "jevexa_ultra"
    );
  }
});

test("staged reasoning levels genuinely differ (High != Extended params)", () => {
  const budgets = TARGET_REASONING.map(r => r.provider.geminiBudgetTokens);
  assert.deepEqual(budgets, [0, 512, 1536, 3072, 6144]);
  const high = TARGET_REASONING.find(r => r.id === "high");
  const maximum = TARGET_REASONING.find(r => r.id === "maximum");
  assert.notEqual(high.provider.geminiBudgetTokens, maximum.provider.geminiBudgetTokens);
  assert.equal(maximum.provider.extendedBudget, true);
  for (const level of TARGET_REASONING) {
    assert.ok(level.reserveTokens >= level.provider.geminiBudgetTokens,
      `${level.id} reserve below provider budget`);
  }
});

test("active gates: four engines, reasoning Instant..Extended by plan (r64+r69)", () => {
  const allowed = (plan, engineId, thinkingId) =>
    authorizeCombination({ plan, engineId, reasoningId: thinkingId }).allowed;
  assert.equal(allowed("free", "core", "instant"), true);
  assert.equal(allowed("free", "core", "low"), true);
  assert.equal(allowed("free", "core", "medium"), false);
  assert.equal(allowed("free", "pro", "instant"), false);
  assert.equal(allowed("lite", "pro", "medium"), true);
  assert.equal(allowed("lite", "pro", "high"), false);
  assert.equal(allowed("pro", "pro", "high"), true);
  assert.equal(allowed("pro", "pro", "maximum"), false);
  assert.equal(allowed("pro", "deep", "high"), true); // legacy deep = Jevexa Deep, Pro+ since r69
  assert.equal(allowed("lite", "jevexa_max", "medium"), false);
  assert.equal(allowed("pro", "jevexa_ultra", "high"), false);
  assert.equal(allowed("max", "deep", "high"), true);
  assert.equal(allowed("max", "deep", "maximum"), false);
  assert.equal(allowed("ultra", "deep-ultra", "maximum"), true);
  // Legacy aliases canonicalize.
  assert.equal(allowed("free", "core", "off"), true);
  assert.equal(allowed("lite", "pro", "standard"), true);
  assert.equal(allowed("ultra", "deep-ultra", "max"), true);
  // DB aliases resolve to canonical plans.
  assert.equal(allowed("starter", "pro", "medium"), true);
  assert.equal(allowed("business", "deep", "high"), true);
});

test("reserve thinking allowance covers provider budget (wallet hardening)", () => {
  for (const level of ACTIVE_THINKING) {
    assert.ok(level.reserveTokens >= level.providerBudgetTokens, level.id);
    assert.equal(reserveThinkingTokens(level.id), level.reserveTokens);
  }
  assert.equal(reserveThinkingTokens("max"), 6144);
  assert.equal(reserveThinkingTokens("high"), 3072);
  assert.equal(reserveThinkingTokens("standard"), 1536);
  const worker = read("worker.js");
  assert.ok(worker.includes("reserveThinkingTokens(effectiveThinkingLevel)"));
  // Fallback reserve holds tier-scaled tokens + surcharges, not message-only.
  assert.ok(worker.includes("estimatedChatTokens * rates[parsed.tier]"));
  assert.ok(!worker.includes("rates[parsed.tier] || 1"), "unknown tier must not bill at Core");
});

test("credit formula examples for all multipliers incl. staged 5x", () => {
  for (const [tokens, expected] of [
    [1000, [1, 2.5, 5, 8]],
    [2000, [2, 5, 10, 16]],
    [500, [0.5, 1.25, 2.5, 4]]
  ]) {
    [1, 2.5, 5, 8].forEach((mult, i) => {
      assert.equal(computeCreditsForMultiplier(tokens, mult), expected[i],
        `${tokens} tokens @${mult}x`);
    });
  }
  // Minimum, add-ons, fractional precision.
  assert.equal(computeCreditsForMultiplier(10, 1), 0.1);
  assert.equal(computeCreditsForMultiplier(1000, 1, 2), 3);
  assert.equal(computeCreditsForMultiplier(333, 2.5), 0.83);
  // Active tiers agree with credit-policy exact computation.
  assert.equal(computeCreditsExact(1000, "lite"), 1);
  assert.equal(computeCreditsExact(1000, "pro"), 2.5);
  assert.equal(computeCreditsExact(1000, "max"), 5);
  assert.equal(computeCreditsExact(1000, "ultra"), 8);
});

test("token accounting: no double-count, failed = 0, add-ons exact", () => {
  // Provider total already includes reasoning (OpenAI-compatible).
  const included = calculateUsageCredits({
    tier: "pro", totalTokens: 2000, thinkingTokens: 500, reasoningIncluded: true
  });
  assert.equal(included.totalTokens, 2000);
  assert.equal(included.credits, 5);
  // Gemini reports thoughts separately: added once.
  const separate = calculateUsageCredits({
    tier: "pro", promptTokens: 1000, completionTokens: 500,
    thinkingTokens: 500, reasoningIncluded: false
  });
  assert.equal(separate.totalTokens, 2000);
  assert.equal(separate.credits, 5);
  const failed = calculateUsageCredits({ tier: "ultra", totalTokens: 5000, executed: false });
  assert.equal(failed.credits, 0);
  const addons = calculateUsageCredits({
    tier: "lite", totalTokens: 1000, searches: 1,
    attachments: [{ type: "image/png" }, { type: "application/pdf" }]
  });
  assert.equal(addons.attachmentSurcharge, 3);
  assert.equal(addons.extraSurcharge, 6);
  assert.equal(addons.credits, 10);
});

test("worker derives tiers/thinking/ceilings from central config", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes('from "./platform-config.mjs"'));
  assert.ok(worker.includes("ACTIVE_ENGINES.map(engine => [engine.tier"));
  assert.ok(worker.includes("const ACCOUNT_PLAN_TIER = ACTIVE_PLAN_TIER_CEILING"));
  const policy = read("credit-policy.mjs");
  assert.ok(policy.includes('from "./platform-config.mjs"'));
  assert.ok(!policy.includes("max: 8, ultra: 8"), "hardcoded rates remain");
});

test("prepared migration: config registry disabled + settle floor surcharges", () => {
  const sql = read("supabase/migrations/20261224000300_phaseab_config_and_settle_floor.sql");
  assert.ok(sql.includes("jevexa_platform_config"));
  assert.ok(sql.includes("target_architecture_enabled"));
  assert.ok(sql.includes("false"));
  assert.ok(sql.includes("attachment_surcharge"));
  assert.ok(sql.includes("extra_surcharge"));
  assert.ok(sql.includes("'20261224000300'"));
  // Active rates only; no staged 5x rate seeded as chargeable.
  assert.ok(sql.includes("1.00") && sql.includes("2.50") && sql.includes("8.00"));
  assert.ok(!sql.includes("5.00"), "staged 5x must not be seeded");
  assert.ok(!/278\.40|470\.40/.test(sql));
});

test("legacy scan: no 500-token conversion, no active 3x/18x multipliers", () => {
  const config = read("platform-config.mjs") + read("platform-target.mjs");
  assert.ok(!config.includes("500 tokens"));
  for (const engine of [...ACTIVE_ENGINES, ...TARGET_ENGINES]) {
    assert.ok(![3, 18].includes(engine.multiplier));
  }
  assert.deepEqual(TARGET_ENGINES.map(e => e.multiplier), [1, 2.5, 5, 8]);
  assert.deepEqual(ACTIVE_ENGINES.map(e => e.multiplier), [1, 2.5, 5, 8]);
});
