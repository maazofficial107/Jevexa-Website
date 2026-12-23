// The Worker and composer use this same function. Only a successful execution
// supplies billable actions. Estimates never reserve or deduct credits.
// Rates/add-ons derive from platform-config.mjs (single source of truth);
// values are unchanged: Core 1 / Pro 2.5 / Deep 8 / Deep Ultra 8,
// search +2, image +2, document +1.
import { ACTIVE_ENGINES, CREDIT_FORMULA } from "./platform-config.mjs";

export const rates = Object.freeze(Object.fromEntries(
  ACTIVE_ENGINES.map(engine => [engine.tier, engine.multiplier])
));
const rateTenths = Object.freeze(Object.fromEntries(
  ACTIVE_ENGINES.map(engine => [engine.tier, BigInt(Math.round(engine.multiplier * 10))])
));
export const addOns = CREDIT_FORMULA.addOns;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

// Exact integer-scaled half-away-from-zero rounding to 0.01 credits (matches
// PostgreSQL numeric round(..., 2) and avoids binary floating-point drift).
export function computeCreditsExact(tokens, tier = "lite", addOnCredits = 0) {
  const safeTokens = count(tokens);
  const safeAddOns = count(addOnCredits);
  const multTenths = Object.hasOwn(rateTenths, tier) ? rateTenths[tier] : rateTenths.lite;
  // (tokens / 1000) * (multTenths / 10) * 100 hundredths = (tokens * multTenths) / 100 hundredths.
  const numerator = BigInt(safeTokens) * multTenths;
  const tokenHundredths = (numerator + 50n) / 100n;
  const totalHundredths = tokenHundredths + BigInt(safeAddOns) * 100n;
  const clampedHundredths = totalHundredths < 10n ? 10n : totalHundredths;
  return Number(clampedHundredths) / 100;
}

export const estimateTokens = (...parts) => Math.ceil(parts.reduce((n, text) => n + text.length, 0) / 4);

export function getAttachmentSurcharge(files = []) {
  return files.reduce((sum, file) => sum + (file.type?.startsWith("image/") ? addOns.image : addOns.document), 0);
}

export function calculateUsageCredits({
  tier = "lite", thinkingLevel = "off", promptTokens = null, completionTokens = null,
  totalTokens = null, thinkingTokens = 0, reasoningIncluded = false, inputText = "", outputText = "",
  attachments = [], searches = 0, generatedImages = 0, documents = 0, executed = true
} = {}) {
  const modelMultiplier = Object.hasOwn(rates, tier) ? rates[tier] : rates.lite;
  const pair = count(promptTokens) === promptTokens && count(completionTokens) === completionTokens;
  // Provider totals include reasoning. OpenAI-compatible completion counts
  // already include it, while Gemini reports separate candidate and thought counts.
  const measured = count(totalTokens) > 0 || pair;
  const tokens = count(totalTokens) || (pair ? promptTokens + completionTokens
    : estimateTokens(inputText, outputText)) + (reasoningIncluded ? 0 : count(thinkingTokens));
  const attachmentSurcharge = getAttachmentSurcharge(attachments) + count(documents) * addOns.document;
  const extraSurcharge = count(searches) * addOns.search + count(generatedImages) * addOns.image;
  const addOnCredits = attachmentSurcharge + extraSurcharge;
  const credits = executed ? computeCreditsExact(tokens, tier, addOnCredits) : 0;
  return { credits, totalTokens: tokens, promptTokens, completionTokens, thinkingTokens: count(thinkingTokens),
    measured, tier, thinkingLevel, modelMultiplier, attachmentSurcharge, extraSurcharge };
}
