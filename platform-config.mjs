/**
 * JEVEXA platform configuration — single authoritative source (Phase A+B,
 * 2026-12-24). Two configurations live here:
 *
 *  - ACTIVE_CONFIG: the production truth customers are billed/entitled by
 *    today (3 engines Core 1x / Pro 2.5x / Deep Reasoning 8x, annual
 *    Max $278 / Ultra $470). Reasoning levels Instant/Low/Medium/High/
 *    Maximum were promoted from the staged target into ACTIVE on
 *    2026-12-24 (r64) by owner authorization, decoupled from the
 *    four-engine flag, which stays disabled.
 *  - TARGET_CONFIG: the approved 4-engine / 5-reasoning architecture, STAGED
 *    behind FEATURE_FLAGS.targetArchitecture = false. It is never exposed to
 *    the public frontend as available, and the backend rejects staged
 *    engine/reasoning identifiers while the flag is off. Activation requires
 *    verified model mapping + provider pricing + funded accounts + owner
 *    commercial approval (see Phase A+B report).
 *
 * Plan prices/credits come from studio-truth.mjs (PLANS_TRUTH/BOOST_PACKS);
 * this module adds engines, reasoning, permissions, compatibility, credit
 * formula constants and financial guardrails on top of them. The database
 * remains charging-authoritative via jevexa_service_pricing; the prepared
 * migration in supabase/migrations/ keeps its seed in sync with ACTIVE rates.
 */
import { PLANS_TRUTH, BOOST_PACKS } from "./studio-truth.mjs";

export const CONFIG_VERSION = "2026-12-24.phaseab-active-v1";
export const TARGET_CONFIG_VERSION = "2026-12-24.phaseab-target-v1-staged";

export const FEATURE_FLAGS = Object.freeze({
  // Staged 4-engine / 5-reasoning architecture. MUST stay false until the
  // activation gates in the Phase A+B report are all verified.
  targetArchitecture: false
});

export const PLAN_ORDER = Object.freeze(["free", "lite", "pro", "max", "ultra"]);

// DB plan keys -> canonical plan keys (starter=Lite, business=Max).
export const DB_PLAN_ALIASES = Object.freeze({
  free: "free", starter: "lite", lite: "lite", pro: "pro",
  business: "max", max: "max", ultra: "ultra"
});

export function canonicalPlan(planKey) {
  return DB_PLAN_ALIASES[String(planKey || "").trim().toLowerCase()] || "free";
}

export const CREDIT_FORMULA = Object.freeze({
  tokensPerCreditAt1x: 1000,
  minimumSuccessfulCredits: 0.1,
  failedRequestCredits: 0,
  addOns: Object.freeze({ search: 2, image: 2, document: 1 }),
  // Higher reasoning may consume more billable tokens; there is deliberately
  // no separate reasoning multiplier (no double charging).
  reasoningMultiplier: null
});

/**
 * ACTIVE production engines. `tier` is the existing internal chat tier key
 * (lite/pro/max/ultra) used by routing, service keys and DB pricing — kept
 * stable so billing history and Polar mapping are untouched.
 */
export const ACTIVE_ENGINES = Object.freeze([
  Object.freeze({
    id: "core", tier: "lite", name: "Core Engine", display: "Core Engine (1.0x)",
    multiplier: 1, minPlan: "free", maxOutputTokens: 550, service: "ai_chat"
  }),
  Object.freeze({
    id: "pro", tier: "pro", name: "Pro Engine", display: "Pro Engine (2.5x)",
    multiplier: 2.5, minPlan: "lite", maxOutputTokens: 1000, service: "ai_chat_pro"
  }),
  Object.freeze({
    id: "deep", tier: "max", name: "Deep Reasoning", display: "Deep Reasoning (8.0x)",
    multiplier: 8, minPlan: "max", maxOutputTokens: 1600, service: "ai_chat_max"
  }),
  Object.freeze({
    id: "deep-ultra", tier: "ultra", name: "Deep Reasoning Ultra",
    display: "Deep Reasoning (8.0x) · Ultra",
    multiplier: 8, minPlan: "ultra", maxOutputTokens: 2400, service: "ai_chat_ultra"
  })
]);

/**
 * ACTIVE reasoning levels with approved plan gates (r64, 2026-12-24):
 * Guest/Free Instant+Low, Lite +Medium, Pro/Max +High, Ultra +Maximum.
 * `effort` is the provider reasoning-effort tier; High vs Maximum are
 * additionally distinguished by providerBudgetTokens (3072 vs 6144) on
 * budget-capable routes (Gemini 2.5 thinkingBudget, OpenRouter
 * reasoning.max_tokens). Effort-only routes (Gemini 3/4 thinkingLevel,
 * Groq gpt-oss reasoning_effort) cap at HIGH/high — disclosed ceiling.
 */
