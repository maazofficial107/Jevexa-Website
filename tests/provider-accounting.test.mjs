import test from "node:test";
import assert from "node:assert/strict";
import {
  BINDING_USD_PER_CREDIT,
  normalizeUsage,
  estimateCost,
  attemptTrace,
  beginAttempt,
  finishAttempt,
  traceSummary,
  appliedCapabilities,
  rejectedOption,
  marginReport,
  marginAlert,
  reconcilePeriod
} from "../provider-accounting.mjs";

const close = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps,
    `expected ${actual} ≈ ${expected}`);

/* ---------------- normalizeUsage: P2-05 double count ---------------- */

test("OpenAI-compatible completion already includes reasoning: 1000 incl. 400 => output 1000, not 1400", () => {
  const n = normalizeUsage("openrouter", {
    prompt_tokens: 500,
    completion_tokens: 1000,
    completion_tokens_details: { reasoning_tokens: 400 },
    total_tokens: 1500
  });
  assert.equal(n.inputTokens, 500);
  assert.equal(n.outputTokens, 1000);
  assert.equal(n.reasoningTokens, 400);
  assert.equal(n.totalTokens, 1500);
  assert.equal(n.complete, true);
  // Cost uses 1000 output tokens exactly once.
  close(estimateCost(n, { in: 1, out: 2 }), (500 + 2000) / 1e6);
});

test("Groq reasoning_tokens top-level is a breakdown, not an addition", () => {
  const n = normalizeUsage("groq", {
    prompt_tokens: 100, completion_tokens: 300, reasoning_tokens: 120,
    total_tokens: 400
  });
  assert.equal(n.outputTokens, 300);
  assert.equal(n.reasoningTokens, 120);
});

test("Gemini thoughts are separate and added to candidates", () => {
  const n = normalizeUsage("gemini", {
    promptTokenCount: 500,
    candidatesTokenCount: 600,
    thoughtsTokenCount: 400,
    totalTokenCount: 1500
  });
  assert.equal(n.inputTokens, 500);
  assert.equal(n.outputTokens, 1000);
  assert.equal(n.reasoningTokens, 400);
  assert.equal(n.complete, true);
  close(estimateCost(n, { inputPerMillion: 1, outputPerMillion: 2 }),
    (500 + 2000) / 1e6);
});

test("full provider responses are unwrapped", () => {
  const g = normalizeUsage("gemini", { usageMetadata: {
    promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 5 } });
  assert.equal(g.outputTokens, 10);
  const o = normalizeUsage("groq", { usage: {
    prompt_tokens: 10, completion_tokens: 5 } });
  assert.equal(o.outputTokens, 5);
});

test("cached tokens are an input subset, priced separately only when configured", () => {
  const n = normalizeUsage("openrouter", {
    prompt_tokens: 1000, completion_tokens: 100,
    prompt_tokens_details: { cached_tokens: 800 }, total_tokens: 1100
  });
  assert.equal(n.cachedTokens, 800);
  assert.equal(n.inputTokens, 1000);
  // No cached price: all input at input rate (no assumed discount).
  close(estimateCost(n, { in: 2, out: 10 }), (2000 + 1000) / 1e6);
  // Distinct cached price: 200 fresh + 800 cached + 100 output.
  close(estimateCost(n, { in: 2, out: 10, cached: 0.2 }),
    (400 + 160 + 1000) / 1e6);

  const g = normalizeUsage("gemini", {
    promptTokenCount: 1000, candidatesTokenCount: 100,
    thoughtsTokenCount: 0, cachedContentTokenCount: 800
  });
  assert.equal(g.cachedTokens, 800);
  close(estimateCost(g, { in: 2, out: 10, cachedPerMillion: 0.2 }),
    (400 + 160 + 1000) / 1e6);
});

test("distinct cached price with unknown cached count => cost null, not guessed", () => {
  const n = normalizeUsage("groq", { prompt_tokens: 1000, completion_tokens: 100 });
  assert.equal(n.cachedTokens, null);
  assert.equal(estimateCost(n, { in: 2, out: 10, cached: 0.2 }), null);
  assert.notEqual(estimateCost(n, { in: 2, out: 10 }), null);
});

