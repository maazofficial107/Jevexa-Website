// The Worker and composer use this same function. Only a successful execution
// supplies billable actions. Estimates never reserve or deduct credits.
export const rates = Object.freeze({ lite: 1, pro: 2.5, max: 8, ultra: 8 });
export const addOns = Object.freeze({ search: 2, image: 2, document: 1 });
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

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
  const credits = executed ? Math.max(0.1, Number(((tokens / 1000) * modelMultiplier + addOnCredits).toFixed(2))) : 0;
  return { credits, totalTokens: tokens, promptTokens, completionTokens, thinkingTokens: count(thinkingTokens),
    measured, tier, thinkingLevel, modelMultiplier, attachmentSurcharge, extraSurcharge };
}