export const ACTIVE_THINKING = Object.freeze([
  Object.freeze({ id: "instant", label: "Instant", minPlan: "free", effort: "off", reserveTokens: 0, providerBudgetTokens: 0 }),
  Object.freeze({ id: "low", label: "Low", minPlan: "free", effort: "low", reserveTokens: 512, providerBudgetTokens: 512 }),
  Object.freeze({ id: "medium", label: "Medium", minPlan: "lite", effort: "medium", reserveTokens: 1536, providerBudgetTokens: 1536 }),
  Object.freeze({ id: "high", label: "High", minPlan: "pro", effort: "high", reserveTokens: 3072, providerBudgetTokens: 3072 }),
  Object.freeze({ id: "maximum", label: "Maximum", minPlan: "ultra", effort: "high", reserveTokens: 6144, providerBudgetTokens: 6144 })
]);

// Legacy saved-preference / API aliases -> canonical active reasoning id.
export const THINKING_ALIASES = Object.freeze({
  off: "instant", none: "instant", standard: "medium", max: "maximum"
});

export function canonicalThinking(levelId) {
  const raw = typeof levelId === "string" ? levelId.trim().toLowerCase() : "";
  return THINKING_ALIASES[raw] || raw;
}

// Highest active chat tier each plan may select (existing ACCOUNT_PLAN_TIER).
export const ACTIVE_PLAN_TIER_CEILING = Object.freeze({
  free: "lite", starter: "pro", lite: "pro", pro: "pro",
  business: "max", max: "max", ultra: "ultra"
});

const planRank = plan => PLAN_ORDER.indexOf(canonicalPlan(plan));

export function planAllows(planKey, minPlan) {
  return planRank(planKey) >= PLAN_ORDER.indexOf(minPlan);
}

/**
 * Safe public representation for the frontend: ACTIVE values only, plus the
 * flag state. Staged entitlements are deliberately not published as
 * available; no model routing or financial controls are exposed.
 */
export function publicPlatformConfig() {
  return Object.freeze({
    version: CONFIG_VERSION,
    targetArchitectureEnabled: FEATURE_FLAGS.targetArchitecture,
    engines: ACTIVE_ENGINES.map(e => ({
      id: e.id, tier: e.tier, name: e.name, display: e.display,
      multiplier: e.multiplier, minPlan: e.minPlan
    })),
    thinking: ACTIVE_THINKING.map(t => ({
      id: t.id, label: t.label, minPlan: t.minPlan
    })),
    creditFormula: {
      tokensPerCreditAt1x: CREDIT_FORMULA.tokensPerCreditAt1x,
      minimumSuccessfulCredits: CREDIT_FORMULA.minimumSuccessfulCredits,
      addOns: { ...CREDIT_FORMULA.addOns }
    }
  });
}

/**
 * Authorize one plan x engine x thinking combination against the ACTIVE
 * production configuration. Staged target combinations are authorized via
 * authorizeTargetCombination in platform-target.mjs (server-only).
 */
export function authorizeCombination({ plan = "free", engineId, reasoningId } = {}) {
  const engine = ACTIVE_ENGINES.find(e => e.id === engineId || e.tier === engineId);
  const thinking = ACTIVE_THINKING.find(t => t.id === canonicalThinking(reasoningId));
  if (!engine || !thinking) return { allowed: false, reason: "unknown" };
  if (!planAllows(plan, engine.minPlan) || !planAllows(plan, thinking.minPlan)) {
    return { allowed: false, reason: "subscription-locked", engine, reasoning: thinking };
  }
  return { allowed: true, reason: "ok", engine, reasoning: thinking };
}

/** Exact credit formula for any multiplier (BigInt tenths, 0.01 precision). */
export function computeCreditsForMultiplier(tokens, multiplier, addOnCredits = 0) {
  const safeTokens = Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : 0;
  const safeAddOns = Number.isSafeInteger(addOnCredits) && addOnCredits >= 0 ? addOnCredits : 0;
  const multTenths = BigInt(Math.round(multiplier * 10));
  const tokenHundredths = (BigInt(safeTokens) * multTenths + 50n) / 100n;
  const totalHundredths = tokenHundredths + BigInt(safeAddOns) * 100n;
  const minHundredths = BigInt(Math.round(CREDIT_FORMULA.minimumSuccessfulCredits * 100));
  return Number(totalHundredths < minHundredths ? minHundredths : totalHundredths) / 100;
}

/** Reserve thinking allowance: always >= provider thinking budget. */
export function reserveThinkingTokens(levelId) {
  const level = ACTIVE_THINKING.find(l => l.id === canonicalThinking(levelId));
  return level ? level.reserveTokens : 0;
}

export const ACTIVE_CONFIG = Object.freeze({
  version: CONFIG_VERSION,
  plans: PLANS_TRUTH,
  packs: BOOST_PACKS,
  engines: ACTIVE_ENGINES,
  thinking: ACTIVE_THINKING,
  planTierCeiling: ACTIVE_PLAN_TIER_CEILING,
  creditFormula: CREDIT_FORMULA
});