test("Gemini tool-use tokens are captured and billed at input rate by default", () => {
  const n = normalizeUsage("gemini", {
    promptTokenCount: 500, candidatesTokenCount: 100, thoughtsTokenCount: 0,
    toolUsePromptTokenCount: 200, totalTokenCount: 800
  });
  assert.equal(n.toolTokens, 200);
  close(estimateCost(n, { in: 1, out: 1 }), 800 / 1e6);
  close(estimateCost(n, { in: 1, out: 1, toolPerMillion: 0 }), 600 / 1e6);
});

test("missing vs zero vs null are distinct; unknown usage costs null, never zero", () => {
  const zero = normalizeUsage("gemini", {
    promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0 });
  assert.equal(zero.inputTokens, 0);
  assert.equal(zero.outputTokens, 0);
  assert.equal(zero.complete, true);
  assert.equal(estimateCost(zero, { in: 1, out: 1 }), 0);

  const missing = normalizeUsage("gemini", { promptTokenCount: 100 });
  assert.equal(missing.outputTokens, null);
  assert.equal(missing.complete, false);
  assert.ok(missing.unknownFields.includes("outputTokens"));
  assert.equal(estimateCost(missing, { in: 1, out: 1 }), null);

  const nulled = normalizeUsage("openrouter", {
    prompt_tokens: null, completion_tokens: 50 });
  assert.equal(nulled.inputTokens, null);
  assert.equal(estimateCost(nulled, { in: 1, out: 1 }), null);

  const garbage = normalizeUsage("groq", {
    prompt_tokens: "100", completion_tokens: -5 });
  assert.equal(garbage.inputTokens, null);
  assert.equal(garbage.outputTokens, null);

  assert.equal(normalizeUsage("gemini", null).complete, false);
  assert.equal(estimateCost(null, { in: 1, out: 1 }), null);
  assert.equal(estimateCost(zero, null), null);
  assert.equal(estimateCost(zero, { in: -1, out: 1 }), null);
});

test("total-only usage is incomplete and unpriceable", () => {
  const n = normalizeUsage("openrouter", { total_tokens: 1500 });
  assert.equal(n.totalTokens, 1500);
  assert.equal(n.inputTokens, null);
  assert.equal(n.outputTokens, null);
  assert.equal(n.complete, false);
  assert.equal(estimateCost(n, { in: 1, out: 2 }), null);

  const g = normalizeUsage("gemini", { totalTokenCount: 1500 });
  assert.equal(g.complete, false);
  assert.equal(estimateCost(g, { in: 1, out: 2 }), null);
});

test("one missing component can be derived from a reported total", () => {
  const o = normalizeUsage("groq", { prompt_tokens: 500, total_tokens: 1500 });
  assert.equal(o.outputTokens, 1000);
  assert.equal(o.complete, true);
  assert.ok(o.derivedFields.includes("outputTokens"));

  const g = normalizeUsage("gemini", {
    promptTokenCount: 500, candidatesTokenCount: 600,
    toolUsePromptTokenCount: 0, totalTokenCount: 1500 });
  assert.equal(g.reasoningTokens, 400);
  assert.equal(g.outputTokens, 1000);
});

test("inconsistent breakdowns warn instead of silently passing", () => {
  const n = normalizeUsage("openrouter", {
    prompt_tokens: 100, completion_tokens: 100,
    completion_tokens_details: { reasoning_tokens: 400 },
    prompt_tokens_details: { cached_tokens: 500 } });
  assert.equal(n.outputTokens, 100);
  assert.equal(n.warnings.length, 2);
});

test("worker triple respects reasoningIncluded", () => {
  const included = normalizeUsage("openrouter", {
    promptTokens: 500, completionTokens: 1000, thinkingTokens: 400,
    reasoningIncluded: true });
  assert.equal(included.outputTokens, 1000);
  const separate = normalizeUsage("gemini", {
    promptTokens: 500, completionTokens: 600, thinkingTokens: 400 });
  assert.equal(separate.outputTokens, 1000);
});

/* ---------------- attempt tracing: P2-08 ---------------- */

const UNIT = { in: 1, out: 2, search: 0.014 };

