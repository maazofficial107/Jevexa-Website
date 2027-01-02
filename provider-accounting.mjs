/**
 * provider-accounting.mjs — internal provider cost accounting and
 * capability reporting for JEVEXA (P1-03, P1-04, P2-05, P2-06, P2-08).
 *
 * SCOPE / NON-GOALS
 * -----------------
 * Telemetry and finance reporting ONLY. Nothing here charges customers,
 * changes credit prices, or alters settlement. Customer charges stay
 * exactly as credit-policy.mjs / the database define them; this module
 * only makes the *internal* provider-cost picture honest:
 *
 *   - Gemini reports thought tokens separately from candidate tokens,
 *     so billable output = candidates + thoughts.
 *   - OpenAI-compatible providers (Groq, OpenRouter, OpenAI) report
 *     completion_tokens that ALREADY include reasoning tokens, so
 *     billable output = completion_tokens (reasoning is a breakdown of
 *     it, never added again — the P2-05 double count).
 *   - Every provider attempt (including retries and failures) is a row,
 *     so retry expense is neither lost nor double counted (P2-08).
 *   - Reasoning/search capability claims describe the *configured*
 *     effort/tool evidence in the trace. A provider accepting a
 *     thinkingConfig / reasoning effort does NOT prove a specific
 *     amount of internal reasoning happened, and this module never
 *     claims otherwise (P1-03).
 *   - Search is only "grounded" with BOTH provider query evidence AND
 *     at least one valid grounding source URL on the delivering
 *     attempt (P1-04).
 *   - Unknown usage/cost stays unknown (null), never a false zero, and
 *     a margin with unknown direct expense is never "healthy" (P2-06).
 *
 * No dependencies beyond studio-truth.mjs (plan price truth). Safe to
 * import from the Worker: no Node APIs and no throwing on the request
 * path except reconcilePeriod(), which is an offline/reporting helper
 * and deliberately rejects malformed financial input. The single I/O
 * exception is the durable finance-ledger write at the bottom of this
 * file: flagged OFF by default (FINANCE_LEDGER_WRITE_ENABLED), batch
 * insert via Supabase REST, counts/costs/unit-price snapshot only,
 * and fail-soft — it can never break a customer request.
 */
import { PLANS_TRUTH, BOOST_PACKS } from "./studio-truth.mjs";
import { detectTelemetryGaps } from "./worker-reliability.mjs";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

/**
 * Binding (lowest) gross revenue per credit: Ultra annual
 * $470 / 180,000 credits ≈ $0.002611. Derived from studio-truth so a
 * plan-price change flows through; equals 470/180000 today.
 */
export const BINDING_USD_PER_CREDIT =
  PLANS_TRUTH.ultra.annualPrice / PLANS_TRUTH.ultra.annualCredits;

/** Canonical reasoning levels, weakest to strongest. */
export const REASONING_LEVELS = Object.freeze([
  "instant", "low", "medium", "high", "maximum"
]);

const REASONING_ALIASES = Object.freeze({
  off: "instant", none: "instant", minimal: "instant",
  standard: "medium", max: "maximum"
});

/** Gross-margin target: direct costs must stay within 40% of net. */
export const MARGIN_TARGET = 0.6;
export const DIRECT_COST_BUDGET_FRACTION = 0.4;

const SUCCESS_OUTCOMES = new Set([
  "success", "succeeded", "ok", "completed", "complete", "http_200", "200"
]);
const NOT_DISPATCHED_OUTCOMES = new Set([
  "not_dispatched", "not-dispatched", "skipped", "never_sent"
]);

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);

/** A token count is known only if it is a finite, non-negative number.
 *  Missing / null / NaN / negative / non-numeric => null (unknown),
 *  which is deliberately distinct from a reported 0. */
function tokenOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

/** A money/price figure: finite and >= 0, else null. */
function moneyOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export function canonicalReasoning(level) {
  if (typeof level !== "string") return null;
  const raw = level.trim().toLowerCase();
  const mapped = REASONING_ALIASES[raw] || raw;
  return REASONING_LEVELS.includes(mapped) ? mapped : null;
}

const reasoningRank = level => REASONING_LEVELS.indexOf(level);

