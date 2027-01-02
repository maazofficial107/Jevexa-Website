// The Worker and composer use this same function. Only a successful execution
// supplies billable actions. Estimates never reserve or deduct credits.
// Rates/add-ons derive from platform-config.mjs (single source of truth);
// values: Jevexa Fast 1.0x / Smart 2.5x / Deep 5.0x / Expert 8.0x (renamed r149),
// search +6, image ATTACHMENT (vision input) +2, document +1. Image
// GENERATION is flat Standard 12 / Quality 45 (owner-approved 2026-12-26),
// never the +2 attachment surcharge.
import {
  ACTIVE_ENGINES, ACTIVE_THINKING, CREDIT_FORMULA, DB_PLAN_ALIASES,
  LEGACY_ENGINE_IDS, planAllows, reserveThinkingTokens
} from "./platform-config.mjs";

// Tier keys (lite/pro/max/ultra), current engine ids (jevexa_*) and legacy
// pre-r69 engine ids (core/deep/deep-ultra) all resolve to one tier, so an
// old saved preference can never silently bill at the Fast rate.
// Fail closed on an unknown tier (audit 17): silently billing an
// unrecognised engine at the Fast rate under-charges premium work and
// hides config drift. Callers must pass a canonical tier, a current
// engine id, or a legacy id; anything else is a programming/config
// error and must surface, not bill.
const resolveTier = tier => {
  const canonical = LEGACY_ENGINE_IDS[tier] || tier;
  const engine = ACTIVE_ENGINES.find(e => e.tier === canonical || e.id === canonical);
  if (!engine) throw new RangeError(`Unknown credit tier: ${String(tier).slice(0, 40)}`);
  return engine.tier;
};
export const isKnownTier = tier => {
  try { resolveTier(tier); return true; } catch { return false; }
};
// Owner-approved flat image-generation charges. The default for a
// generated image with no explicit quality charge is the Standard
// floor (12), so no code path can settle a generated image at the
// +2 attachment surcharge (audit 16).
export const IMAGE_GENERATION_CREDITS = Object.freeze({ standard: 12, quality: 45 });

export const rates = Object.freeze(Object.fromEntries(
  ACTIVE_ENGINES.map(engine => [engine.tier, engine.multiplier])
));
const rateTenths = Object.freeze(Object.fromEntries(
  ACTIVE_ENGINES.map(engine => [engine.tier, BigInt(Math.round(engine.multiplier * 10))])
));
export const addOns = CREDIT_FORMULA.addOns;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

/**
 * Highest reasoning level each plan may select, derived from the approved
 * ACTIVE_THINKING gates in platform-config.mjs (never hardcode a second
 * matrix): Guest/Free Instant+Low, Lite +Medium, Pro/Max +High,
 * Ultra +Extended. Keys cover canonical plans, DB aliases
 * (starter=Lite, business=Max) and "guest" (= Free gate). Unknown plans
 * are absent on purpose; callers fall back to "low" (the guest ceiling).
 */
export const thinkingCeilings = Object.freeze(Object.fromEntries(
  ["guest", ...Object.keys(DB_PLAN_ALIASES)].map(plan => {
    const allowed = ACTIVE_THINKING.filter(level => planAllows(plan, level.minPlan));
    return [plan, allowed.length ? allowed[allowed.length - 1].id : "instant"];
  })
));

// Exact integer-scaled half-away-from-zero rounding to 0.01 credits (matches
// PostgreSQL numeric round(..., 2) and avoids binary floating-point drift).
export function computeCreditsExact(tokens, tier = "lite", addOnCredits = 0) {
  const safeTokens = count(tokens);
  const safeAddOns = count(addOnCredits);
  const multTenths = rateTenths[resolveTier(tier)];
  // (tokens / 1000) * (multTenths / 10) * 100 hundredths = (tokens * multTenths) / 100 hundredths.
  const numerator = BigInt(safeTokens) * multTenths;
  const tokenHundredths = (numerator + 50n) / 100n;
  const totalHundredths = tokenHundredths + BigInt(safeAddOns) * 100n;
  const clampedHundredths = totalHundredths < 10n ? 10n : totalHundredths;
  return Number(clampedHundredths) / 100;
}

export const estimateTokens = (...parts) => Math.ceil(parts.reduce((n, text) => n + text.length, 0) / 4);