test("trace records every attempt, retry reason, duration, and total cost", () => {
  const trace = attemptTrace("pro");
  const a1 = beginAttempt(trace, "gemini", "gemini-x", "req-1", "ai_chat", UNIT,
    { reasoning: { thinkingLevel: "HIGH" }, search: true });
  finishAttempt(a1, { outcome: "http_503", httpStatus: 503,
    usage: { promptTokenCount: 100, candidatesTokenCount: 0, thoughtsTokenCount: 0 } });
  const a2 = beginAttempt(trace, "groq", "openai/gpt-oss-120b", "req-1", "ai_chat", UNIT,
    { reasoning: { effort: "high" } });
  a2.close({ outcome: "success", httpStatus: 200,
    usage: { prompt_tokens: 100, completion_tokens: 1000,
             completion_tokens_details: { reasoning_tokens: 400 } } });

  assert.equal(a1.row.attemptNumber, 1);
  assert.equal(a2.row.attemptNumber, 2);
  assert.equal(a2.row.retryReason, "http_503");
  assert.equal(a2.row.plan, "pro");
  assert.equal(a2.row.normalized.outputTokens, 1000);
  assert.ok(a2.row.durationMs >= 0);
  assert.ok(a2.row.finishedAt);

  const s = trace.summary();
  assert.equal(s.attemptCount, 2);
  assert.equal(s.successCount, 1);
  close(s.totalEstimatedCostUsd,
    (100 + 0) / 1e6 + (100 + 2000) / 1e6);
  assert.equal(s.reconciliationRequired, false);
});

test("finishAttempt is idempotent and summary dedupes by attemptId", () => {
  const trace = attemptTrace({ plan: "lite", requestId: "req-2" });
  const a = beginAttempt(trace, "groq", "m", "req-2", "ai_chat", UNIT);
  const first = finishAttempt(a, { outcome: "success",
    usage: { prompt_tokens: 10, completion_tokens: 10 } });
  const again = finishAttempt(a, { outcome: "http_500",
    usage: { prompt_tokens: 99999, completion_tokens: 99999 } });
  assert.equal(again, first);
  assert.equal(a.row.outcome, "success");

  trace.attempts.push(a); // duplicate push must not double count
  const s = traceSummary(trace);
  assert.equal(s.attemptCount, 1);
  assert.equal(s.duplicatesRemoved, 1);
  close(s.totalEstimatedCostUsd, 30 / 1e6);
});

test("unknown usage on a dispatched attempt => null cost + reconciliation", () => {
  const trace = attemptTrace("max");
  const a = beginAttempt(trace, "gemini", "m", "r", "ai_chat", UNIT);
  finishAttempt(a, { outcome: "timeout" });
  assert.equal(a.row.estimatedCostUsd, null);
  assert.equal(a.row.reconciliationRequired, true);
  const s = traceSummary(trace);
  assert.equal(s.totalEstimatedCostUsd, null);
  assert.equal(s.unknownCostCount, 1);
  assert.equal(s.knownCostUsd, 0);
});

test("not_dispatched is a true zero, distinct from unknown", () => {
  const trace = attemptTrace("free");
  const a = beginAttempt(trace, "gemini", "m", "r", "ai_chat", UNIT);
  finishAttempt(a, { outcome: "not_dispatched" });
  assert.equal(a.row.estimatedCostUsd, 0);
  assert.equal(a.row.reconciliationRequired, false);
  assert.equal(traceSummary(trace).totalEstimatedCostUsd, 0);
});

test("search cost is inside the attempt cost; queries deduped", () => {
  const trace = attemptTrace("ultra");
  const a = beginAttempt(trace, "gemini", "m", "r", "ai_chat", UNIT,
    { search: true });
  finishAttempt(a, { outcome: "success",
    usage: { promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 0 },
    queries: ["jevexa pricing", "jevexa pricing", "jevexa plans"],
    sources: [{ url: "https://example.com/a" }, "not a url",
              "javascript:alert(1)"] });
  assert.deepEqual(a.row.queries, ["jevexa pricing", "jevexa plans"]);
  assert.equal(a.row.queryCount, 2);
  assert.deepEqual(a.row.sources, ["https://example.com/a"]);
  close(a.row.searchCostUsd, 0.028);
  close(a.row.estimatedCostUsd, 300 / 1e6 + 0.028);
  assert.equal(a.row.search.validResults, true);
});

