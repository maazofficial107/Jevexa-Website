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
 * import from the Worker: no Node APIs, no I/O, no throwing on the
 * request path except reconcilePeriod(), which is an offline/reporting
 * helper and deliberately rejects malformed financial input.
 */
import { PLANS_TRUTH } from "./studio-truth.mjs";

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
 *     therefore never double count search.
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
  if (queryCount !== null && queryCount > 0 &&
      searchPriceRaw !== undefined && searchPriceRaw !== null) {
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
 * effort "high") cannot distinguish High from Maximum: Maximum is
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
 *                 (includes Maximum capped to High on effort routes)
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
  let excludedCount = 0;
  const rows = deduped.filter(row => {
    if (!filterByPeriod) return true;
    const t = Date.parse(row.startedAt);
    if (!Number.isFinite(t)) {
      warnings.push(`attempt ${row.attemptId} has no parseable startedAt; included`);
      return true;
    }
    if (t < startMs || t > endMs) { excludedCount += 1; return false; }
    return true;
  });

  const byId = new Map(rows.map(r => [r.attemptId, r]));
  const invoiceByAttempt = new Map();
  const additional = { ai: 0, search: 0, retries: 0, files: 0,
                       infrastructure: 0, other: 0 };
  let invoiceCount = 0;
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
        throw new Error(`reconcilePeriod: invoice references unknown attempt ${invoice.attemptId}`);
      }
      invoiceByAttempt.set(invoice.attemptId, amount);
      invoiceCount += 1;
    } else if (invoice.scope === "period" && invoice.additional === true) {
      const category = Object.hasOwn(additional, invoice.category)
        ? invoice.category : "other";
      additional[category] += amount;
      invoiceCount += 1;
    } else {
      throw new Error(
        "reconcilePeriod: invoice without attemptId must be " +
        '{scope:"period", additional:true} to avoid double counting');
    }
  }

  const breakdowns = { byPlan: {}, byService: {}, byProvider: {}, byModel: {} };
  const bump = (bucket, key, cost, success, unresolved) => {
    const k = typeof key === "string" && key ? key : "unknown";
    bucket[k] ??= { attempts: 0, successes: 0, costUsd: 0, unresolved: 0 };
    bucket[k].attempts += 1;
    if (success) bucket[k].successes += 1;
    if (cost !== null) bucket[k].costUsd += cost;
    if (unresolved) bucket[k].unresolved += 1;
  };

  let knownCostUsd = 0, estimatedCostUsd = 0, invoicedCostUsd = 0;
  let unresolvedCount = 0, successCount = 0;
  let searchCostUsd = 0, retryCostUsd = 0, searchCostUnknown = 0;

  for (const row of rows) {
    const success = isSuccessRow(row);
    if (success) successCount += 1;
    let cost = null;
    if (invoiceByAttempt.has(row.attemptId)) {
      cost = invoiceByAttempt.get(row.attemptId);
      invoicedCostUsd += cost;
    } else {
      cost = moneyOrNull(row.estimatedCostUsd ?? row.costUsd) ??
        estimateCost(row.normalized, row.pricing);
      if (cost !== null) estimatedCostUsd += cost;
    }
    const unresolved = cost === null;
    if (unresolved) unresolvedCount += 1;
    else knownCostUsd += cost;

    // Informational subsets of the attempt total (not additive).
    if (typeof row.searchCostUsd === "number") searchCostUsd += row.searchCostUsd;
    else if ((tokenOrNull(row.queryCount) ?? 0) > 0) searchCostUnknown += 1;
    if ((row.attemptNumber ?? 1) > 1 && cost !== null) retryCostUsd += cost;

    bump(breakdowns.byPlan, row.plan, cost, success, unresolved);
    bump(breakdowns.byService, row.service, cost, success, unresolved);
    bump(breakdowns.byProvider, row.provider, cost, success, unresolved);
    bump(breakdowns.byModel, row.model, cost, success, unresolved);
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
    excludedCount,
    successCount,
    failureCount: rows.length - successCount,
    unresolvedCount,
    invoiceCount,
    totalKnownCostUsd: knownCostUsd,
    totalCostUsd: unresolvedCount > 0 ? null : knownCostUsd,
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