// Token-only credit component: exact 0.01 rounding, but no add-ons and no
// 0.10 minimum (the minimum applies to a whole successful run, not to a
// component of an estimate).
function tokenCredits(tokens, tier) {
  const multTenths = rateTenths[resolveTier(tier)];
  return Number((BigInt(count(tokens)) * multTenths + 50n) / 100n) / 100;
}

/**
 * Estimated credit range for one chat generation (P2-09).
 *
 * This is an ESTIMATE for display/quoting only — not a fixed price and
 * not a guaranteed spending cap. Actual settlement always charges
 * measured usage via calculateUsageCredits(); a reply shorter than the
 * engine maximum costs less than `high`, and usage the estimate cannot
 * see (additional searches beyond
 * `queries`, provider-reported counts) can cost more.
 *
 * - `inputCredits`: token component of the input alone (message +
 *   history + saved context + search grounding when search is on;
 *   JEVEXA system instructions are never charged, r183), before add-ons and
 *   before the 0.10 minimum. Example: Smart engine, 1,000 input tokens
 *   => 2.5 credits; a full 1,000 in + 1,000 out reply settles at 5.0,
 *   which lies inside [low, high].
 * - `low`: input (+ grounding) tokens plus search/attachment add-ons,
 *   with the 0.10 minimum — the cheapest successful outcome.
 * - `high`: low's tokens plus the engine's full maxOutputTokens
 *   (Fast 550 / Smart 1000 / Deep 1600 / Expert 2400) plus the
 *   reasoning allowance for `thinkingLevel` (reserveThinkingTokens:
 *   Instant 0 / Low 512 / Medium 1536 / High 3072 / Extended 6144),
 *   plus the same add-ons and minimum.
 * - Add-ons: web search +6 per query (`queries` defaults to 1 when
 *   `webSearch` is true; queries > 0 implies search), image attachment
 *   +2, document attachment +1. `groundingTokens` are counted as input
 *   only when search is on. Multipliers: Fast 1.0x / Smart 2.5x / Deep 5.0x /
 *   Expert 8.0x (from ACTIVE_ENGINES; `tier` accepts the internal tier
 *   key lite/pro/max/ultra, a current engine id, or a legacy id;
 *   unknown tiers throw — fail closed, never bill at Fast).
 */
export function generationRange({
  tier = "lite", thinkingLevel = "instant", inputTokens = 0,
  attachments = [], webSearch = false, groundingTokens = 0, queries = 0,
  maxQueries = 0, maxGroundingTokens = 0
} = {}) {
  const engine = ACTIVE_ENGINES.find(e => e.tier === resolveTier(tier));
  const searchQueries = count(queries) || (webSearch ? 1 : 0);
  const searchCredits = searchQueries * addOns.search;
  const attachmentCredits = getAttachmentSurcharge(Array.isArray(attachments) ? attachments : []);
  const effectiveInputTokens = count(inputTokens) + (searchQueries > 0 ? count(groundingTokens) : 0);
  const outputTokens = engine.maxOutputTokens;
  const reasoningAllowance = reserveThinkingTokens(thinkingLevel);
  const addOnCredits = searchCredits + attachmentCredits;
  // r170: high must cover the worst case execution can settle (up to
  // maxQueries searches + their grounding), not the 1-query typical.
  const highQueries = Math.max(searchQueries, count(maxQueries));
  const highAddOns = highQueries * addOns.search + attachmentCredits;
  const highInput = count(inputTokens) + (highQueries > 0
    ? Math.max(count(groundingTokens), count(maxGroundingTokens)) : 0);
  return {
    inputCredits: tokenCredits(effectiveInputTokens, engine.tier),
    low: computeCreditsExact(effectiveInputTokens, engine.tier, addOnCredits),
    high: computeCreditsExact(
      highInput + outputTokens + reasoningAllowance, engine.tier, highAddOns
    ),
    outputTokens,
    reasoningAllowance,
    searchCredits,
    attachmentCredits
  };
}

export function getAttachmentSurcharge(files = []) {
  return files.reduce((sum, file) => sum + (file.type?.startsWith("image/") ? addOns.image : addOns.document), 0);
}