test("raw usage kept on the row is numeric-only", () => {
  const trace = attemptTrace("pro");
  const a = beginAttempt(trace, "gemini", "m", "r", "ai_chat", UNIT);
  finishAttempt(a, { outcome: "success", usage: {
    promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 5,
    secret: "do-not-log", nested: { apiKey: "x", count: 3 } } });
  assert.equal(a.row.usage.promptTokenCount, 10);
  assert.equal(a.row.usage.secret, undefined);
  assert.deepEqual(a.row.usage.nested, { count: 3 });
});

/* ---------------- appliedCapabilities: P1-03 / P1-04 ---------------- */

function traceWith(attempts) {
  const trace = attemptTrace("ultra");
  for (const spec of attempts) {
    const a = beginAttempt(trace, spec.provider || "gemini", spec.model || "m",
      "r", "ai_chat", UNIT, spec.begin || {});
    finishAttempt(a, spec.finish || { outcome: "success",
      usage: { promptTokenCount: 10, candidatesTokenCount: 10, thoughtsTokenCount: 0 } });
  }
  return trace;
}

test("reasoning applied: explicit budget / level matching authorized", () => {
  const budget = traceWith([{ begin: { reasoning: { thinkingBudget: 6144 } } }]);
  let caps = appliedCapabilities(budget,
    { requestedThinking: "maximum", authorizedThinking: "maximum" });
  assert.equal(caps.appliedReasoning, "maximum");
  assert.equal(caps.reasoningStatus, "applied");
  assert.equal(caps.reasoning.verified, false);

  const level = traceWith([{ begin: { reasoning: { thinkingLevel: "HIGH" } } }]);
  caps = appliedCapabilities(level,
    { requestedThinking: "high", authorizedThinking: "high" });
  assert.equal(caps.appliedReasoning, "high");
  assert.equal(caps.reasoningStatus, "applied");
});

test("Extended capped to High on effort routes is reduced, not claimed", () => {
  const trace = traceWith([{ provider: "groq",
    begin: { reasoning: { effort: "high" } },
    finish: { outcome: "success",
      usage: { prompt_tokens: 10, completion_tokens: 10 } } }]);
  const caps = appliedCapabilities(trace,
    { requestedThinking: "maximum", authorizedThinking: "maximum" });
  assert.equal(caps.appliedReasoning, "high");
  assert.equal(caps.reasoningStatus, "reduced");
  assert.equal(caps.reasoning.capped, true);
  assert.ok(caps.degradedCapabilities.includes("reasoning"));
});

test("effort matching authorized is configured, never verified", () => {
  const trace = traceWith([{ provider: "openrouter",
    begin: { reasoning: { effort: "high" } },
    finish: { outcome: "success",
      usage: { prompt_tokens: 10, completion_tokens: 10 } } }]);
  const caps = appliedCapabilities(trace,
    { requestedThinking: "high", authorizedThinking: "high" });
  assert.equal(caps.appliedReasoning, "high");
  assert.equal(caps.reasoningStatus, "configured");
});

test("stripped reasoning and missing config are unavailable, not High", () => {
  const stripped = traceWith([
    { begin: { reasoning: { thinkingLevel: "HIGH" } },
      finish: { outcome: "http_400", httpStatus: 400 } },
    { begin: { reasoning: { stripped: true } } }
  ]);
  let caps = appliedCapabilities(stripped,
    { requestedThinking: "high", authorizedThinking: "high" });
  assert.equal(caps.reasoningStatus, "unavailable");
  assert.equal(caps.appliedReasoning, "instant");

  const missing = traceWith([{}]);
  caps = appliedCapabilities(missing,
    { requestedThinking: "high", authorizedThinking: "high" });
  assert.equal(caps.reasoningStatus, "unavailable");
  assert.equal(caps.appliedReasoning, null);

  // Instant with no reasoning parameter is correctly configured.
  caps = appliedCapabilities(missing,
    { requestedThinking: "instant", authorizedThinking: "instant" });
  assert.equal(caps.appliedReasoning, "instant");
  assert.equal(caps.reasoningStatus, "configured");
});

