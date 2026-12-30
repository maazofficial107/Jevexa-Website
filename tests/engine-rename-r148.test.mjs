// r148 engine/reasoning display rename (owner-approved 2026-12-31):
// Jevexa Core/Pro/Max/Ultra -> Fast/Smart/Deep/Expert and reasoning
// Maximum -> Extended (subtitle Longest Reasoning), so engine names no
// longer clash with plan names. Internal IDs, tiers, service keys, plan
// names, prices, credits, multipliers and access rules are unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  ENGINE_DISPLAY_NAMES, ENGINE_DISPLAY_BY_TIER, ENGINE_BENEFITS,
  REASONING_DISPLAY_NAMES, PLANS_TRUTH
} from "../studio-truth.mjs";
import {
  ACTIVE_ENGINES, ACTIVE_THINKING, authorizeCombination,
  computeCreditsForMultiplier, canonicalThinking
} from "../platform-config.mjs";

const read = rel => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("r148: central mapping renames display only, ladder order Fast->Expert", () => {
  assert.deepEqual(ENGINE_DISPLAY_NAMES, {
    jevexa_core: "Jevexa Fast",
    jevexa_pro: "Jevexa Smart",
    jevexa_max: "Jevexa Deep",
    jevexa_ultra: "Jevexa Expert"
  });
  assert.deepEqual(
    ACTIVE_ENGINES.map(e => [e.id, e.tier, e.name, e.display, e.multiplier, e.minPlan, e.service]),
    [
      ["jevexa_core", "lite", "Jevexa Fast", "Jevexa Fast (1.0x)", 1, "free", "ai_chat"],
      ["jevexa_pro", "pro", "Jevexa Smart", "Jevexa Smart (2.5x)", 2.5, "lite", "ai_chat_pro"],
      ["jevexa_max", "max", "Jevexa Deep", "Jevexa Deep (5.0x)", 5, "pro", "ai_chat_max"],
      ["jevexa_ultra", "ultra", "Jevexa Expert", "Jevexa Expert (8.0x)", 8, "max", "ai_chat_ultra"]
    ]
  );
  assert.equal(ENGINE_DISPLAY_BY_TIER.lite, "Jevexa Fast");
  for (const tier of ["lite", "pro", "max", "ultra"]) {
    assert.ok(ENGINE_BENEFITS[tier].length > 0, tier);
  }
});

test("r148: reasoning maximum ID displays Extended — Longest Reasoning, Ultra only", () => {
  assert.equal(REASONING_DISPLAY_NAMES.maximum, "Extended");
  const top = ACTIVE_THINKING.find(t => t.id === "maximum");
  assert.equal(top.label, "Extended");
  assert.equal(top.subtitle, "Longest Reasoning");
  assert.equal(top.minPlan, "ultra");
  assert.equal(canonicalThinking("max"), "maximum");
  assert.equal(canonicalThinking("maximum"), "maximum");
});

test("r148: plan names, prices and credits unchanged", () => {
  assert.deepEqual(
    Object.values(PLANS_TRUTH).map(p => [p.name, p.displayName, p.monthlyPrice, p.annualPrice, p.monthlyCredits]),
    [
      ["Free", "JEVEXA Free Plan", 0, 0, 0],
      ["Lite", "JEVEXA Lite Plan", 5, 48, 1000],
      ["Pro", "JEVEXA Pro Plan", 15, 144, 3500],
      ["Max", "JEVEXA Max Plan", 29, 278, 7500],
      ["Ultra", "JEVEXA Ultra Plan", 49, 470, 15000]
    ]
  );
  assert.match(PLANS_TRUTH.ultra.engines, /Jevexa Expert \(8\.0x\)/);
  assert.equal(PLANS_TRUTH.ultra.thinking, "Up to Extended reasoning");
});