export function calculateUsageCredits({
  tier = "lite", thinkingLevel = "off", promptTokens = null, completionTokens = null,
  totalTokens = null, thinkingTokens = 0, reasoningIncluded = false, inputText = "", outputText = "",
  attachments = [], searches = 0, generatedImages = 0, generatedImageCredits = null, documents = 0, executed = true, fallbackTokens = 0,
  // r183 halal/fair billing (owner-approved 2027-01-02): JEVEXA's own
  // system/developer instructions are NEVER charged to the user. The
  // caller passes its estimate of the system-instruction tokens inside
  // the provider prompt count; settlement bills only the user's
  // message + conversation history + saved context + the reply
  // (output/reasoning tokens always bill in full, so a huge reply can
  // never become free). fallbackTokens must likewise be billable-only.
  excludedPromptTokens = 0
} = {}) {
  const modelMultiplier = rates[resolveTier(tier)];
  const pair = count(promptTokens) === promptTokens && count(completionTokens) === completionTokens;
  // Provider totals include reasoning. OpenAI-compatible completion counts
  // already include it, while Gemini reports separate candidate and thought counts.
  const measured = count(totalTokens) > 0 || pair;
  const excluded = count(excludedPromptTokens);
  // Billable prompt = provider prompt minus JEVEXA system instructions,
  // floored at the user's own input estimate so their message always
  // counts even if a provider under-reports the prompt.
  const billablePromptTokens = pair
    ? Math.max(0, promptTokens - excluded, Math.min(promptTokens, estimateTokens(inputText)))
    : null;
  // Provider omitting usage must not make user/history/attachment
  // tokens free — caller passes billable-only fallbackTokens; a known
  // promptTokens is never discarded for a missing completion.
  const estimated = Math.max(estimateTokens(inputText, outputText), count(fallbackTokens),
    (billablePromptTokens ?? Math.max(0, count(promptTokens) - excluded)) + estimateTokens(outputText));
  const rawTokens = count(totalTokens) || (pair ? promptTokens + completionTokens
    : estimated + excluded) + (reasoningIncluded ? 0 : count(thinkingTokens));
  // Reasoning bills once: when a provider total is present, only the
  // part of thinkingTokens beyond prompt+completion is added (Gemini
  // total = prompt+candidate+thoughts; OpenAI completion already
  // includes reasoning and reasoningIncluded says so).
  const thinkingBillable = reasoningIncluded ? 0
    : pair && count(totalTokens) > 0
      ? Math.max(0, Math.min(count(thinkingTokens), totalTokens - promptTokens - completionTokens))
      : count(thinkingTokens);
  const tokens = pair
    ? billablePromptTokens + completionTokens + thinkingBillable
    : count(totalTokens) > 0
      ? Math.max(count(completionTokens) + thinkingBillable, rawTokens - excluded,
          estimateTokens(inputText) + count(completionTokens) + thinkingBillable)
      : estimated + thinkingBillable;
  // Image generation settles EXACTLY flat (Standard 12 / Quality 45,
  // owner-approved 2026-12-26): no tokens x multiplier, no attachment
  // surcharge, no search add-on on top. totalTokens reports 0 so the
  // SQL settle floor (calc_credits(tokens, rate, extra)) also lands
  // exactly on 12/45; the provider's own token count is preserved in
  // providerTokens for telemetry only, never billed.
  const flatImageCredits = generatedImageCredits === null
    ? count(generatedImages) * IMAGE_GENERATION_CREDITS.standard
    : count(generatedImageCredits);
  if (count(generatedImages) > 0 || flatImageCredits > 0) {
    if (executed && ![IMAGE_GENERATION_CREDITS.standard, IMAGE_GENERATION_CREDITS.quality].includes(flatImageCredits)) {
      throw new RangeError(`Invalid flat image credits: ${flatImageCredits}`);
    }
    return { credits: executed ? flatImageCredits : 0, totalTokens: 0, providerTokens: rawTokens,
      promptTokens, completionTokens, thinkingTokens: count(thinkingTokens),
      billablePromptTokens, excludedPromptTokens: excluded,
      measured, tier, thinkingLevel, modelMultiplier,
      attachmentSurcharge: 0, extraSurcharge: flatImageCredits, flatImageCredits };
  }
  const attachmentSurcharge = getAttachmentSurcharge(attachments) + count(documents) * addOns.document;
  const extraSurcharge = count(searches) * addOns.search;
  const addOnCredits = attachmentSurcharge + extraSurcharge;
  const credits = executed ? computeCreditsExact(tokens, tier, addOnCredits) : 0;
  // totalTokens = BILLABLE tokens (SQL settle floor uses it);
  // providerTokens = raw provider count incl. free system instructions.
  return { credits, totalTokens: tokens, providerTokens: rawTokens, promptTokens, completionTokens, thinkingTokens: count(thinkingTokens),
    billablePromptTokens, excludedPromptTokens: excluded,
    measured, tier, thinkingLevel, modelMultiplier, attachmentSurcharge, extraSurcharge };
}
