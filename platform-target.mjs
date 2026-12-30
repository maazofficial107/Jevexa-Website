/**
 * STAGED target architecture (Phase B, 2026-12-24) — DISABLED.
 * Server/test only: never bundled into the public frontend (credit-policy
 * imports platform-config.mjs, which does not import this module).
 * Activation requires verified model mapping + provider pricing + funded
 * accounts + owner commercial approval. See Phase A+B report.
 */
import { PLANS_TRUTH, BOOST_PACKS } from "./studio-truth.mjs";
import { CREDIT_FORMULA, TARGET_CONFIG_VERSION } from "./platform-config.mjs";

/**
 * STAGED target engines (disabled). Descriptions are the approved selector
 * copy, ready for activation; they are not rendered publicly while staged.
 */
export const TARGET_ENGINES = Object.freeze([
  Object.freeze({
    id: "jevexa_core", name: "Jevexa Fast", multiplier: 1, minPlan: "free",
    availabilityLabel: "All plans",
    description: "Fast, efficient intelligence for everyday tasks."
  }),
  Object.freeze({
    id: "jevexa_pro", name: "Jevexa Smart", multiplier: 2.5, minPlan: "lite",
    availabilityLabel: "Lite and above",
    description: "Advanced intelligence for writing and analysis."
  }),
  Object.freeze({
    id: "jevexa_max", name: "Jevexa Deep", multiplier: 5, minPlan: "pro",
    availabilityLabel: "Pro and above",
    description: "Powerful reasoning for complex tasks and coding."
  }),
  Object.freeze({
    id: "jevexa_ultra", name: "Jevexa Expert", multiplier: 8, minPlan: "max",
    availabilityLabel: "Max and above",
    description: "Flagship intelligence for the most demanding work."
  })
]);

/**
 * STAGED reasoning levels (disabled). Provider parameters genuinely differ
 * per level: Gemini thinkingBudget (2.5-family) / thinkingLevel (3/4-family)
 * and OpenRouter effort are distinct for High vs Extended in the staged
 * mapping (Extended uses the largest budget; where a provider only exposes
 * effort tiers, Extended additionally raises the token budget + output cap —
 * see compatibility matrix). Reserve allowance >= provider budget so a
 * settle can never exceed the hold for thinking tokens.
 */
export const TARGET_REASONING = Object.freeze([
  Object.freeze({
    id: "instant", name: "Instant", minPlan: "free", availabilityLabel: "All plans",
    description: "Fast responses for everyday tasks.",
    provider: Object.freeze({ geminiBudgetTokens: 0, geminiLevel: "MINIMAL", openRouterEffort: null }),
    reserveTokens: 0
  }),
  Object.freeze({
    id: "low", name: "Low", minPlan: "free", availabilityLabel: "All plans",
    description: "Light reasoning for focused tasks.",
    provider: Object.freeze({ geminiBudgetTokens: 512, geminiLevel: "LOW", openRouterEffort: "low" }),
    reserveTokens: 512
  }),
  Object.freeze({
    id: "medium", name: "Medium", minPlan: "lite", availabilityLabel: "Lite and above",
    description: "Balanced reasoning for multi-step tasks.",
    provider: Object.freeze({ geminiBudgetTokens: 1536, geminiLevel: "MEDIUM", openRouterEffort: "medium" }),
    reserveTokens: 1536
  }),
  Object.freeze({
    id: "high", name: "High", minPlan: "pro", availabilityLabel: "Pro and above",
    description: "Deep reasoning for complex challenges.",
    provider: Object.freeze({ geminiBudgetTokens: 3072, geminiLevel: "HIGH", openRouterEffort: "high" }),
    reserveTokens: 3072
  }),
  Object.freeze({
    id: "maximum", name: "Extended", minPlan: "ultra", availabilityLabel: "Ultra exclusive",
    description: "Extended reasoning for the most demanding problems.",
    provider: Object.freeze({ geminiBudgetTokens: 6144, geminiLevel: "HIGH", openRouterEffort: "high", extendedBudget: true }),
    reserveTokens: 6144
  })
]);