let fallbackIdCounter = 0;
function newId(prefix) {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through */ }
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter}-` +
    Math.random().toString(36).slice(2, 10);
}

/** Keep only numeric fields of a raw usage object (bounded, shallow,
 *  one level of nesting) so telemetry never carries provider payloads,
 *  prompts, or credentials. */
export function sanitizeUsage(raw) {
  if (!isObj(raw)) return null;
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else if (isObj(value)) {
      const nested = {};
      for (const [k2, v2] of Object.entries(value)) {
        if (typeof v2 === "number" && Number.isFinite(v2)) nested[k2] = v2;
      }
      if (Object.keys(nested).length) out[key] = nested;
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Valid http(s) source URLs from strings or {url|uri} objects, deduped. */
export function validSourceUrls(sources) {
  if (!Array.isArray(sources)) return [];
  const seen = new Set();
  const out = [];
  for (const item of sources) {
    const raw = typeof item === "string" ? item : (item?.url ?? item?.uri);
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 1000) continue;
    let url;
    try { url = new URL(trimmed); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    const href = url.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    out.push(href);
  }
  return out;
}

/** Deduped non-empty query strings (cumulative SSE chunks repeat them). */
function normalizeQueries(queries) {
  if (!Array.isArray(queries)) return [];
  const seen = new Set();
  const out = [];
  for (const q of queries) {
    if (typeof q !== "string") continue;
    const trimmed = q.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* normalizeUsage (P2-05)                                              */
/* ------------------------------------------------------------------ */

function providerFamily(provider, raw) {
  const p = String(provider || "").trim().toLowerCase();
  if (p === "gemini" || p === "google" || p.startsWith("gemini")) return "gemini";
  if (["groq", "openrouter", "openai", "openai-compatible", "anthropic",
       "xai", "mistral", "together", "deepseek"].includes(p)) return "openai";
  // Unknown provider: infer from the shape actually reported.
  if (isObj(raw)) {
    if ("promptTokenCount" in raw || "candidatesTokenCount" in raw ||
        "thoughtsTokenCount" in raw || "usageMetadata" in raw) return "gemini";
    if ("prompt_tokens" in raw || "completion_tokens" in raw ||
        "usage" in raw) return "openai";
  }
  return p || "unknown";
}

/**
 * normalizeUsage(provider, raw)
 *
 * `raw` may be the usage object itself, a full provider response
 * ({usageMetadata} for Gemini, {usage} for OpenAI-compatible), or the
 * Worker's extracted triple {promptTokens, completionTokens,
 * thinkingTokens, reasoningIncluded?}.
 *
 * Returns {
 *   provider, family,
 *   inputTokens,    // prompt tokens; cached tokens are a subset
 *   outputTokens,   // BILLABLE output: Gemini candidates+thoughts;
 *                   // OpenAI-compatible completion (reasoning included)
 *   reasoningTokens,// breakdown only; subset of outputTokens
 *   cachedTokens,   // breakdown only; subset of inputTokens
 *   toolTokens,     // Gemini toolUsePromptTokenCount, else null/0
 *   totalTokens,    // reported total, or input+output(+tool) if derivable
 *   complete,       // input AND output both known (cost is computable)
 *   unknownFields,  // canonical names that were missing/invalid
 *   derivedFields,  // fields arithmetically derived from a reported total
 *   warnings        // inconsistent breakdowns (e.g. reasoning > output)
 * }
 * Unknown components are null — never silently zero. A reported 0 is
 * known and stays 0. Total-only usage is incomplete: the input/output
 * split (and therefore cost) is genuinely unknown.
 */
export function normalizeUsage(provider, raw) {
  const family = providerFamily(provider, raw);
  const warnings = [];
  const derivedFields = [];

  // Unwrap full responses.
  let usage = isObj(raw) ? raw : null;
  if (usage && isObj(usage.usageMetadata)) usage = usage.usageMetadata;
  else if (usage && isObj(usage.usage)) usage = usage.usage;

  let input = null, output = null, reasoning = null,
      cached = null, tool = null, total = null;

  if (usage && ("promptTokens" in usage || "completionTokens" in usage)) {
    // Worker-extracted triple. completionTokens is Gemini candidates
    // (thoughts separate) or OpenAI-compatible completion (reasoning
    // included) unless reasoningIncluded says otherwise explicitly.
    input = tokenOrNull(usage.promptTokens);
    const completion = tokenOrNull(usage.completionTokens);
    reasoning = tokenOrNull(usage.thinkingTokens ?? usage.reasoningTokens);
    cached = tokenOrNull(usage.cachedTokens);
    tool = tokenOrNull(usage.toolTokens);
    total = tokenOrNull(usage.totalTokens);
    const included = typeof usage.reasoningIncluded === "boolean"
      ? usage.reasoningIncluded
      : family !== "gemini";
    if (completion !== null) {
      output = included ? completion
        : (reasoning !== null ? completion + reasoning : null);
    }
  } else if (family === "gemini") {
    const u = usage || {};
    input = tokenOrNull(u.promptTokenCount);
    const candidates = tokenOrNull(u.candidatesTokenCount);
    reasoning = tokenOrNull(u.thoughtsTokenCount);
    cached = tokenOrNull(u.cachedContentTokenCount);
    tool = tokenOrNull(u.toolUsePromptTokenCount);
    total = tokenOrNull(u.totalTokenCount);
    // Thoughts are reported separately and billed as output.
    if (candidates !== null && reasoning !== null) {
      output = candidates + reasoning;
    } else if (candidates !== null && total !== null && input !== null &&
               tool !== null) {
      // Exactly one component unknown: derive thoughts from the total
      // (Gemini total = prompt + candidates + thoughts + tool-use).
      const thoughts = total - input - candidates - tool;
      if (thoughts >= 0) {
        reasoning = thoughts;
        output = candidates + thoughts;
        derivedFields.push("reasoningTokens", "outputTokens");
      }
    }
    if (output === null && total !== null && input !== null && tool !== null &&
        candidates === null && reasoning === null) {
      const derived = total - input - tool;
      if (derived >= 0) {
        output = derived;
        derivedFields.push("outputTokens");
      }
    }
  } else {
    // OpenAI-compatible (Groq / OpenRouter / OpenAI / ...).
    const u = usage || {};
    input = tokenOrNull(u.prompt_tokens ?? u.input_tokens);
    const completion = tokenOrNull(u.completion_tokens ?? u.output_tokens);
    reasoning = tokenOrNull(
      u.completion_tokens_details?.reasoning_tokens ??
      u.output_tokens_details?.reasoning_tokens ??
      u.reasoning_tokens
    );
    cached = tokenOrNull(
      u.prompt_tokens_details?.cached_tokens ??
      u.input_tokens_details?.cached_tokens ??
      u.cached_tokens
    );
    tool = tokenOrNull(u.tool_tokens);
    total = tokenOrNull(u.total_tokens);
    // completion_tokens already includes reasoning — do NOT add it.
    output = completion;
    if (output === null && total !== null && input !== null) {
      const derived = total - input;
      if (derived >= 0) {
        output = derived;
        derivedFields.push("outputTokens");
      }
    }
    if (input === null && total !== null && output !== null) {
      const derived = total - output;
      if (derived >= 0) {
        input = derived;
        derivedFields.push("inputTokens");
      }
    }
  }

  if (total === null && input !== null && output !== null) {
    total = input + output + (family === "gemini" ? (tool ?? 0) : 0);
    derivedFields.push("totalTokens");
  }

  if (reasoning !== null && output !== null && reasoning > output) {
    warnings.push("reasoningTokens exceeds outputTokens");
  }
  if (cached !== null && input !== null && cached > input) {
    warnings.push("cachedTokens exceeds inputTokens");
  }

  const fields = {
    inputTokens: input, outputTokens: output, reasoningTokens: reasoning,
    cachedTokens: cached, toolTokens: tool, totalTokens: total
  };
  const unknownFields = Object.entries(fields)
    .filter(([, v]) => v === null).map(([k]) => k);

  return {
    provider: String(provider || "unknown").toLowerCase(),
    family,
    ...fields,
    complete: input !== null && output !== null,
    unknownFields,
    derivedFields,
    warnings
  };
}

/* ------------------------------------------------------------------ */
/* estimateCost (P2-05 / P2-06)                                        */
/* ------------------------------------------------------------------ */

/**
 * estimateCost(normalized, pricing) -> USD number | null
 *
 * pricing (per million tokens unless noted), either naming style:
 *   { inputPerMillion, outputPerMillion, cachedPerMillion?,
 *     toolPerMillion?, searchPerQuery? }
 *   { in, out, cached?, tool?, search? }        // Worker price table
 *
 * Semantics:
 *   - Incomplete/unknown usage => null (never a false $0).
 *   - Cached tokens are a subset of input: they are billed at
 *     cachedPerMillion when supplied, otherwise at the input rate
 *     (no assumed discount). If a distinct cached price IS supplied
 *     but the cached count is unknown, the split is unknowable => null.
 *   - Gemini tool-use tokens, when reported > 0, are billed at
 *     toolPerMillion or, by default, the input rate (they are
 *     prompt-like; billing them avoids silently understating cost).
 *     Whether a given Gemini model already includes them in
 *     promptTokenCount must be re-verified per model — see report.
 *   - Search is included only when normalized carries an explicit
 *     query count (searchQueries / queryCount / queries array);
 *     finishAttempt() adds search cost itself. Token-only callers
 *     therefore never double count search. An explicit query count
 *     > 0 with NO search price configured is unknown cost (null),
 *     never a silently omitted $0 search expense.
 *   - Invalid pricing => null.
 * Result is unrounded; format at the reporting layer.
 */
export function estimateCost(normalized, pricing) {
  if (!isObj(normalized) || !normalized.complete) return null;
  const input = tokenOrNull(normalized.inputTokens);
  const output = tokenOrNull(normalized.outputTokens);
  if (input === null || output === null) return null;
  if (!isObj(pricing)) return null;

  const inPrice = moneyOrNull(pricing.inputPerMillion ?? pricing.in);
  const outPrice = moneyOrNull(pricing.outputPerMillion ?? pricing.out);
  if (inPrice === null || outPrice === null) return null;

  const cachedPriceRaw = pricing.cachedPerMillion ?? pricing.cached;
  const cachedPrice = cachedPriceRaw === undefined || cachedPriceRaw === null
    ? null : moneyOrNull(cachedPriceRaw);
  if (cachedPriceRaw !== undefined && cachedPriceRaw !== null &&
      cachedPrice === null) return null;

  let cost = (output / 1e6) * outPrice;
  if (cachedPrice !== null && cachedPrice !== inPrice) {
    const cached = tokenOrNull(normalized.cachedTokens);
    if (cached === null) return null; // split unknowable at distinct price
    const cachedBilled = Math.min(cached, input);
    cost += ((input - cachedBilled) / 1e6) * inPrice +
            (cachedBilled / 1e6) * cachedPrice;
  } else {
    cost += (input / 1e6) * inPrice;
  }

  const tool = tokenOrNull(normalized.toolTokens);
  if (tool !== null && tool > 0) {
    const toolPriceRaw = pricing.toolPerMillion ?? pricing.tool;
    const toolPrice = toolPriceRaw === undefined || toolPriceRaw === null
      ? inPrice : moneyOrNull(toolPriceRaw);
    if (toolPrice === null) return null;
    cost += (tool / 1e6) * toolPrice;
  }

  const searchPriceRaw = pricing.searchPerQuery ?? pricing.search;
  const queryCount = tokenOrNull(normalized.searchQueries ?? normalized.queryCount) ??
    (Array.isArray(normalized.queries) ? normalized.queries.length : null);
  if (queryCount !== null && queryCount > 0) {
    if (searchPriceRaw === undefined || searchPriceRaw === null) return null;
    const searchPrice = moneyOrNull(searchPriceRaw);
    if (searchPrice === null) return null;
    cost += queryCount * searchPrice;
  }

  return cost;
}

/* ------------------------------------------------------------------ */
/* Attempt tracing (P2-08)                                             */
/* ------------------------------------------------------------------ */

/**
 * attemptTrace(plan | {plan, requestId, service})
 * One trace per logical customer request; every provider attempt
 * (first try, fallback, retry) appends exactly one row.
 */
export function attemptTrace(planOrOptions = {}) {
  const opts = isObj(planOrOptions) ? planOrOptions : { plan: planOrOptions };
  const trace = {
    traceId: opts.traceId || newId("trace"),
    plan: typeof opts.plan === "string" && opts.plan ? opts.plan : "free",
    requestId: opts.requestId ?? null,
    service: opts.service ?? null,
    startedAt: new Date().toISOString(),
    attempts: [],
    summary() { return traceSummary(trace); }
  };
  return trace;
}

function normalizeSearchInput(search, queries, sources) {
  const detail = {
    requested: false, attempted: false, executed: false,
    validResults: false, rejected: false, failed: false, sources: []
  };
  if (search === true) {
    detail.requested = true;
    detail.attempted = true;
  } else if (isObj(search)) {
    detail.requested = search.requested === true || search.attempted === true;
    detail.attempted = search.attempted === true || search.requested === true;
    detail.executed = search.executed === true;
    detail.rejected = search.rejected === true;
    detail.failed = search.failed === true;
    detail.sources = validSourceUrls(search.sources ?? search.groundingSources);
  }
  const extraSources = validSourceUrls(sources);
  if (extraSources.length) {
    detail.sources = [...new Set([...detail.sources, ...extraSources])];
  }
  const queryList = normalizeQueries(queries);
  if (queryList.length) detail.executed = true;
  detail.validResults = queryList.length > 0 && detail.sources.length > 0;
  return detail;
}

/**
 * beginAttempt(trace, provider, model, requestId, service, unit, options?)
 * Also accepts beginAttempt(trace, {provider, model, requestId, service,
 * unit/pricing, reasoning, search, queries, sources, attemptId, plan,
 * startedAt, retryReason}).
 *
 * `unit` is the pricing unit for the model (Worker table shape
 * {in, out, search} or estimateCost shape). Call this immediately
 * before dispatch; attempts that never reach the provider should be
 * finished with outcome "not_dispatched" so they cost a true $0 and
 * are distinguishable from billable calls.
 *
 * Returns a handle { row, trace, close(result), finalize(result) }.
 * row fields: attemptId, attemptNumber, traceId, requestId, provider,
 * model, service, plan, startedAt, finishedAt, durationMs, reasoning
 * (config as configured, or null), search (detail object), queries
 * (deduped strings), queryCount, sources (valid URLs), httpStatus,
 * usage (raw numeric only), normalized, outcome, estimatedCostUsd
 * (null until finished / when unknown), tokenCostUsd, searchCostUsd,
 * reconciliationRequired, retryReason.
 */
export function beginAttempt(trace, provider, model, requestId, service, unit, options = {}) {
  if (!isObj(trace) || !Array.isArray(trace.attempts)) {
    throw new TypeError("beginAttempt requires a trace from attemptTrace()");
  }
  let opts = isObj(options) ? options : {};
  if (isObj(provider)) {
    opts = { ...provider, ...opts };
    provider = opts.provider;
    model = opts.model;
    requestId = opts.requestId;
    service = opts.service;
    unit = opts.unit ?? opts.pricing;
  }
  const pricing = isObj(unit) ? unit : (isObj(opts.pricing) ? opts.pricing : null);
  const queries = normalizeQueries(opts.queries);
  const queryCount = queries.length ||
    (tokenOrNull(opts.queryCount ?? opts.searchCount) ?? 0);
  const search = normalizeSearchInput(
    opts.search, queries, opts.sources ?? opts.groundingSources);
  if (queryCount > 0) search.executed = true;
  search.validResults = queryCount > 0 && search.sources.length > 0;

  const previous = trace.attempts[trace.attempts.length - 1]?.row;
  const startedAtMs = typeof opts.startedAt === "number"
    ? opts.startedAt
    : (opts.startedAt ? Date.parse(opts.startedAt) : Date.now());

  const row = {
    attemptId: opts.attemptId || newId("attempt"),
    attemptNumber: trace.attempts.length + 1,
    traceId: trace.traceId,
    requestId: requestId ?? trace.requestId ?? null,
    provider: String(provider || "unknown").toLowerCase(),
    model: typeof model === "string" && model ? model : "unknown",
    service: service ?? trace.service ?? "ai_chat",
    plan: opts.plan ?? trace.plan,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: null,
    durationMs: null,
    reasoning: opts.reasoning ?? opts.reasoningConfig ?? opts.thinkingConfig ?? null,
    search,
    queries,
    queryCount,
    sources: search.sources,
    httpStatus: null,
    actualModel: null,
    modelMismatch: false,
    failureKind: null,
    retryAfterMs: null,
    usage: null,
    normalized: null,
    outcome: "pending",
    estimatedCostUsd: null,
    tokenCostUsd: null,
    searchCostUsd: null,
    reconciliationRequired: false,
    retryReason: opts.retryReason ??
      (previous ? (previous.outcome !== "pending" ? previous.outcome : "retry") : null),
    pricing
  };

  const attempt = {
    row,
    trace,
    close(result = {}) { return finishAttempt(attempt, result); },
    finalize(result = {}) { return finishAttempt(attempt, result); }
  };
  trace.attempts.push(attempt);
  return attempt;
}

/**
 * finishAttempt(attempt, {outcome, httpStatus, usage, pricing, search,
 * queries, queryCount, sources, reasoning, retryReason, finishedAt})
 *
 * Idempotent: finishing an already-finished attempt returns the row
 * unchanged, so finally-blocks and duplicate callbacks cannot
 * double count. estimatedCostUsd includes token cost + search cost
 * for THIS attempt; it is null (and reconciliationRequired true) when
 * usage is missing/incomplete on a dispatched attempt — a timeout may
 * still have been billed by the provider. outcome "not_dispatched"
 * is the only true-$0 finish.
 */
export function finishAttempt(attempt, result = {}) {
  const row = attempt?.row ?? attempt;
  if (!isObj(row)) throw new TypeError("finishAttempt requires an attempt handle or row");
  if (row.outcome !== "pending" && row.finishedAt !== null) return row;

  const r = isObj(result) ? result : {};
  const finishedAtMs = typeof r.finishedAt === "number"
    ? r.finishedAt
    : (r.finishedAt ? Date.parse(r.finishedAt) : Date.now());
  const startedAtMs = Date.parse(row.startedAt);

  row.outcome = typeof r.outcome === "string" && r.outcome
    ? r.outcome
    : (typeof r.httpStatus === "number"
        ? (r.httpStatus >= 200 && r.httpStatus < 300 ? "success" : `http_${r.httpStatus}`)
        : "success");
  row.httpStatus = typeof r.httpStatus === "number" ? r.httpStatus : row.httpStatus;
  row.finishedAt = new Date(finishedAtMs).toISOString();
  row.durationMs = Number.isFinite(startedAtMs)
    ? Math.max(0, finishedAtMs - startedAtMs) : null;
  if (r.reasoning !== undefined) row.reasoning = r.reasoning;
  if (r.retryReason !== undefined) row.retryReason = r.retryReason;
  // Observability (B06 silent demotion / B07 invalid model): the model
  // the provider says actually served, a mismatch flag against the
  // requested model, the classified failure kind and any bounded
  // Retry-After. Metadata only; never changes pricing or settlement.
  if (typeof r.actualModel === "string" && r.actualModel) {
    row.actualModel = r.actualModel.slice(0, 120);
    row.modelMismatch = row.actualModel.toLowerCase() !== String(row.model || "").toLowerCase();
  }
  if (typeof r.failureKind === "string" && r.failureKind) {
    row.failureKind = r.failureKind.slice(0, 48);
  }
  if (Number.isFinite(r.retryAfterMs) && r.retryAfterMs >= 0) {
    row.retryAfterMs = Math.min(60_000, Math.round(r.retryAfterMs));
  }
  if (isObj(r.pricing)) row.pricing = r.pricing;

  if (r.queries !== undefined || r.queryCount !== undefined ||
      r.searchCount !== undefined) {
    const queries = normalizeQueries(r.queries);
    if (queries.length) row.queries = queries;
    row.queryCount = row.queries.length ||
      (tokenOrNull(r.queryCount ?? r.searchCount) ?? row.queryCount);
  }
  if (r.search !== undefined || r.sources !== undefined ||
      r.groundingSources !== undefined) {
    const merged = normalizeSearchInput(
      r.search === undefined ? row.search : r.search,
      row.queries, r.sources ?? r.groundingSources);
    // Preserve evidence already recorded at begin time.
    merged.requested = merged.requested || row.search.requested;
    merged.attempted = merged.attempted || row.search.attempted;
    merged.sources = [...new Set([...row.search.sources, ...merged.sources])];
    row.search = merged;
  }
  if (row.queryCount > 0) row.search.executed = true;
  row.sources = row.search.sources;
  row.search.validResults = row.queryCount > 0 && row.sources.length > 0;

  if (NOT_DISPATCHED_OUTCOMES.has(row.outcome)) {
    row.usage = sanitizeUsage(r.usage);
    row.normalized = normalizeUsage(row.provider, r.usage ?? null);
    row.tokenCostUsd = 0;
    row.searchCostUsd = 0;
    row.estimatedCostUsd = 0;
    row.reconciliationRequired = false;
    return row;
  }

  row.usage = sanitizeUsage(
    isObj(r.usage) && isObj(r.usage.usageMetadata) ? r.usage.usageMetadata
    : isObj(r.usage) && isObj(r.usage.usage) ? r.usage.usage
    : r.usage);
  row.normalized = normalizeUsage(row.provider, r.usage ?? null);
  row.tokenCostUsd = estimateCost(row.normalized, row.pricing);

  const searchPriceRaw = row.pricing?.searchPerQuery ?? row.pricing?.search;
  if (row.queryCount > 0) {
    const searchPrice = moneyOrNull(searchPriceRaw);
    row.searchCostUsd = searchPrice === null
      ? null : row.queryCount * searchPrice;
  } else {
    row.searchCostUsd = 0;
  }

  row.estimatedCostUsd =
    row.tokenCostUsd === null || row.searchCostUsd === null
      ? null
      : row.tokenCostUsd + row.searchCostUsd;
  row.reconciliationRequired =
    row.estimatedCostUsd === null || !row.normalized.complete;
  return row;
}

/** Rows from a trace / attempt handles / plain rows, deduped by
 *  attemptId (a finished row wins over a pending duplicate). */
function dedupeRows(items) {
  const byId = new Map();
  const noId = [];
  let duplicatesRemoved = 0;
  for (const item of items || []) {
    const row = item?.row ?? item;
    if (!isObj(row)) continue;
    if (!row.attemptId) { noId.push(row); continue; }
    const existing = byId.get(row.attemptId);
    if (!existing) { byId.set(row.attemptId, row); continue; }
    duplicatesRemoved += 1;
    const existingFinished = existing.outcome && existing.outcome !== "pending";
    const rowFinished = row.outcome && row.outcome !== "pending";
    if (rowFinished && !existingFinished) byId.set(row.attemptId, row);
  }
  return { rows: [...byId.values(), ...noId], duplicatesRemoved };
}

function rowsOf(traceOrRows) {
  if (Array.isArray(traceOrRows)) return traceOrRows;
  if (isObj(traceOrRows) && Array.isArray(traceOrRows.attempts)) {
    return traceOrRows.attempts;
  }
  return [];
}

const isSuccessRow = row =>
  SUCCESS_OUTCOMES.has(String(row?.outcome || "").toLowerCase());

/**
 * traceSummary(trace) — deduped totals for one logical request.
 * totalEstimatedCostUsd is null when any dispatched attempt's cost is
 * unknown; knownCostUsd is the sum of what is known. Do NOT also add
 * a legacy provider_cost summary event for the same request — attempt
 * rows already include retries and search.
 */
export function traceSummary(trace) {
  const { rows, duplicatesRemoved } = dedupeRows(rowsOf(trace));
  let knownCostUsd = 0, unknownCostCount = 0, successCount = 0;
  let inputTokens = 0, outputTokens = 0, searchQueries = 0;
  for (const row of rows) {
    if (isSuccessRow(row)) successCount += 1;
    if (typeof row.estimatedCostUsd === "number") {
      knownCostUsd += row.estimatedCostUsd;
    } else if (!NOT_DISPATCHED_OUTCOMES.has(row.outcome)) {
      unknownCostCount += 1;
    }
    if (typeof row.normalized?.inputTokens === "number") {
      inputTokens += row.normalized.inputTokens;
    }
    if (typeof row.normalized?.outputTokens === "number") {
      outputTokens += row.normalized.outputTokens;
    }
    searchQueries += tokenOrNull(row.queryCount) ??
      (Array.isArray(row.queries) ? row.queries.length : 0);
  }
  return {
    traceId: trace?.traceId ?? rows[0]?.traceId ?? null,
    plan: trace?.plan ?? rows[0]?.plan ?? null,
    requestId: trace?.requestId ?? rows[0]?.requestId ?? null,
    attemptCount: rows.length,
    duplicatesRemoved,
    successCount,
    failureCount: rows.length - successCount,
    attempts: rows,
    knownCostUsd,
    unknownCostCount,
    totalEstimatedCostUsd: unknownCostCount > 0 ? null : knownCostUsd,
    reconciliationRequired: unknownCostCount > 0 ||
      rows.some(r => r.reconciliationRequired),
    inputTokens, outputTokens, searchQueries
  };
}

/* ------------------------------------------------------------------ */
/* appliedCapabilities (P1-03 / P1-04)                                 */
/* ------------------------------------------------------------------ */

/**
 * Interpret one attempt's reasoning configuration as the configured
 * level. Returns {level, evidence, capped} or null when there is no
 * usable configuration evidence.
 *   evidence: "budget" | "level" | "effort" | "provider-default" |
 *             "none" | "floor"
 * Effort-only routes (Gemini 3/4 thinkingLevel HIGH, Groq/OpenRouter
 * effort "high") cannot distinguish High from Extended: Extended is
 * capped to High there unless a 6144-token budget is also configured.
 */
function configuredReasoning(row, authorized) {
  const cfg = row?.reasoning ?? row?.reasoningConfig ?? row?.thinkingConfig ??
    row?.thinking ?? null;
  if (cfg === null || cfg === undefined) return null;
  if (typeof cfg === "string") {
    const level = canonicalReasoning(cfg);
    return level ? { level, evidence: "level", capped: false } : null;
  }
  if (!isObj(cfg)) return null;

  if (cfg.stripped === true || cfg.removed === true ||
      cfg.mode === "none" || cfg.mode === "off" || cfg.enabled === false) {
    return { level: "instant", evidence: "none", capped: false };
  }
  if (cfg.mode === "provider-default" || cfg.mode === "default" ||
      cfg.providerDefault === true) {
    return { level: authorized, evidence: "provider-default", capped: false };
  }

  const budget = tokenOrNull(
    cfg.thinkingBudget ?? cfg.budgetTokens ?? cfg.budget ??
    cfg.max_tokens ?? cfg.maxTokens ?? cfg.reasoning?.max_tokens);
  if (budget !== null) {
    const level = budget >= 6144 ? "maximum"
      : budget >= 3072 ? "high"
      : budget >= 1536 ? "medium"
      : budget > 0 ? "low" : "instant";
    return { level, evidence: "budget", capped: false };
  }

  const explicit = canonicalReasoning(
    cfg.level ?? cfg.requestedLevel ?? cfg.appliedLevel ?? cfg.thinking);
  if (explicit) return { level: explicit, evidence: "level", capped: false };

  const thinkingLevel = typeof cfg.thinkingLevel === "string"
    ? cfg.thinkingLevel.trim().toUpperCase() : null;
  if (thinkingLevel) {
    const map = { MINIMAL: "instant", LOW: "low", MEDIUM: "medium", HIGH: "high" };
    const level = map[thinkingLevel];
    if (level) {
      return {
        level, evidence: "level",
        capped: authorized === "maximum" && level === "high"
      };
    }
  }

  const effortRaw = cfg.effort ?? cfg.reasoning_effort ?? cfg.reasoning?.effort;
  const effort = typeof effortRaw === "string"
    ? effortRaw.trim().toLowerCase() : null;
  if (effort) {
    const map = { none: "instant", minimal: "instant", low: "low",
                  medium: "medium", high: "high" };
    const level = map[effort];
    if (level) {
      return {
        level, evidence: "effort",
        capped: authorized === "maximum" && level === "high"
      };
    }
  }
  return null;
}

function rowSearchEvidence(row) {
  const search = isObj(row?.search) ? row.search : null;
  const queries = normalizeQueries(row?.queries);
  const queryCount = queries.length ||
    (tokenOrNull(row?.queryCount ?? row?.searchCount) ?? 0);
  const sources = validSourceUrls(
    row?.sources ?? row?.groundingSources ?? search?.sources);
  return {
    requested: row?.search === true || search?.requested === true ||
      search?.attempted === true,
    attempted: row?.search === true || search?.attempted === true ||
      queryCount > 0 || sources.length > 0,
    rejected: search?.rejected === true || row?.searchRejected === true,
    failed: search?.failed === true || row?.searchFailed === true,
    queries, queryCount, sources,
    grounded: queryCount > 0 && sources.length > 0
  };
}

/**
 * appliedCapabilities(trace, {requestedThinking, authorizedThinking,
 *                              searchRequested, searchAuthorized})
 *
 * Derives what was actually configured/delivered from the trace —
 * specifically from the delivering (last successful) attempt, so a
 * grounded-then-failed attempt cannot make a fallback answer look
 * grounded, and a stripped-reasoning retry cannot keep claiming High.
 *
 * reasoningStatus:
 *   "applied"     explicit level/budget config matches authorized
 *   "configured"  effort-tier / provider-default / floor config matches
 *                 authorized effort (configured, NOT verified internal
 *                 reasoning — providers do not guarantee depth)
 *   "reduced"     delivering attempt configured below authorized
 *                 (includes Extended capped to High on effort routes)
 *   "unavailable" no reasoning config evidence on the delivering
 *                 attempt, reasoning stripped, or no attempt at all
 * appliedReasoning is the configured level, or null when unknowable.
 *
 * searchStatus.state: "off" | "grounded" | "empty" | "failed" |
 * "unavailable" (see module header; grounded needs queries + sources).
 */
export function appliedCapabilities(trace, options = {}) {
  const opts = isObj(options) ? options : {};
  const { rows } = dedupeRows(rowsOf(trace));
  const requestedThinking = canonicalReasoning(
    opts.requestedThinking ?? opts.requestedThinkingLevel) ?? null;
  const authorizedThinking = canonicalReasoning(
    opts.authorizedThinking ?? opts.authorizedThinkingLevel) ??
    requestedThinking ?? "instant";

  const delivering = [...rows].reverse().find(isSuccessRow) ?? null;

  /* --- reasoning --- */
  let appliedReasoning = null;
  let reasoningStatus = "unavailable";
  let reasoningEvidence = null;
  let capped = false;
  if (delivering) {
    const configured = configuredReasoning(delivering, authorizedThinking);
    if (configured) {
      appliedReasoning = configured.level;
      reasoningEvidence = configured.evidence;
      capped = configured.capped;
      if (configured.evidence === "none" &&
          reasoningRank(authorizedThinking) > 0) {
        reasoningStatus = "unavailable";
      } else if (reasoningRank(configured.level) <
                 reasoningRank(authorizedThinking)) {
        reasoningStatus = "reduced";
      } else if (configured.evidence === "budget" ||
                 configured.evidence === "level") {
        // Exact config, or a provider floor above Instant (e.g.
        // Instant mapped to LOW): configured at/above authorized.
        reasoningStatus = reasoningRank(configured.level) >
          reasoningRank(authorizedThinking) ? "configured" : "applied";
      } else {
        reasoningStatus = "configured";
      }
    } else if (authorizedThinking === "instant") {
      // No reasoning parameter is the correct Instant configuration
      // on effort routes (e.g. OpenRouter omits reasoning entirely).
      appliedReasoning = "instant";
      reasoningStatus = "configured";
      reasoningEvidence = "none";
    }
  }

  /* --- search --- */
  const evidence = rows.map(rowSearchEvidence);
  const deliveringEvidence = delivering
    ? rowSearchEvidence(delivering) : null;
  const searchRequested = typeof opts.searchRequested === "boolean"
    ? opts.searchRequested
    : evidence.some(e => e.requested);
  const searchAuthorized = typeof opts.searchAuthorized === "boolean"
    ? opts.searchAuthorized
    : searchRequested;
  const attempted = evidence.some(e => e.attempted);
  const grounded = deliveringEvidence?.grounded === true;
  const queries = deliveringEvidence?.queries.length
    ? deliveringEvidence.queries
    : [...new Set(evidence.flatMap(e => e.queries))];
  const queryCount = deliveringEvidence
    ? deliveringEvidence.queryCount
    : evidence.reduce((n, e) => n + e.queryCount, 0);

  let state;
  if (!searchRequested) state = "off";
  else if (!searchAuthorized) state = "unavailable";
  else if (grounded) state = "grounded";
  else if (delivering) {
    if (deliveringEvidence.attempted) {
      state = deliveringEvidence.failed ? "failed" : "empty";
    } else if (evidence.some(e => e.rejected)) {
      state = "unavailable"; // search tool rejected; fallback delivered
    } else if (evidence.some(e => e.attempted)) {
      state = "failed"; // search attempt errored; fallback delivered
    } else {
      state = "unavailable"; // route never attempted search
    }
  } else {
    state = attempted ? "failed" : "unavailable";
  }

  const degradedCapabilities = [];
  if (reasoningRank(authorizedThinking) > 0 &&
      (reasoningStatus === "reduced" || reasoningStatus === "unavailable")) {
    degradedCapabilities.push("reasoning");
  }
  if (searchRequested && searchAuthorized && state !== "grounded") {
    degradedCapabilities.push("search");
  }

  return {
    requestedThinking,
    authorizedThinking,
    appliedReasoning,
    reasoningStatus,
    reasoning: {
      requested: requestedThinking,
      authorized: authorizedThinking,
      applied: appliedReasoning,
      status: reasoningStatus,
      evidence: reasoningEvidence,
      capped,
      // Configured effort only — never verified internal reasoning.
      verified: false
    },
    searchStatus: {
      requested: searchRequested,
      authorized: searchAuthorized,
      attempted,
      executed: queryCount > 0,
      validResults: state === "grounded",
      queries,
      queryCount,
      // r150 CB-M8: executed queries on the delivering attempt split
      // by grounding, so the Worker can charge +6 per executed query
      // (capped at the reserved amount) even when no usable sources
      // came back — provider search cost was still incurred.
      executedQueryCount: queryCount,
      groundedQueryCount: grounded ? queryCount : 0,
      ungroundedQueryCount: grounded ? 0 : queryCount,
      sources: deliveringEvidence?.sources ?? [],
      state
    },
    degradedCapabilities,
    attemptCount: rows.length,
    deliveringAttemptId: delivering?.attemptId ?? null
  };
}

/* ------------------------------------------------------------------ */
/* rejectedOption (P1-03 / P1-04)                                      */
/* ------------------------------------------------------------------ */

const OPTION_PATTERNS = Object.freeze({
  thinking: /thinking[_ ]?config|thinking[_ ]?level|thinking[_ ]?budget|reasoning[_ ]?effort|reasoning\.effort|reasoning\.max_tokens|reasoning[_ ]?config|\bthinking\b|\breasoning\b/i,
  search: /google[_ ]?search|web[_ ]?search|search[_ ]?tool|grounding|\bsearch\b/i
});
const OPTION_ALIASES = Object.freeze({
  thinking: "thinking", reasoning: "thinking",
  thinkingconfig: "thinking", thinking_config: "thinking",
  search: "search", grounding: "search", websearch: "search",
  googlesearch: "search", google_search: "search", tool: "search",
  tools: "search"
});
// Rejection semantics. Deliberately NOT a bare "invalid": a generic
// HTTP 400 mentioning an unrelated field must not strip a capability.
const REJECTION_PATTERN =
  /unsupported|not supported|does not support|doesn't support|invalid[ _-]?argument|invalid[ _-]?parameter|invalid[ _-]?value|unknown field|unrecognized|not allowed|not permitted|only supported|must be (?:one of|greater|less|at least|at most|between)|out of range|exceeds? (?:the )?(?:maximum|limit)/i;

function collectErrorText(data, depth = 0, out = []) {
  if (depth > 6 || out.length > 40) return out;
  if (typeof data === "string") { out.push(data); return out; }
  if (data instanceof Error) { out.push(data.message); return out; }
  if (Array.isArray(data)) {
    for (const item of data) collectErrorText(item, depth + 1, out);
    return out;
  }
  if (isObj(data)) {
    for (const key of ["message", "code", "status", "param", "field",
                       "type", "error", "details", "detail", "description",
                       "fieldViolations", "violations", "errors"]) {
      if (key in data) collectErrorText(data[key], depth + 1, out);
    }
  }
  return out;
}

/**
 * rejectedOption(data, option) -> boolean
 * True only when a provider error specifically rejects the named
 * option ("thinking" | "search", aliases accepted): the error must
 * both name the option AND carry rejection semantics (unsupported /
 * invalid argument / unknown field / value constraint...). A generic
 * 400, or "invalid" about an unrelated field, returns false — never
 * strip reasoning/search on an arbitrary failure.
 */
export function rejectedOption(data, option) {
  const key = OPTION_ALIASES[String(option || "").trim().toLowerCase()];
  if (!key || data === null || data === undefined) return false;
  const text = collectErrorText(data).join(" \n ").slice(0, 4000);
  if (!text) return false;
  return OPTION_PATTERNS[key].test(text) && REJECTION_PATTERN.test(text);
}

/* ------------------------------------------------------------------ */
/* marginReport / marginAlert (P2-06)                                  */
/* ------------------------------------------------------------------ */

/**
 * marginReport({gross, fees, discounts, adjustments, ai, search,
 *               retries, files, infrastructure, other, elapsed, unknown})
 *
 * net = gross - fees - discounts - adjustments (adjustments may be
 * signed; fees are subtracted once, here). Direct costs are the six
 * cost buckets. marginPct is null unless net > 0.
 * budgetRemaining = 40% of net - direct costs (the 60%-margin budget).
 * `elapsed` is the elapsed fraction of the period (0 < elapsed <= 1);
 * projected figures extrapolate BOTH revenue and costs at run rate,
 * so projectedMarginPct equals marginPct by construction while the
 * projected absolutes scale — documented assumption, not a forecast.
 * `unknown` is a count (or USD amount) of direct expense whose size
 * is unknown; unknown > 0 forces status "incomplete" over any
 * healthy/monitor/breach reading (a known loss/unfunded state still
 * reports as such, with incomplete: true). Invalid (non-finite or
 * negative) money inputs are treated as unknown, never as zero cost.
 *
 * status: unfunded (no gross revenue) | loss (margin < 0) |
 * breach (0 <= margin < 60) | monitor (60 <= margin < 65) |
 * healthy (margin >= 65) | incomplete (unknown expense present).
 */
export function marginReport(input = {}) {
  const src = isObj(input) ? input : {};
  let unknown = 0;
  const read = (value, { signed = false } = {}) => {
    if (value === undefined || value === null) return 0;
    if (typeof value !== "number" || !Number.isFinite(value) ||
        (!signed && value < 0)) {
      unknown += 1;
      return 0;
    }
    return value;
  };

  const gross = read(src.gross ?? src.grossRevenue);
  const fees = read(src.fees ?? src.paymentFees);
  const discounts = read(src.discounts);
  const adjustments = read(src.adjustments, { signed: true });
  const costs = {
    ai: read(src.ai ?? src.aiCost),
    search: read(src.search ?? src.searchCost),
    retries: read(src.retries ?? src.retryCost),
    files: read(src.files ?? src.fileCost),
    infrastructure: read(src.infrastructure ?? src.infrastructureCost),
    other: read(src.other ?? src.otherCost)
  };
  if (src.unknown === true) unknown += 1;
  else unknown += read(src.unknown);

  const netRevenue = gross - fees - discounts - adjustments;
  const directCosts = Object.values(costs).reduce((a, b) => a + b, 0);
  const profit = netRevenue - directCosts;
  const marginPct = netRevenue > 0 ? (profit / netRevenue) * 100 : null;
  const budget40 = DIRECT_COST_BUDGET_FRACTION * netRevenue;
  const budgetRemaining = budget40 - directCosts;
  const incomplete = unknown > 0;

  const elapsed = typeof src.elapsed === "number" &&
    src.elapsed > 0 && src.elapsed <= 1 ? src.elapsed : null;
  const projected = elapsed === null ? null : {
    elapsed,
    netRevenue: netRevenue / elapsed,
    directCosts: directCosts / elapsed,
    profit: profit / elapsed,
    marginPct,
    budgetRemaining: budgetRemaining / elapsed
  };

  let status;
  if (gross <= 0) status = "unfunded";
  else if (netRevenue <= 0 || marginPct < 0) status = "loss";
  else if (incomplete) status = "incomplete";
  else if (marginPct >= 65) status = "healthy";
  else if (marginPct >= 60) status = "monitor";
  else status = "breach";

  return {
    gross, fees, discounts, adjustments, netRevenue,
    costs: { ...costs, total: directCosts },
    directCosts, profit,
    marginPct,
    margin: marginPct === null ? null : marginPct / 100,
    budget40, budgetRemaining,
    projected,
    projectedMarginPct: projected ? projected.marginPct : null,
    unknown, incomplete, status
  };
}

/**
 * marginAlert(costUsd, creditsCharged) -> boolean | null
 * Also accepts marginAlert({costUsd, credits}).
 * True when estimated provider cost exceeds 40% of the allocated
 * binding-credit revenue (the 60%-margin budget for that charge).
 * Unknown cost or non-positive credits => null, never a false "safe".
 * Request-level proxy only; it does not prove merchant profitability.
 */
export function marginAlert(costOrOptions, creditsCharged) {
  const cost = isObj(costOrOptions)
    ? (costOrOptions.costUsd ?? costOrOptions.estimatedCostUsd)
    : costOrOptions;
  const credits = isObj(costOrOptions)
    ? (costOrOptions.credits ?? costOrOptions.creditsCharged)
    : creditsCharged;
  if (moneyOrNull(cost) === null) return null;
  if (typeof credits !== "number" || !Number.isFinite(credits) ||
      credits <= 0) return null;
  const budget = DIRECT_COST_BUDGET_FRACTION * credits * BINDING_USD_PER_CREDIT;
  return cost > budget;
}

/* ------------------------------------------------------------------ */
/* reconcilePeriod (P2-06 / P2-08)                                     */
/* ------------------------------------------------------------------ */

function invoiceEntries(invoices) {
  if (!invoices) return [];
  if (Array.isArray(invoices)) return invoices;
  if (isObj(invoices)) {
    return Object.entries(invoices).map(([attemptId, value]) =>
      isObj(value) ? { attemptId, ...value } : { attemptId, amountUsd: value });
  }
  throw new TypeError("invoices must be an array or an attemptId-keyed object");
}

/**
 * reconcilePeriod(attempts, invoices, period)
 *
 * attempts: attempt rows/handles (deduped by attemptId; a row without
 *           an attemptId is rejected — unidentified expense cannot be
 *           reconciled safely).
 * invoices: [{attemptId, amountUsd}] or {attemptId: amountUsd}.
 *           An invoice amount REPLACES that attempt's estimate.
 *           Duplicate or unmatched invoice attemptIds are rejected.
 *           A period-level expense with no attempt (e.g. separately
 *           invoiced storage) must be explicit:
 *           {scope: "period", additional: true, amountUsd, category}
 *           with category ai|search|retries|files|infrastructure|other.
 * period:   {label?, start?, end?, gross, fees, discounts, adjustments,
 *            files, infrastructure, other, elapsed,
 *            searchExpensesAdditional?, retryExpensesAdditional?}
 *           When start+end are given, attempts with a parseable
 *           startedAt outside [start, end] are excluded and counted.
 *
 * DOUBLE-COUNT ASSUMPTION (explicit): each attempt's
 * estimatedCostUsd already includes that attempt's search cost, and
 * every retry is its own attempt row. Reconciliation therefore does
 * NOT add separate search/retry totals on top of attempt costs;
 * searchCostUsd / retryCostUsd in the result are informational
 * subsets of the attempt total. Genuinely separate search/retry
 * expense (not present in any attempt row) is added only via
 * period.searchExpensesAdditional / retryExpensesAdditional or a
 * period-scope invoice, so it is neither lost nor double counted.
 * Never feed both attempt rows and a legacy provider_cost summary
 * event for the same requests into this function.
 *
 * Unresolved attempts (unknown cost, no invoice) count into
 * marginReport's `unknown`, so the period can never read "healthy"
 * on incomplete data. totalCostUsd is null while unresolved > 0;
 * totalKnownCostUsd always reports the known sum.
 */
export function reconcilePeriod(attempts, invoices = [], period = {}) {
  const p = isObj(period) ? period : {};
  const rawRows = rowsOf(attempts).map(item => item?.row ?? item)
    .filter(isObj);
  for (const row of rawRows) {
    if (!row.attemptId) {
      throw new Error("reconcilePeriod: attempt row is missing attemptId");
    }
  }
  const { rows: deduped, duplicatesRemoved } = dedupeRows(rawRows);

  const startMs = p.start ? Date.parse(p.start) : NaN;
  const endMs = p.end ? Date.parse(p.end) : NaN;
  const filterByPeriod = Number.isFinite(startMs) && Number.isFinite(endMs);
  const warnings = [];
  // Duplicate telemetry with a DIFFERENT cost/outcome is not a harmless
  // re-emit: surface it instead of silently picking one row.
  let duplicateConflicts = 0;
  {
    const firstById = new Map();
    for (const row of rawRows) {
      const first = firstById.get(row.attemptId);
      if (!first) { firstById.set(row.attemptId, row); continue; }
      const costA = moneyOrNull(first.estimatedCostUsd ?? first.costUsd);
      const costB = moneyOrNull(row.estimatedCostUsd ?? row.costUsd);
      if ((costA !== null && costB !== null && Math.abs(costA - costB) > 1e-9) ||
          (first.outcome && row.outcome && first.outcome !== row.outcome &&
           first.outcome !== "pending" && row.outcome !== "pending")) {
        duplicateConflicts += 1;
        warnings.push(
          `attempt ${row.attemptId} duplicated with conflicting cost/outcome; first finished row kept`);
      }
    }
  }
  let excludedCount = 0;
  let excludedNoTimestampCount = 0;
  const excludedIds = new Set();
  const rows = deduped.filter(row => {
    if (!filterByPeriod) return true;
    const t = Date.parse(row.startedAt);
    if (!Number.isFinite(t)) {
      // No timestamp => cannot attribute to this period. Including it
      // would double count it in every period reconciliation.
      excludedCount += 1;
      excludedNoTimestampCount += 1;
      excludedIds.add(row.attemptId);
      warnings.push(`attempt ${row.attemptId} has no parseable startedAt; excluded from period`);
      return false;
    }
    if (t < startMs || t > endMs) {
      excludedCount += 1;
      excludedIds.add(row.attemptId);
      return false;
    }
    return true;
  });

  const byId = new Map(rows.map(r => [r.attemptId, r]));
  const invoiceByAttempt = new Map();
  const additional = { ai: 0, search: 0, retries: 0, files: 0,
                       infrastructure: 0, other: 0 };
  let invoiceCount = 0;
  let excludedInvoiceCount = 0;
  const additionalInvoices = [];
  for (const invoice of invoiceEntries(invoices)) {
    if (!isObj(invoice)) throw new Error("reconcilePeriod: malformed invoice entry");
    const amount = moneyOrNull(
      invoice.amountUsd ?? invoice.usd ?? invoice.costUsd ?? invoice.amount);
    if (amount === null) {
      throw new Error("reconcilePeriod: invoice is missing a valid USD amount");
    }
    if (invoice.attemptId) {
      if (invoiceByAttempt.has(invoice.attemptId)) {
        throw new Error(`reconcilePeriod: duplicate invoice for attempt ${invoice.attemptId}`);
      }
      if (!byId.has(invoice.attemptId)) {
        if (excludedIds.has(invoice.attemptId)) {
          excludedInvoiceCount += 1;
          warnings.push(
            `invoice for attempt ${invoice.attemptId} excluded with its out-of-period attempt`);
          continue;
        }
        throw new Error(`reconcilePeriod: invoice references unknown attempt ${invoice.attemptId}`);
      }
      invoiceByAttempt.set(invoice.attemptId, amount);
      invoiceCount += 1;
    } else if (invoice.scope === "period" && invoice.additional === true) {
      const category = Object.hasOwn(additional, invoice.category)
        ? invoice.category : "other";
      additional[category] += amount;
      additionalInvoices.push({
        category, amountUsd: amount,
        provider: typeof invoice.provider === "string" ? invoice.provider : null,
        model: typeof invoice.model === "string" ? invoice.model : null,
        label: typeof invoice.label === "string" ? invoice.label.slice(0, 120) : null
      });
      invoiceCount += 1;
    } else {
      throw new Error(
        "reconcilePeriod: invoice without attemptId must be " +
        '{scope:"period", additional:true} to avoid double counting');
    }
  }

  const breakdowns = {
    byPlan: {}, byService: {}, byProvider: {}, byModel: {}, byOutcome: {}
  };
  const bump = (bucket, key, facts) => {
    const k = typeof key === "string" && key ? key : "unknown";
    bucket[k] ??= {
      attempts: 0, successes: 0, failures: 0, retries: 0,
      costUsd: 0, estimatedCostUsd: 0, invoicedCostUsd: 0,
      searchQueries: 0, inputTokens: 0, outputTokens: 0, unresolved: 0
    };
    const b = bucket[k];
    b.attempts += 1;
    if (facts.success) b.successes += 1; else b.failures += 1;
    if (facts.isRetry) b.retries += 1;
    if (facts.cost !== null) b.costUsd += facts.cost;
    if (facts.invoiced) b.invoicedCostUsd += facts.cost ?? 0;
    else if (facts.cost !== null) b.estimatedCostUsd += facts.cost;
    b.searchQueries += facts.queryCount;
    b.inputTokens += facts.inputTokens;
    b.outputTokens += facts.outputTokens;
    if (facts.unresolved) b.unresolved += 1;
  };

  let knownCostUsd = 0, estimatedCostUsd = 0, invoicedCostUsd = 0;
  let unresolvedCount = 0, successCount = 0;
  let searchCostUsd = 0, retryCostUsd = 0, searchCostUnknown = 0;
  let searchQueries = 0, retryAttemptCount = 0;
  let successCostUsd = 0, failureCostUsd = 0;
  let knownInputTokens = 0, knownOutputTokens = 0;

  for (const row of rows) {
    const success = isSuccessRow(row);
    if (success) successCount += 1;
    const invoiced = invoiceByAttempt.has(row.attemptId);
    let cost = null;
    if (invoiced) {
      cost = invoiceByAttempt.get(row.attemptId);
      invoicedCostUsd += cost;
    } else {
      cost = moneyOrNull(row.estimatedCostUsd ?? row.costUsd) ??
        estimateCost(row.normalized, row.pricing);
      if (cost !== null) estimatedCostUsd += cost;
    }
    const unresolved = cost === null;
    if (unresolved) unresolvedCount += 1;
    else {
      knownCostUsd += cost;
      if (success) successCostUsd += cost; else failureCostUsd += cost;
    }

    const queryCount = tokenOrNull(row.queryCount) ??
      (Array.isArray(row.queries) ? row.queries.length : 0);
    searchQueries += queryCount;
    const isRetry = (row.attemptNumber ?? 1) > 1;
    if (isRetry) retryAttemptCount += 1;
    const inputTokens = tokenOrNull(row.normalized?.inputTokens) ?? 0;
    const outputTokens = tokenOrNull(row.normalized?.outputTokens) ?? 0;
    knownInputTokens += inputTokens;
    knownOutputTokens += outputTokens;

    // Informational subsets of the attempt total (not additive). An
    // invoiced attempt total already covers its search expense, so an
    // unknown search split on an invoiced row is not unresolved.
    if (typeof row.searchCostUsd === "number") searchCostUsd += row.searchCostUsd;
    else if (queryCount > 0 && !invoiced) searchCostUnknown += 1;
    if (isRetry && cost !== null) retryCostUsd += cost;

    const facts = {
      cost, success, unresolved, invoiced, isRetry, queryCount,
      inputTokens, outputTokens
    };
    bump(breakdowns.byPlan, row.plan, facts);
    bump(breakdowns.byService, row.service, facts);
    bump(breakdowns.byProvider, row.provider, facts);
    bump(breakdowns.byModel, row.model, facts);
    bump(breakdowns.byOutcome, row.outcome, facts);
  }
  for (const bucket of Object.values(breakdowns)) {
    for (const b of Object.values(bucket)) {
      b.successRate = b.attempts > 0 ? b.successes / b.attempts : null;
      // Null while any attempt in the bucket is unresolved: a known-only
      // average would understate true cost per success.
      b.costPerSuccessfulAttempt =
        b.successes > 0 && b.unresolved === 0 ? b.costUsd / b.successes : null;
      b.knownCostPerSuccessfulAttempt =
        b.successes > 0 ? b.costUsd / b.successes : null;
    }
  }

  const searchAdditional = moneyOrNull(p.searchExpensesAdditional) ?? 0;
  const retryAdditional = moneyOrNull(p.retryExpensesAdditional) ?? 0;
  const margin = marginReport({
    gross: p.gross, fees: p.fees, discounts: p.discounts,
    adjustments: p.adjustments, elapsed: p.elapsed,
    ai: knownCostUsd + additional.ai,
    search: searchAdditional + additional.search,
    retries: retryAdditional + additional.retries,
    files: (moneyOrNull(p.files) ?? 0) + additional.files,
    infrastructure: (moneyOrNull(p.infrastructure) ?? 0) +
      additional.infrastructure,
    other: (moneyOrNull(p.other) ?? 0) + additional.other,
    unknown: unresolvedCount + searchCostUnknown + (moneyOrNull(p.unknown) ?? 0)
  });

  return {
    period: { label: p.label ?? null, start: p.start ?? null, end: p.end ?? null },
    attemptCount: rows.length,
    duplicatesRemoved,
    duplicateConflicts,
    excludedCount,
    excludedNoTimestampCount,
    excludedInvoiceCount,
    successCount,
    failureCount: rows.length - successCount,
    retryAttemptCount,
    searchQueries,
    successCostUsd,
    failureCostUsd,
    knownInputTokens,
    knownOutputTokens,
    unresolvedCount,
    invoiceCount,
    additionalInvoices,
    totalKnownCostUsd: knownCostUsd,
    totalCostUsd: unresolvedCount > 0 || searchCostUnknown > 0
      ? null : knownCostUsd,
    searchCostUnknownCount: searchCostUnknown,
    estimatedCostUsd,
    invoicedCostUsd,
    searchCostUsd,          // subset of attempt total, informational
    retryCostUsd,           // subset of attempt total, informational
    additionalExpenses: {
      ...additional,
      search: additional.search + searchAdditional,
      retries: additional.retries + retryAdditional
    },
    costPerSuccessfulAttempt:
      successCount > 0 && unresolvedCount === 0
        ? knownCostUsd / successCount : null,
    knownCostPerSuccessfulAttempt:
      successCount > 0 ? knownCostUsd / successCount : null,
    breakdowns,
    margin,
    warnings,
    assumptions: [
      "Attempt estimatedCostUsd already includes that attempt's search cost; search/retry totals are informational subsets, not added again.",
      "Separate search/retry expense enters only via searchExpensesAdditional/retryExpensesAdditional or period-scope additional invoices.",
      "Invoice USD replaces the attempt estimate; unresolved attempts make the margin incomplete, never healthy."
    ]
  };
}

/* ------------------------------------------------------------------ */
/* Offline reconciliation utilities (no DB, no I/O)                    */
/* ------------------------------------------------------------------ */

/**
 * parseAttemptLogExport(text)
 *
 * Parses a Cloudflare Workers log export (NDJSON, a JSON array, or
 * log lines with a JSON object embedded) into reconcilePeriod-ready
 * attempt rows. This is the durable-reconciliation bridge while
 * provider_attempt events live only in Worker logs: export the logs,
 * parse them here, reconcile against invoices — no production DB
 * schema change required.
 *
 * DOUBLE-COUNT GUARD: legacy `provider_cost` summary events are
 * counted (providerCostSummariesIgnored) but NEVER returned as
 * attempts; attempt rows already include retry + search expense.
 * Duplicate attemptIds are deduped (finished row wins); conflicting
 * duplicates are reported. Raw search queries / source URLs are
 * stripped (user-derived content); only counts are retained.
 */
export function parseAttemptLogExport(text) {
  const src = typeof text === "string" ? text : "";
  const events = [];
  let malformedLines = 0;
  const trimmed = src.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) events.push(...parsed);
    } catch { malformedLines += 1; }
  } else {
    for (const line of src.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      let obj = null;
      try { obj = JSON.parse(t); } catch {
        const start = t.indexOf("{");
        const end = t.lastIndexOf("}");
        if (start >= 0 && end > start) {
          try { obj = JSON.parse(t.slice(start, end + 1)); } catch { /* below */ }
        }
      }
      if (isObj(obj)) events.push(obj);
      else malformedLines += 1;
    }
  }

  let providerCostSummariesIgnored = 0;
  let otherEventsIgnored = 0;
  const rawRows = [];
  for (const event of events) {
    // Cloudflare logpush / tail wrappers nest the message.
    const inner = isObj(event?.message) ? event.message
      : isObj(event?.event) ? event.event : event;
    const type = inner?.type ?? inner?.eventType;
    if (type === "provider_cost") { providerCostSummariesIgnored += 1; continue; }
    if (type !== "provider_attempt") { otherEventsIgnored += 1; continue; }
    if (!inner.attemptId) { malformedLines += 1; continue; }
    const queryCount = tokenOrNull(inner.queryCount) ??
      (Array.isArray(inner.queries) ? inner.queries.length : 0);
    rawRows.push({
      attemptId: String(inner.attemptId),
      attemptNumber: tokenOrNull(inner.attemptNumber) ?? 1,
      traceId: inner.traceId ?? null,
      requestId: inner.requestId ?? null,
      provider: typeof inner.provider === "string" ? inner.provider : "unknown",
      model: typeof inner.model === "string" ? inner.model : "unknown",
      service: typeof inner.service === "string" ? inner.service : "unknown",
      plan: typeof inner.plan === "string" && inner.plan ? inner.plan : "unknown",
      tier: typeof inner.tier === "string" ? inner.tier : null,
      outcome: typeof inner.outcome === "string" ? inner.outcome : "unknown",
      httpStatus: typeof inner.httpStatus === "number" ? inner.httpStatus : null,
      startedAt: inner.startedAt ?? inner.timestamp ?? event?.timestamp ?? null,
      finishedAt: inner.finishedAt ?? null,
      durationMs: tokenOrNull(inner.durationMs),
      queryCount,
      sourceCount: tokenOrNull(inner.sourceCount) ??
        (Array.isArray(inner.sources) ? inner.sources.length : 0),
      normalized: isObj(inner.normalized) ? inner.normalized : null,
      estimatedCostUsd: moneyOrNull(inner.estimatedCostUsd),
      tokenCostUsd: moneyOrNull(inner.tokenCostUsd),
      searchCostUsd: moneyOrNull(inner.searchCostUsd),
      reconciliationRequired: inner.reconciliationRequired === true,
      creditsCharged: typeof inner.creditsCharged === "number"
        ? inner.creditsCharged : null
    });
  }

  const { rows, duplicatesRemoved } = dedupeRows(rawRows);
  let duplicateConflicts = 0;
  const firstById = new Map();
  for (const row of rawRows) {
    const first = firstById.get(row.attemptId);
    if (!first) { firstById.set(row.attemptId, row); continue; }
    if (first.estimatedCostUsd !== null && row.estimatedCostUsd !== null &&
        Math.abs(first.estimatedCostUsd - row.estimatedCostUsd) > 1e-9) {
      duplicateConflicts += 1;
    }
  }
  // Telemetry loss detection: stamped events share one per-isolate
  // sequence across event types, so gaps are computed over ALL events
  // in the export (not only provider_attempt rows). missingSequences
  // > 0 proves log loss; unstamped (legacy) events prove nothing.
  const telemetryLoss = detectTelemetryGaps(events);
  return {
    attempts: rows,
    attemptCount: rows.length,
    telemetryLoss,
    duplicatesRemoved,
    duplicateConflicts,
    providerCostSummariesIgnored,
    otherEventsIgnored,
    malformedLines,
    unknownCostCount: rows.filter(r =>
      r.estimatedCostUsd === null &&
      !NOT_DISPATCHED_OUTCOMES.has(r.outcome)).length
  };
}

/** Minimal RFC-4180 CSV reader: quoted fields, "" escapes, CRLF, BOM. */
function parseCsvRows(text) {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ""));
}

const INVOICE_HEADER_ALIASES = Object.freeze({
  attemptid: "attemptId", attempt_id: "attemptId", attempt: "attemptId",
  amountusd: "amountUsd", amount_usd: "amountUsd", usd: "amountUsd",
  costusd: "amountUsd", cost_usd: "amountUsd", cost: "amountUsd",
  amount: "amountUsd", total: "amountUsd", totalusd: "amountUsd",
  charge: "amountUsd", price: "amountUsd",
  provider: "provider", model: "model", category: "category",
  scope: "scope", additional: "additional", label: "label",
  description: "label", date: "date", currency: "currency"
});

function parseMoneyCell(raw) {
  if (typeof raw !== "string") return null;
  const t = raw.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!t || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  const value = Number(t);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * parseInvoiceCsv(text)
 *
 * Parses a provider invoice / expense CSV into reconcilePeriod
 * invoice entries. Recognised headers (case/space-insensitive):
 * attempt_id, amount_usd (aliases: usd/cost/amount/total/charge),
 * provider, model, category, scope, additional, label, date,
 * currency. Rows with an attempt_id replace that attempt's estimate.
 * Rows without one must be explicit period expense: either
 * scope=period + additional=true, or a provider/category total
 * (treated as period-additional in its category, default "ai") —
 * the caller must ensure such totals do not also cover attempt rows
 * fed to the same reconciliation (double count). Bad rows are
 * collected in `errors` with 1-based line numbers and skipped;
 * negative or non-USD amounts are rejected, never coerced.
 * Duplicate attempt_ids are an error (second row skipped).
 */
export function parseInvoiceCsv(text) {
  const rows = parseCsvRows(text);
  const invoices = [];
  const errors = [];
  if (!rows.length) return { invoices, errors: [{ line: 1, error: "empty CSV" }] };
  const headers = rows[0].map(h =>
    INVOICE_HEADER_ALIASES[String(h).trim().toLowerCase().replace(/[\s-]+/g, "_")] ??
    INVOICE_HEADER_ALIASES[String(h).trim().toLowerCase().replace(/[\s_-]+/g, "")] ??
    null);
  if (!headers.includes("amountUsd")) {
    return { invoices, errors: [{ line: 1, error: "no amount_usd/cost/amount column" }] };
  }
  const seenAttempts = new Set();
  for (let i = 1; i < rows.length; i++) {
    const line = i + 1;
    const record = {};
    headers.forEach((key, idx) => {
      if (key) record[key] = String(rows[i][idx] ?? "").trim();
    });
    if (record.currency && record.currency.toUpperCase() !== "USD") {
      errors.push({ line, error: `non-USD currency ${record.currency} not converted` });
      continue;
    }
    const amountUsd = parseMoneyCell(record.amountUsd ?? "");
    if (amountUsd === null) {
      errors.push({ line, error: "missing/invalid/negative USD amount" });
      continue;
    }
    if (record.attemptId) {
      if (seenAttempts.has(record.attemptId)) {
        errors.push({ line, error: `duplicate attempt_id ${record.attemptId}` });
        continue;
      }
      seenAttempts.add(record.attemptId);
      invoices.push({ attemptId: record.attemptId, amountUsd });
      continue;
    }
    const explicit = record.scope?.toLowerCase() === "period" &&
      /^(true|yes|1)$/i.test(record.additional ?? "");
    const providerTotal = Boolean(record.provider || record.category);
    if (!explicit && !providerTotal) {
      errors.push({
        line,
        error: "row without attempt_id needs scope=period+additional=true or a provider/category total"
      });
      continue;
    }
    invoices.push({
      scope: "period", additional: true, amountUsd,
      category: record.category?.toLowerCase() || "ai",
      provider: record.provider || null,
      model: record.model || null,
      label: record.label || null,
      date: record.date || null
    });
  }
  return { invoices, errors };
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  let s = typeof value === "number"
    ? (Number.isFinite(value) ? String(value) : "")
    : String(value);
  // Spreadsheet formula-injection guard for text cells.
  if (/^[=+\-@\t\r]/.test(s) && typeof value !== "number") s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * reconciliationToCsv(result) — flat structured export of a
 * reconcilePeriod() result: one summary row plus one row per
 * breakdown bucket. Unknown totals stay blank, never 0.
 */
export function reconciliationToCsv(result) {
  const r = isObj(result) ? result : {};
  const lines = [[
    "section", "key", "attempts", "successes", "failures", "retries",
    "cost_usd", "estimated_usd", "invoiced_usd", "unresolved",
    "search_queries", "input_tokens", "output_tokens",
    "cost_per_successful_attempt_usd", "margin_pct", "margin_status"
  ].join(",")];
  lines.push([
    "summary", r.period?.label ?? "", r.attemptCount ?? "", r.successCount ?? "",
    r.failureCount ?? "", r.retryAttemptCount ?? "",
    r.totalCostUsd ?? "", r.estimatedCostUsd ?? "", r.invoicedCostUsd ?? "",
    r.unresolvedCount ?? "", r.searchQueries ?? "",
    r.knownInputTokens ?? "", r.knownOutputTokens ?? "",
    r.costPerSuccessfulAttempt ?? "",
    r.margin?.marginPct ?? "", r.margin?.status ?? ""
  ].map(csvCell).join(","));
  for (const [section, bucket] of Object.entries(r.breakdowns ?? {})) {
    for (const [key, b] of Object.entries(bucket ?? {})) {
      lines.push([
        section, key, b.attempts, b.successes, b.failures, b.retries,
        b.unresolved > 0 ? "" : b.costUsd, b.estimatedCostUsd,
        b.invoicedCostUsd, b.unresolved, b.searchQueries,
        b.inputTokens, b.outputTokens, b.costPerSuccessfulAttempt ?? "", "", ""
      ].map(csvCell).join(","));
    }
  }
  return lines.join("\n") + "\n";
}

/**
 * planEconomics(options) — quantified 60%-margin options table.
 *
 * SIMULATION ONLY: reads current prices/credits from studio-truth and
 * reports what WOULD have to change; it changes nothing commercial.
 * Heavy use = 100% of monthly credits spent on the plan's most
 * expensive included engine (Lite/Pro: Fast 1x at the configured
 * Flash-Lite estimate; Max/Ultra: Deep 8x at Gemini Carbon list),
 * inputShare of tokens input / rest output (default 50/50).
 * Polar fee 5% + $0.50/transaction; annual fee amortised over 12
 * months. Excludes search, retries, images, files, infrastructure,
 * discounts, refunds and international fees unless searchQueriesPerMonth
 * is set (then search surcharge credits displace token credits, and
 * provider search expense is added). Margins are therefore an upper
 * bound for the stated usage, not a production measurement.
 *
 * Per plan x billing period: netRevenue, costCeiling40, heavyCostUsd,
 * marginPct, shortfallUsd (cost above ceiling), requiredGrossPrice
 * (per billing period), maxCreditsAtCurrentPrice (floor),
 * requiredCostReductionPct, requiredAvgUsdPerMillionTokens,
 * searchSurchargeCreditsFor60 (standalone, per query, using this
 * plan/period's net revenue per credit), and the search-quota
 * worst case within the credit balance.
 */
export function planEconomics(options = {}) {
  const o = isObj(options) ? options : {};
  const inputShare = typeof o.inputShare === "number" &&
    o.inputShare >= 0 && o.inputShare <= 1 ? o.inputShare : 0.5;
  const feeRate = moneyOrNull(o.polarFeeRate) ?? 0.05;
  const feeFixed = moneyOrNull(o.polarFeeFixedUsd) ?? 0.5;
  const searchPerQuery = moneyOrNull(o.searchPerQueryUsd) ?? 0.014;
  const searchSurchargeCredits = moneyOrNull(o.searchSurchargeCredits) ?? 2;
  const engines = {
    core: { multiplier: 1, in: 0.30, out: 2.50, ...(isObj(o.corePricing) ? o.corePricing : {}) },
    deep: { multiplier: 8, in: 4.00, out: 20.00, ...(isObj(o.deepPricing) ? o.deepPricing : {}) }
  };
  const avgPerMillion = e => inputShare * e.in + (1 - inputShare) * e.out;
  const tokenCost = (credits, engine) =>
    (credits * 1000 / engine.multiplier / 1e6) * avgPerMillion(engine);

  const planEngine = { lite: "core", pro: "core", max: "deep", ultra: "deep" };
  const plans = {};
  for (const key of ["lite", "pro", "max", "ultra"]) {
    const truth = PLANS_TRUTH[key];
    const engine = engines[planEngine[key]];
    const heavyCostUsd = tokenCost(truth.monthlyCredits, engine);
    const quotaQueries = (truth.webSearchDailyLimit || 0) * 30;
    const searchWorst = quotaQueries > 0 ? (() => {
      const displaced = Math.min(
        truth.monthlyCredits, quotaQueries * searchSurchargeCredits);
      const queries = displaced / searchSurchargeCredits;
      const cost = tokenCost(truth.monthlyCredits - displaced, engine) +
        queries * searchPerQuery;
      return { queriesPerMonth: queries, costUsd: cost };
    })() : null;

    const period = (grossPerMonth, feePerMonth, grossPerPeriod, months) => {
      const netRevenue = grossPerMonth * (1 - feeRate) - feePerMonth;
      const costCeiling40 = DIRECT_COST_BUDGET_FRACTION * netRevenue;
      const requiredNetPerMonth = heavyCostUsd / DIRECT_COST_BUDGET_FRACTION;
      return {
        grossPerMonth, netRevenue, costCeiling40, heavyCostUsd,
        marginPct: netRevenue > 0
          ? ((netRevenue - heavyCostUsd) / netRevenue) * 100 : null,
        shortfallUsd: heavyCostUsd - costCeiling40,
        meetsTarget: heavyCostUsd <= costCeiling40,
        requiredGrossPrice:
          (requiredNetPerMonth * months + feeFixed) / (1 - feeRate),
        currentGrossPrice: grossPerPeriod,
        maxCreditsAtCurrentPrice: heavyCostUsd > 0
          ? Math.floor(truth.monthlyCredits * costCeiling40 / heavyCostUsd)
          : null,
        requiredCostReductionPct: heavyCostUsd > 0
          ? Math.max(0, (1 - costCeiling40 / heavyCostUsd) * 100) : 0,
        requiredAvgUsdPerMillionTokens: heavyCostUsd > 0
          ? avgPerMillion(engine) * costCeiling40 / heavyCostUsd : null,
        currentAvgUsdPerMillionTokens: avgPerMillion(engine),
        netUsdPerCredit: netRevenue / truth.monthlyCredits,
        searchSurchargeCreditsFor60: netRevenue > 0
          ? searchPerQuery /
            (DIRECT_COST_BUDGET_FRACTION * netRevenue / truth.monthlyCredits)
          : null,
        searchQuotaWorstCase: searchWorst ? {
          ...searchWorst,
          marginPct: netRevenue > 0
            ? ((netRevenue - searchWorst.costUsd) / netRevenue) * 100 : null
        } : null
      };
    };

    const monthly = period(truth.monthlyPrice, feeFixed, truth.monthlyPrice, 1);
    const annual = period(
      truth.annualPrice / 12, feeFixed / 12, truth.annualPrice, 12);
    plans[key] = {
      monthlyCredits: truth.monthlyCredits,
      engine: planEngine[key],
      webSearchDailyLimit: truth.webSearchDailyLimit || 0,
      monthly, annual,
      annualDiscountPct: truth.monthlyPrice > 0
        ? (1 - truth.annualPrice / (12 * truth.monthlyPrice)) * 100 : null,
      requiredAnnualDiscountPct: truth.monthlyPrice > 0
        ? (1 - annual.requiredGrossPrice / (12 * truth.monthlyPrice)) * 100
        : null
    };
  }

  const boost = {};
  for (const [key, pack] of Object.entries(BOOST_PACKS)) {
    const gross = pack.cents / 100;
    const netRevenue = gross * (1 - feeRate) - feeFixed;
    const coreCost = tokenCost(pack.credits, engines.core);
    const deepCost = tokenCost(pack.credits, engines.deep);
    boost[key] = {
      gross, credits: pack.credits, netRevenue,
      costCeiling40: DIRECT_COST_BUDGET_FRACTION * netRevenue,
      coreHeavyCostUsd: coreCost,
      deepHeavyCostUsd: deepCost,
      coreMarginPct: ((netRevenue - coreCost) / netRevenue) * 100,
      deepMarginPct: ((netRevenue - deepCost) / netRevenue) * 100
    };
  }

  return {
    assumptions: {
      inputShare, polarFeeRate: feeRate, polarFeeFixedUsd: feeFixed,
      searchPerQueryUsd: searchPerQuery,
      searchSurchargeCredits,
      corePricing: engines.core, deepPricing: engines.deep,
      note: "Simulation only; excludes retries/images/files/infrastructure/" +
        "discounts/refunds/international fees. No commercial change applied."
    },
    plans, boost,
    freeWelcomeCoreCostUsd: tokenCost(PLANS_TRUTH.free.welcomeCredits, engines.core)
  };
}

/* ------------------------------------------------------------------ */
/* Durable finance ledger write path (migration #26)                   */
/* ------------------------------------------------------------------ */

/**
 * The provider_attempt_ledger table (migration 20261224000500) is the
 * durable reconciliation store; Worker logs remain the always-on
 * record. Writes are OFF unless FINANCE_LEDGER_WRITE_ENABLED is
 * exactly "true" (case/space-insensitive) — enable only AFTER the
 * migration is applied to production. Rows carry counts, costs and
 * the unit-price snapshot in force for the attempt ONLY: never raw
 * prompts, search queries, source URLs, user ids or credentials.
 * Inserts dedupe on the attempt_id primary key (PostgREST
 * resolution=ignore-duplicates), so a re-emit or retry of the same
 * trace can never double-count expense. Every failure is fail-soft:
 * the customer request is never broken, and the loss is detectable
 * from the structured finance_ledger_write_failed log (counts only).
 */
export const FINANCE_LEDGER_FLAG = "FINANCE_LEDGER_WRITE_ENABLED";
export const FINANCE_LEDGER_TABLE = "provider_attempt_ledger";

export function financeLedgerEnabled(env) {
  return String(env?.[FINANCE_LEDGER_FLAG] || "").trim().toLowerCase() === "true";
}

const ledgerText = (value, max = 200) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};
// retry_reason is an internal outcome/code, never free text: anything
// that does not look like a code (spaces, punctuation, prose) is
// dropped rather than risk storing user-derived content.
const ledgerCode = value => {
  const text = ledgerText(value, 80);
  return text && /^[A-Za-z0-9_.:-]+$/.test(text) ? text : null;
};
const ledgerInt = value => {
  const n = tokenOrNull(value);
  return n === null ? null : Math.trunc(n);
};
const ledgerTimestamp = value => {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** Unit-price snapshot from a row's pricing unit (either naming
 *  style). All-null when no verified price was configured. */
function priceSnapshot(row) {
  const pricing = isObj(row?.pricing) ? row.pricing : null;
  if (!pricing) {
    return {
      input_usd_per_1m: null, output_usd_per_1m: null,
      cached_input_usd_per_1m: null, tool_usd_per_1m: null,
      search_usd_per_query: null, price_is_estimate: false,
      price_snapshot_at: null
    };
  }
  const snapshot = {
    input_usd_per_1m: moneyOrNull(pricing.inputPerMillion ?? pricing.in),
    output_usd_per_1m: moneyOrNull(pricing.outputPerMillion ?? pricing.out),
    cached_input_usd_per_1m: moneyOrNull(pricing.cachedPerMillion ?? pricing.cached),
    tool_usd_per_1m: moneyOrNull(pricing.toolPerMillion ?? pricing.tool),
    search_usd_per_query: moneyOrNull(pricing.searchPerQuery ?? pricing.search),
    price_is_estimate: pricing.estimate === true,
    price_snapshot_at: null
  };
  const priced = [
    snapshot.input_usd_per_1m, snapshot.output_usd_per_1m,
    snapshot.cached_input_usd_per_1m, snapshot.tool_usd_per_1m,
    snapshot.search_usd_per_query
  ].some(v => v !== null);
  if (priced) {
    snapshot.price_snapshot_at =
      ledgerTimestamp(row.finishedAt) ?? ledgerTimestamp(row.startedAt);
  }
  return snapshot;
}

/**
 * financeLedgerRows(traceOrRows, {requestId, service, creditsCharged})
 * -> { rows, skippedPending, skippedInvalid, duplicatesRemoved }
 *
 * Pure mapping from attempt rows to provider_attempt_ledger columns.
 * Pending (unfinished) attempts are skipped: ignore-duplicates would
 * freeze a half-known outcome forever, and the log event still
 * carries them. creditsCharged is a REQUEST-level figure, so it is
 * recorded once — on the delivering (last successful) attempt, else
 * the last finished attempt — never repeated per attempt, where a
 * SUM over the ledger would multiply-count it.
 */
export function financeLedgerRows(traceOrRows, options = {}) {
  const opts = isObj(options) ? options : {};
  const { rows: deduped, duplicatesRemoved } = dedupeRows(rowsOf(traceOrRows));
  const rows = [];
  let skippedPending = 0, skippedInvalid = 0;
  for (const row of deduped) {
    if (!row.outcome || row.outcome === "pending" || !row.finishedAt) {
      skippedPending += 1;
      continue;
    }
    const attemptId = ledgerText(row.attemptId, 200);
    const traceId = ledgerText(row.traceId, 200);
    const startedAt = ledgerTimestamp(row.startedAt);
    const provider = ledgerText(row.provider, 80);
    const outcome = ledgerCode(row.outcome);
    if (!attemptId || !traceId || !startedAt || !provider || !outcome) {
      skippedInvalid += 1;
      continue;
    }
    const finishedAt = ledgerTimestamp(row.finishedAt);
    const search = isObj(row.search) ? row.search : {};
    const queryCount = ledgerInt(row.queryCount) ??
      (Array.isArray(row.queries) ? row.queries.length : 0);
    const sourceCount = ledgerInt(row.sourceCount) ??
      (Array.isArray(row.sources) ? row.sources.length : 0);
    const httpStatus = ledgerInt(row.httpStatus);
    rows.push({
      attempt_id: attemptId,
      trace_id: traceId,
      request_id: ledgerText(row.requestId ?? opts.requestId, 200),
      attempt_number: Math.max(1, ledgerInt(row.attemptNumber) ?? 1),
      plan: ledgerText(row.plan, 80),
      service: ledgerText(row.service ?? opts.service, 80),
      provider,
      model: ledgerText(row.model, 200),
      outcome,
      http_status: httpStatus !== null && httpStatus >= 100 && httpStatus <= 599
        ? httpStatus : null,
      started_at: startedAt,
      // A finished_at before started_at would violate the table
      // check; clamp to started_at (duration_ms carries the truth).
      finished_at: finishedAt && finishedAt >= startedAt ? finishedAt : startedAt,
      duration_ms: ledgerInt(row.durationMs),
      retry_reason: ledgerCode(row.retryReason),
      reasoning_level: canonicalReasoning(
        configuredReasoning(row, null)?.level),
      search_requested: search.requested === true || search.attempted === true,
      search_executed: search.executed === true || queryCount > 0,
      search_grounded: queryCount > 0 && sourceCount > 0,
      query_count: queryCount,
      source_count: sourceCount,
      input_tokens: ledgerInt(row.normalized?.inputTokens),
      output_tokens: ledgerInt(row.normalized?.outputTokens),
      reasoning_tokens: ledgerInt(row.normalized?.reasoningTokens),
      cached_tokens: ledgerInt(row.normalized?.cachedTokens),
      estimated_cost_usd: moneyOrNull(row.estimatedCostUsd),
      token_cost_usd: moneyOrNull(row.tokenCostUsd),
      search_cost_usd: moneyOrNull(row.searchCostUsd),
      ...priceSnapshot(row),
      reconciliation_required: row.reconciliationRequired === true,
      credits_charged: null
    });
  }
  const credits = moneyOrNull(opts.creditsCharged);
  if (credits !== null && rows.length) {
    const delivering = [...rows].reverse()
      .find(r => SUCCESS_OUTCOMES.has(r.outcome.toLowerCase()));
    (delivering ?? rows[rows.length - 1]).credits_charged = credits;
  }
  return { rows, skippedPending, skippedInvalid, duplicatesRemoved };
}

function financeLedgerConfig(env, config) {
  if (isObj(config) && typeof config.url === "string" &&
      typeof config.service === "string" && config.service) {
    try {
      const url = new URL(config.url);
      if (url.protocol === "https:" || url.protocol === "http:") {
        return { url: url.origin, service: config.service };
      }
    } catch { /* fall through */ }
    return null;
  }
  const url = String(env?.SUPABASE_URL || "").trim();
  const service = String(env?.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !service) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    return { url: parsed.origin, service };
  } catch {
    return null;
  }
}

function logFinanceLedgerFailure(logger, fields) {
  try {
    (logger || console).log(JSON.stringify({
      type: "finance_ledger_write_failed",
      ...fields
    }));
  } catch { /* logging must never break the request path */ }
}

/**
 * writeFinanceLedger({env, config, trace|rows, requestId, service,
 *                     creditsCharged, fetchImpl, logger, timeoutMs})
 * -> Promise<{status, attempted, written, lost, ...}>; never rejects.
 *
 * status: "disabled" (flag off, no I/O) | "empty" (nothing finished
 * to write) | "written" | "table_absent" (migration not applied yet;
 * safe no-op for the customer, logged for loss detection) |
 * "config_missing" | "failed" (HTTP/network/timeout).
 * `config` ({url, service}) lets the Worker pass its host-pinned
 * Supabase config; otherwise SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY
 * are read from env. The service key is used only as the apikey /
 * Authorization header for this insert and is never logged.
 */
export async function writeFinanceLedger(options = {}) {
  const opts = isObj(options) ? options : {};
  const env = opts.env || {};
  if (!financeLedgerEnabled(env)) {
    return { status: "disabled", attempted: 0, written: 0, lost: 0 };
  }
  let mapped;
  try {
    mapped = financeLedgerRows(opts.trace ?? opts.rows ?? [], opts);
  } catch {
    mapped = { rows: [], skippedPending: 0, skippedInvalid: 0, duplicatesRemoved: 0 };
  }
  const { rows, skippedPending, skippedInvalid } = mapped;
  if (!rows.length) {
    return {
      status: "empty", attempted: 0, written: 0, lost: 0,
      skippedPending, skippedInvalid
    };
  }
  const base = {
    attempted: rows.length, skippedPending, skippedInvalid,
    traceId: rows[0].trace_id
  };
  // An explicitly passed config (even null, when the Worker's
  // host-pinned config builder rejected env) is authoritative: never
  // fall back to raw env parsing and bypass that validation.
  const cfg = Object.hasOwn(opts, "config")
    ? financeLedgerConfig(null, opts.config)
    : financeLedgerConfig(env, null);
  if (!cfg) {
    logFinanceLedgerFailure(opts.logger, {
      ...base, written: 0, lost: rows.length, reason: "config_missing"
    });
    return { status: "config_missing", written: 0, lost: rows.length, ...base };
  }
  const fetchImpl = typeof opts.fetchImpl === "function"
    ? opts.fetchImpl : globalThis.fetch;
  const headers = {
    "Content-Type": "application/json",
    apikey: cfg.service,
    Prefer: "resolution=ignore-duplicates,return=minimal"
  };
  // Opaque project keys belong in apikey only (mirrors sbRequest).
  if (!/^sb_(?:publishable|secret)_/.test(cfg.service)) {
    headers.Authorization = `Bearer ${cfg.service}`;
  }
  let timeoutId = null;
  let signal = opts.signal;
  if (!signal && typeof AbortController === "function") {
    const controller = new AbortController();
    const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0
      ? opts.timeoutMs : 8000;
    timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    signal = controller.signal;
  }
  try {
    const response = await fetchImpl(
      `${cfg.url}/rest/v1/${FINANCE_LEDGER_TABLE}?on_conflict=attempt_id`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(rows),
        signal,
        redirect: "error"
      });
    if (response?.ok) {
      return { status: "written", written: rows.length, lost: 0, ...base };
    }
    const httpStatus = typeof response?.status === "number"
      ? response.status : null;
    // Error code only (e.g. PGRST205 table missing, 42P01, 23514):
    // never log the response message or any row content.
    let errorCode = null;
    try {
      const body = await response.json();
      errorCode = ledgerCode(body?.code);
    } catch { /* non-JSON error body */ }
    const tableAbsent = httpStatus === 404 ||
      errorCode === "PGRST205" || errorCode === "42P01";
    const status = tableAbsent ? "table_absent" : "failed";
    logFinanceLedgerFailure(opts.logger, {
      ...base, written: 0, lost: rows.length,
      reason: status, httpStatus, errorCode
    });
    return { status, written: 0, lost: rows.length, httpStatus, errorCode, ...base };
  } catch (error) {
    const reason = error?.name === "AbortError" ? "timeout" : "network_error";
    logFinanceLedgerFailure(opts.logger, {
      ...base, written: 0, lost: rows.length, reason
    });
    return { status: "failed", written: 0, lost: rows.length, reason, ...base };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * scheduleFinanceLedgerWrite({env, ctx, ...writeOptions})
 * Fire-and-forget wrapper for the request path: returns null without
 * any I/O when the flag is off; otherwise starts the batch insert,
 * registers it with ctx.waitUntil when available (so the Worker
 * keeps it alive past the response), and returns the promise (which
 * never rejects) for tests/observability. Without ctx the insert
 * still runs but may be cut off when the response finishes — the
 * finance_ledger_write_failed log / log-export reconciliation is
 * the backstop, and dedupe makes any later replay safe.
 */
export function scheduleFinanceLedgerWrite(options = {}) {
  const opts = isObj(options) ? options : {};
  if (!financeLedgerEnabled(opts.env || {})) return null;
  const task = writeFinanceLedger(opts).catch(() => ({
    status: "failed", attempted: 0, written: 0, lost: 0
  }));
  try {
    opts.ctx?.waitUntil?.(task);
  } catch { /* waitUntil unavailable: task still runs best-effort */ }
  return task;
}