test("Instant floored to LOW by the model is configured, not reduced", () => {
  const trace = traceWith([{ begin: { reasoning: { thinkingLevel: "LOW" } } }]);
  const caps = appliedCapabilities(trace,
    { requestedThinking: "instant", authorizedThinking: "instant" });
  assert.equal(caps.appliedReasoning, "low");
  assert.equal(caps.reasoningStatus, "configured");
});

test("empty trace claims nothing", () => {
  const caps = appliedCapabilities(attemptTrace("pro"),
    { requestedThinking: "high", authorizedThinking: "high",
      searchRequested: true, searchAuthorized: true });
  assert.equal(caps.appliedReasoning, null);
  assert.equal(caps.reasoningStatus, "unavailable");
  assert.equal(caps.searchStatus.state, "unavailable");
  assert.equal(caps.searchStatus.validResults, false);

  const none = appliedCapabilities(null, {});
  assert.equal(none.attemptCount, 0);
  assert.equal(none.searchStatus.state, "off");
});

test("grounded requires BOTH query evidence and valid source URLs", () => {
  const grounded = traceWith([{ begin: { search: true },
    finish: { outcome: "success",
      usage: { promptTokenCount: 10, candidatesTokenCount: 10, thoughtsTokenCount: 0 },
      queries: ["jevexa"], sources: [{ url: "https://example.com" }] } }]);
  let caps = appliedCapabilities(grounded,
    { searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "grounded");
  assert.equal(caps.searchStatus.validResults, true);
  assert.equal(caps.searchStatus.executed, true);
  assert.deepEqual(caps.searchStatus.queries, ["jevexa"]);

  const queriesOnly = traceWith([{ begin: { search: true },
    finish: { outcome: "success",
      usage: { promptTokenCount: 10, candidatesTokenCount: 10, thoughtsTokenCount: 0 },
      queries: ["jevexa"], sources: [] } }]);
  caps = appliedCapabilities(queriesOnly,
    { searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "empty");
  assert.equal(caps.searchStatus.validResults, false);

  const sourcesOnly = traceWith([{ begin: { search: true },
    finish: { outcome: "success",
      usage: { promptTokenCount: 10, candidatesTokenCount: 10, thoughtsTokenCount: 0 },
      queries: [], sources: [{ url: "https://example.com" }] } }]);
  caps = appliedCapabilities(sourcesOnly,
    { searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "empty");
  assert.equal(caps.searchStatus.validResults, false);

  const invalidUrls = traceWith([{ begin: { search: true },
    finish: { outcome: "success",
      usage: { promptTokenCount: 10, candidatesTokenCount: 10, thoughtsTokenCount: 0 },
      queries: ["jevexa"], sources: ["not-a-url", "ftp://example.com"] } }]);
  caps = appliedCapabilities(invalidUrls,
    { searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "empty");
});

test("search rejected then fallback delivered => unavailable; search error => failed", () => {
  const rejected = traceWith([
    { begin: { search: { requested: true, attempted: true, rejected: true } },
      finish: { outcome: "http_400", httpStatus: 400 } },
    { provider: "groq", finish: { outcome: "success",
      usage: { prompt_tokens: 10, completion_tokens: 10 } } }
  ]);
  let caps = appliedCapabilities(rejected,
    { searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "unavailable");
  assert.equal(caps.searchStatus.validResults, false);
  assert.ok(caps.degradedCapabilities.includes("search"));

  const errored = traceWith([
    { begin: { search: true }, finish: { outcome: "timeout" } },
    { provider: "groq", finish: { outcome: "success",
      usage: { prompt_tokens: 10, completion_tokens: 10 } } }
  ]);
  caps = appliedCapabilities(errored,
    { searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "failed");

  const noDelivery = traceWith([
    { begin: { search: true }, finish: { outcome: "http_503", httpStatus: 503 } }
  ]);
  caps = appliedCapabilities(noDelivery,
    { searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "failed");
});

test("grounding on a failed attempt does not ground the fallback answer", () => {
  const trace = traceWith([
    { begin: { search: true },
      finish: { outcome: "http_500", httpStatus: 500,
        queries: ["jevexa"], sources: [{ url: "https://example.com" }] } },
    { provider: "groq", finish: { outcome: "success",
      usage: { prompt_tokens: 10, completion_tokens: 10 } } }
  ]);
  const caps = appliedCapabilities(trace,
    { searchRequested: true, searchAuthorized: true });
  assert.notEqual(caps.searchStatus.state, "grounded");
  assert.equal(caps.searchStatus.validResults, false);
});

test("search off / not authorized states", () => {
  const trace = traceWith([{}]);
  assert.equal(appliedCapabilities(trace, {}).searchStatus.state, "off");
  const caps = appliedCapabilities(trace,
    { searchRequested: true, searchAuthorized: false });
  assert.equal(caps.searchStatus.state, "unavailable");
  assert.equal(caps.searchStatus.requested, true);
  assert.equal(caps.searchStatus.authorized, false);
});

/* ---------------- rejectedOption ---------------- */

test("rejectedOption: specific thinking/search rejections only", () => {
  assert.equal(rejectedOption(
    { error: { message: "thinkingConfig is not supported for this model" } },
    "thinking"), true);
  assert.equal(rejectedOption(
    { error: { message: "Invalid argument: reasoning_effort must be one of low, medium, high" } },
    "thinking"), true);
  assert.equal(rejectedOption(
    { error: { message: "Unknown field: google_search" } }, "search"), true);
  assert.equal(rejectedOption(
    "Grounding is not supported on this model", "search"), true);
  assert.equal(rejectedOption(
    { error: { code: 400, status: "INVALID_ARGUMENT",
      details: [{ fieldViolations: [{ field: "tools[0].google_search",
        description: "invalid value" }] }] } }, "search"), true);
});

test("rejectedOption: generic 400 and unrelated invalid fields do not strip capabilities", () => {
  assert.equal(rejectedOption(
    { error: { message: "Invalid argument: contents[0].parts[0] is empty" } },
    "thinking"), false);
  assert.equal(rejectedOption(
    { error: { message: "Invalid argument: contents[0].parts[0] is empty" } },
    "search"), false);
  assert.equal(rejectedOption(
    { error: { message: "max_output_tokens must be greater than 0" } },
    "thinking"), false);
  assert.equal(rejectedOption(
    { error: { message: "thinking is enabled for this request" } },
    "thinking"), false);
  assert.equal(rejectedOption(
    { error: { message: "quota exceeded" } }, "search"), false);
  assert.equal(rejectedOption(null, "thinking"), false);
  assert.equal(rejectedOption({ error: { message: "unsupported" } }, "bogus"), false);
  // Cross-option: a search rejection is not a thinking rejection.
  assert.equal(rejectedOption(
    { error: { message: "google_search is not supported" } }, "thinking"), false);
});

/* ---------------- marginReport / marginAlert: P2-06 ---------------- */

test("marginReport thresholds: healthy >=65, monitor 60-65, breach <60, loss <0", () => {
  assert.equal(marginReport({ gross: 100, ai: 30 }).status, "healthy");
  assert.equal(marginReport({ gross: 100, ai: 35 }).status, "healthy"); // exactly 65
  assert.equal(marginReport({ gross: 100, ai: 38 }).status, "monitor");
  assert.equal(marginReport({ gross: 100, ai: 40 }).status, "monitor"); // exactly 60
  assert.equal(marginReport({ gross: 100, ai: 41 }).status, "breach");
  assert.equal(marginReport({ gross: 100, ai: 100 }).status, "breach"); // 0%
  assert.equal(marginReport({ gross: 100, ai: 101 }).status, "loss");
});

test("marginReport arithmetic: net, profit, 40% budget, projection", () => {
  const r = marginReport({
    gross: 1000, fees: 55, discounts: 20, adjustments: 25,
    ai: 200, search: 30, retries: 10, files: 5, infrastructure: 15,
    other: 0, elapsed: 0.5
  });
  assert.equal(r.netRevenue, 900);
  assert.equal(r.directCosts, 260);
  assert.equal(r.profit, 640);
  close(r.marginPct, (640 / 900) * 100);
  close(r.budget40, 360);
  close(r.budgetRemaining, 100);
  assert.equal(r.projected.netRevenue, 1800);
  assert.equal(r.projected.directCosts, 520);
  close(r.projectedMarginPct, r.marginPct);
  assert.equal(r.status, "healthy");
});

test("unknown expense => incomplete, never healthy; unfunded has no margin %", () => {
  const r = marginReport({ gross: 100, ai: 10, unknown: 1 });
  assert.equal(r.status, "incomplete");
  assert.equal(r.incomplete, true);

  const invalid = marginReport({ gross: 100, ai: Number.NaN });
  assert.equal(invalid.status, "incomplete");

  const free = marginReport({ gross: 0, ai: 12 });
  assert.equal(free.status, "unfunded");
  assert.equal(free.marginPct, null);
  assert.equal(free.profit, -12);

  const refunded = marginReport({ gross: 100, fees: 10, adjustments: 95, ai: 1 });
  assert.equal(refunded.status, "loss");
});

test("BINDING_USD_PER_CREDIT is 470/180000 and marginAlert uses the 40% budget", () => {
  close(BINDING_USD_PER_CREDIT, 470 / 180000, 1e-15);
  // 1000 credits => allocated $2.611..., 40% budget ≈ $1.0444.
  assert.equal(marginAlert(1.0, 1000), false);
  assert.equal(marginAlert(1.1, 1000), true);
  assert.equal(marginAlert(null, 1000), null);
  assert.equal(marginAlert(1.1, 0), null);
  assert.equal(marginAlert({ costUsd: 1.1, credits: 1000 }), true);
  assert.equal(marginAlert({ costUsd: null, credits: 1000 }), null);
});

/* ---------------- reconcilePeriod ---------------- */

function row(attemptId, overrides = {}) {
  return {
    attemptId, attemptNumber: 1, provider: "gemini", model: "m1",
    service: "ai_chat", plan: "pro", outcome: "success",
    estimatedCostUsd: 1, searchCostUsd: 0, queryCount: 0,
    startedAt: "2026-12-24T00:00:00.000Z", ...overrides
  };
}

test("reconcile dedupes attempts and invoice USD replaces estimates", () => {
  const attempts = [
    row("a1", { estimatedCostUsd: 2 }),
    row("a1", { estimatedCostUsd: 2 }), // duplicate telemetry
    row("a2", { attemptNumber: 2, outcome: "http_503", estimatedCostUsd: 0.5 }),
    row("a3", { provider: "groq", model: "m2", plan: "lite", estimatedCostUsd: 1 })
  ];
  const r = reconcilePeriod(attempts,
    [{ attemptId: "a1", amountUsd: 3 }], { gross: 100, fees: 5 });
  assert.equal(r.attemptCount, 3);
  assert.equal(r.duplicatesRemoved, 1);
  assert.equal(r.invoicedCostUsd, 3);
  assert.equal(r.estimatedCostUsd, 1.5);
  assert.equal(r.totalCostUsd, 4.5);
  assert.equal(r.unresolvedCount, 0);
  assert.equal(r.successCount, 2);
  close(r.costPerSuccessfulAttempt, 2.25);
  assert.equal(r.breakdowns.byProvider.gemini.attempts, 2);
  assert.equal(r.breakdowns.byProvider.groq.costUsd, 1);
  assert.equal(r.breakdowns.byPlan.lite.attempts, 1);
  assert.equal(r.breakdowns.byModel.m1.attempts, 2);
  assert.equal(r.breakdowns.byService.ai_chat.attempts, 3);
  assert.equal(r.margin.status, "healthy");
});

test("reconcile rejects missing/duplicate/unmatched IDs", () => {
  assert.throws(() => reconcilePeriod([{ outcome: "success" }], [], {}),
    /missing attemptId/);
  assert.throws(() => reconcilePeriod([row("a1")],
    [{ attemptId: "a1", amountUsd: 1 }, { attemptId: "a1", amountUsd: 2 }], {}),
    /duplicate invoice/);
  assert.throws(() => reconcilePeriod([row("a1")],
    [{ attemptId: "nope", amountUsd: 1 }], {}), /unknown attempt/);
  assert.throws(() => reconcilePeriod([row("a1")],
    [{ amountUsd: 1 }], {}), /additional/);
});

test("unresolved attempts make the period incomplete, total null", () => {
  const r = reconcilePeriod([
    row("a1", { estimatedCostUsd: 1 }),
    row("a2", { outcome: "timeout", estimatedCostUsd: null })
  ], [], { gross: 1000 });
  assert.equal(r.unresolvedCount, 1);
  assert.equal(r.totalCostUsd, null);
  assert.equal(r.totalKnownCostUsd, 1);
  assert.equal(r.costPerSuccessfulAttempt, null);
  assert.equal(r.knownCostPerSuccessfulAttempt, 1);
  assert.equal(r.margin.status, "incomplete");

  // An invoice resolves the unknown attempt.
  const resolved = reconcilePeriod([
    row("a1", { estimatedCostUsd: 1 }),
    row("a2", { outcome: "timeout", estimatedCostUsd: null })
  ], { a2: 0.25 }, { gross: 1000 });
  assert.equal(resolved.unresolvedCount, 0);
  assert.equal(resolved.totalCostUsd, 1.25);
  assert.equal(resolved.margin.status, "healthy");
});

test("search/retry subsets are informational; only explicit additional expense is added", () => {
  const attempts = [
    row("a1", { estimatedCostUsd: 1.028, searchCostUsd: 0.028, queryCount: 2 }),
    row("a2", { attemptNumber: 2, estimatedCostUsd: 0.5 })
  ];
  const r = reconcilePeriod(attempts, [], { gross: 100 });
  close(r.searchCostUsd, 0.028);
  close(r.retryCostUsd, 0.5);
  // Attempt total already includes search + retry: no double count.
  close(r.margin.directCosts, 1.528);
  assert.equal(r.margin.costs.search, 0);
  assert.equal(r.margin.costs.retries, 0);

  const withAdditional = reconcilePeriod(attempts, [], {
    gross: 100, searchExpensesAdditional: 0.1, retryExpensesAdditional: 0.2,
    infrastructure: 1
  });
  close(withAdditional.margin.directCosts, 1.528 + 0.3 + 1);
  close(withAdditional.margin.costs.search, 0.1);

  const periodInvoice = reconcilePeriod(attempts, [
    { scope: "period", additional: true, category: "files", amountUsd: 2 }
  ], { gross: 100 });
  close(periodInvoice.margin.costs.files, 2);
});

test("reconcile period filter excludes out-of-period attempts", () => {
  const r = reconcilePeriod([
    row("a1", { startedAt: "2026-12-10T00:00:00.000Z" }),
    row("a2", { startedAt: "2026-11-10T00:00:00.000Z" })
  ], [], { gross: 100, start: "2026-12-01T00:00:00.000Z",
           end: "2026-12-31T00:00:00.000Z" });
  assert.equal(r.attemptCount, 1);
  assert.equal(r.excludedCount, 1);
});

test("end-to-end: trace rows feed reconcilePeriod without double counting", () => {
  const trace = attemptTrace("pro");
  const a1 = beginAttempt(trace, "gemini", "m", "r", "ai_chat", UNIT,
    { search: true, reasoning: { thinkingLevel: "HIGH" } });
  finishAttempt(a1, { outcome: "http_503", httpStatus: 503,
    usage: { promptTokenCount: 100, candidatesTokenCount: 0, thoughtsTokenCount: 0 } });
  const a2 = beginAttempt(trace, "gemini", "m", "r", "ai_chat", UNIT,
    { search: true, reasoning: { thinkingLevel: "HIGH" } });
  finishAttempt(a2, { outcome: "success",
    usage: { promptTokenCount: 100, candidatesTokenCount: 600, thoughtsTokenCount: 400 },
    queries: ["jevexa"], sources: ["https://example.com"] });

  const caps = appliedCapabilities(trace, {
    requestedThinking: "high", authorizedThinking: "high",
    searchRequested: true, searchAuthorized: true });
  assert.equal(caps.reasoningStatus, "applied");
  assert.equal(caps.searchStatus.state, "grounded");

  const r = reconcilePeriod(trace.attempts, [], { gross: 15, fees: 1.25 });
  assert.equal(r.attemptCount, 2);
  close(r.totalCostUsd, traceSummary(trace).totalEstimatedCostUsd);
  close(r.searchCostUsd, 0.014);
  assert.equal(r.margin.incomplete, false);
});