test("r148: every plan unlocks/locks the same engines and reasoning as before", () => {
  const matrix = {
    free: { engines: ["jevexa_core"], thinking: ["instant", "low"] },
    lite: { engines: ["jevexa_core", "jevexa_pro"], thinking: ["instant", "low", "medium"] },
    pro: { engines: ["jevexa_core", "jevexa_pro", "jevexa_max"], thinking: ["instant", "low", "medium", "high"] },
    max: { engines: ["jevexa_core", "jevexa_pro", "jevexa_max", "jevexa_ultra"], thinking: ["instant", "low", "medium", "high"] },
    ultra: { engines: ["jevexa_core", "jevexa_pro", "jevexa_max", "jevexa_ultra"], thinking: ["instant", "low", "medium", "high", "maximum"] }
  };
  for (const [plan, allowed] of Object.entries(matrix)) {
    for (const engine of ACTIVE_ENGINES) {
      const res = authorizeCombination({ plan, engineId: engine.id, reasoningId: "instant" });
      assert.equal(res.allowed, allowed.engines.includes(engine.id), `${plan} x ${engine.id}`);
    }
    for (const level of ACTIVE_THINKING) {
      const res = authorizeCombination({ plan, engineId: "jevexa_core", reasoningId: level.id });
      assert.equal(res.allowed, allowed.thinking.includes(level.id), `${plan} x ${level.id}`);
    }
  }
  // Saved-preference / legacy IDs still resolve to the same engines.
  assert.equal(authorizeCombination({ plan: "ultra", engineId: "core", reasoningId: "max" }).allowed, true);
  assert.equal(authorizeCombination({ plan: "pro", engineId: "deep", reasoningId: "high" }).allowed, true);
  assert.equal(authorizeCombination({ plan: "max", engineId: "deep-ultra", reasoningId: "high" }).allowed, true);
});

test("r148: credit deduction multipliers unchanged (1.0/2.5/5.0/8.0)", () => {
  assert.equal(computeCreditsForMultiplier(1000, 1), 1);
  assert.equal(computeCreditsForMultiplier(1000, 2.5), 2.5);
  assert.equal(computeCreditsForMultiplier(1000, 5), 5);
  assert.equal(computeCreditsForMultiplier(1000, 8), 8);
  assert.equal(computeCreditsForMultiplier(0, 8), 0.1);
});

test("r148: no old engine display name or Maximum level on user-facing surfaces", () => {
  const surfaces = [
    "index.html", "pricing.html", "checkout.html", "about.html", "terms.html",
    "media-kit.html", "media-kit.json", "llms.txt", "worker.js", "support.js",
    "support-knowledge.mjs", "studio-truth.mjs", "platform-config.mjs",
    "credits.js", "script.js", "checkout.js",
    "i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-es.js",
    "i18n-fr.js", "i18n-de.js", "i18n-ar.js"
  ];
  for (const rel of surfaces) {
    const text = read(rel);
    assert.doesNotMatch(text, /Jevexa (Core|Pro|Max|Ultra)\b(?!\s+Plan)/, rel);
    assert.doesNotMatch(text, /\b(Core|Pro|Max|Ultra) (1\.0|2\.5|5\.0|8\.0)x\b/, rel);
    // "Maximum readability" (font size) is generic and stays.
    const withoutGeneric = text.replaceAll("Maximum readability", "");
    assert.doesNotMatch(withoutGeneric, /\bMaximum\b/, rel);
  }
  // Plan names remain visible and distinct from engine names.
  assert.match(read("pricing.html"), /<h3>Pro<\/h3>/);
  assert.match(read("pricing.html"), /<h3>Max<\/h3>/);
  assert.match(read("pricing.html"), /<h3>Ultra<\/h3>/);
  assert.match(read("index.html"), /data-label="Fast 1\.0x" data-short-label="Fast"/);
  assert.match(read("index.html"), /data-label="Expert 8\.0x" data-short-label="Expert"/);
  assert.match(read("index.html"), /data-value="maximum" data-label="Extended"/);
  assert.match(read("index.html"), /Extended — Longest Reasoning/);
});

test("r148: DB migration #42 renames display labels only, rates guarded", () => {
  const sql = read("supabase/migrations/20261231000200_engine_display_rename.sql");
  for (const label of [
    "AI Chat — Jevexa Fast (1.0x)", "AI Chat — Jevexa Smart (2.5x)",
    "AI Chat — Jevexa Deep (5.0x)", "AI Chat — Jevexa Expert (8.0x)"
  ]) assert.ok(sql.includes(label), label);
  assert.doesNotMatch(sql, /set[^;]*credits_per_1000_tokens\s*=/);
  assert.match(sql, /20261231000100/);
  const rollback = read("supabase/migrations/20261231000200_engine_display_rename.rollback.sql");
  assert.match(rollback, /AI Chat — Jevexa Core \(1\.0x\)/);
});