/**
 * STAGED engine x reasoning technical compatibility (separate from plan
 * entitlement). Conservative: an engine only advertises reasoning levels its
 * staged provider configuration genuinely supports. To be re-verified
 * against funded provider catalogues before activation.
 */
export const TARGET_COMPATIBILITY = Object.freeze({
  jevexa_core: Object.freeze(["instant", "low"]),
  jevexa_pro: Object.freeze(["instant", "low", "medium"]),
  jevexa_max: Object.freeze(["instant", "low", "medium", "high"]),
  jevexa_ultra: Object.freeze(["instant", "low", "medium", "high", "maximum"])
});

export const SELECTOR_COPY = Object.freeze({
  engineHeading: "AI Engine",
  reasoningHeading: "Reasoning Effort",
  engineTooltip: "Engine multipliers determine credit consumption based on billable token usage. They do not represent intelligence or performance multipliers.",
  reasoningTooltip: "Higher reasoning levels allow supported AI engines to spend more effort on complex tasks. They may increase response time and billable token usage.",
  reasoningCreditNote: "Higher reasoning levels may increase response time and credit usage because supported AI engines can spend more tokens on complex tasks."
});

const PLAN_ORDER_LOCAL = ["free", "lite", "pro", "max", "ultra"];
const DB_ALIASES_LOCAL = { free: "free", starter: "lite", lite: "lite", pro: "pro", business: "max", max: "max", ultra: "ultra" };
function planAllowsLocal(planKey, minPlan) {
  const canonical = DB_ALIASES_LOCAL[String(planKey || "").trim().toLowerCase()] || "free";
  return PLAN_ORDER_LOCAL.indexOf(canonical) >= PLAN_ORDER_LOCAL.indexOf(minPlan);
}

/**
 * Authorize a staged target combination. While FEATURE_FLAGS
 * .targetArchitecture is false every combination is rejected as
 * staged-disabled; the flag is passed in so tests can exercise the
 * enabled matrix without flipping production.
 */
export function authorizeTargetCombination({ plan = "free", engineId, reasoningId, enabled = true } = {}) {
  const engine = TARGET_ENGINES.find(e => e.id === engineId);
  const reasoning = TARGET_REASONING.find(r => r.id === reasoningId);
  if (!engine || !reasoning) return { allowed: false, reason: "unknown" };
  if (!enabled) return { allowed: false, reason: "staged-disabled", engine, reasoning };
  if (!planAllowsLocal(plan, engine.minPlan) || !planAllowsLocal(plan, reasoning.minPlan)) {
    return { allowed: false, reason: "subscription-locked", engine, reasoning };
  }
  if (!TARGET_COMPATIBILITY[engine.id].includes(reasoning.id)) {
    return { allowed: false, reason: "engine-incompatible", engine, reasoning };
  }
  return { allowed: true, reason: "ok", engine, reasoning };
}

/** Subscription-entitlement-only check for the staged matrix (56/44 counts). */
export function targetEntitlementAllows(plan, engineId, reasoningId) {
  const engine = TARGET_ENGINES.find(e => e.id === engineId);
  const reasoning = TARGET_REASONING.find(r => r.id === reasoningId);
  if (!engine || !reasoning) return false;
  return planAllowsLocal(plan, engine.minPlan) && planAllowsLocal(plan, reasoning.minPlan);
}

export const TARGET_CONFIG = /* @__PURE__ */ Object.freeze({
  version: TARGET_CONFIG_VERSION,
  enabled: true,
  plans: PLANS_TRUTH,
  packs: BOOST_PACKS,
  engines: TARGET_ENGINES,
  reasoning: TARGET_REASONING,
  compatibility: TARGET_COMPATIBILITY,
  creditFormula: CREDIT_FORMULA,
  selectorCopy: SELECTOR_COPY
});

