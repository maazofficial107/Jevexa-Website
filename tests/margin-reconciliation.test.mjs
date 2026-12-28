import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  estimateCost, normalizeUsage, reconcilePeriod,
  parseAttemptLogExport, parseInvoiceCsv, reconciliationToCsv,
  planEconomics
} from "../provider-accounting.mjs";

const close = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps,
    `expected ${actual} ≈ ${expected}`);

const attemptEvent = (overrides = {}) => JSON.stringify({
  type: "provider_attempt",
  attemptId: "a1", attemptNumber: 1, traceId: "t1", requestId: "r1",
  service: "ai_chat", tier: "pro", plan: "pro", provider: "gemini",
  model: "gemini-3.5-flash-lite", outcome: "success", httpStatus: 200,
  startedAt: "2026-12-24T10:00:00.000Z",
  finishedAt: "2026-12-24T10:00:01.000Z", durationMs: 1000,
  queryCount: 1, sourceCount: 2,
  queries: ["private user-derived query"],
  sources: ["https://example.com/private"],
  normalized: { inputTokens: 1000, outputTokens: 1000 },
  estimatedCostUsd: 0.014 + 0.0028, tokenCostUsd: 0.0028,
  searchCostUsd: 0.014, reconciliationRequired: false,
  creditsCharged: 4.5,
  ...overrides
});

test("log export: provider_cost summaries ignored, duplicates deduped, raw queries stripped", () => {
  const text = [
    attemptEvent(),
    attemptEvent(), // duplicate telemetry
    JSON.stringify({ type: "provider_cost", requestId: "r1", estCostUsd: 99 }),
    JSON.stringify({ type: "something_else" }),
    "2026-12-24 INFO " + attemptEvent({
      attemptId: "a2", attemptNumber: 2, outcome: "timeout",
      estimatedCostUsd: null, tokenCostUsd: null, searchCostUsd: null,
      reconciliationRequired: true
    }),
    "not json at all"
  ].join("\n");
  const parsed = parseAttemptLogExport(text);
  assert.equal(parsed.attemptCount, 2);
  assert.equal(parsed.duplicatesRemoved, 1);
  assert.equal(parsed.providerCostSummariesIgnored, 1);
  assert.equal(parsed.otherEventsIgnored, 1);
  assert.equal(parsed.malformedLines, 1);
  assert.equal(parsed.unknownCostCount, 1);
  assert.equal(parsed.attempts[0].queries, undefined);
  assert.equal(parsed.attempts[0].sources, undefined);
  assert.equal(parsed.attempts[0].queryCount, 1);
  assert.equal(parsed.attempts[0].sourceCount, 2);

  // The $99 summary must not leak into reconciliation.
  const r = reconcilePeriod(parsed.attempts, [], { gross: 100 });
  close(r.totalKnownCostUsd, 0.0168);
  assert.equal(r.totalCostUsd, null); // timeout attempt unresolved
  assert.equal(r.margin.status, "incomplete");
});

test("log export: JSON array and conflicting duplicates reported", () => {
  const parsed = parseAttemptLogExport(JSON.stringify([
    JSON.parse(attemptEvent()),
    JSON.parse(attemptEvent({ estimatedCostUsd: 5 }))
  ]));
  assert.equal(parsed.attemptCount, 1);
  assert.equal(parsed.duplicateConflicts, 1);
});

test("invoice CSV: quoted fields, $ amounts, provider totals, errors collected", () => {
  const csv = [
    "attempt_id,amount_usd,provider,category,label,currency",
    'a1,"$1,234.50",gemini,ai,"December, final",USD',
    ",25.00,cloudflare,infrastructure,Workers,USD",
    "a1,2.00,gemini,ai,duplicate,USD",
    "a2,-3,gemini,ai,negative,USD",
    "a3,4.00,gemini,ai,euro,EUR",
    ",9.99,,,orphan,USD"
  ].join("\r\n");
  const { invoices, errors } = parseInvoiceCsv(csv);
  assert.equal(invoices.length, 2);
  assert.deepEqual(invoices[0], { attemptId: "a1", amountUsd: 1234.5 });
  assert.equal(invoices[1].scope, "period");
  assert.equal(invoices[1].additional, true);
  assert.equal(invoices[1].category, "infrastructure");
  assert.equal(errors.length, 4);
  assert.ok(errors.some(e => /duplicate/.test(e.error)));
  assert.ok(errors.some(e => /non-USD/.test(e.error)));
});

test("invoice CSV without amount column is an error, never empty success", () => {
  const { invoices, errors } = parseInvoiceCsv("attempt_id,notes\na1,hi\n");
  assert.equal(invoices.length, 0);
  assert.equal(errors.length, 1);
});

test("reconcile: invoiced search split unknown is resolved; breakdowns complete", () => {
  const rows = [
    { attemptId: "a1", attemptNumber: 1, plan: "ultra", service: "ai_chat",
      provider: "gemini", model: "m", outcome: "success",
      estimatedCostUsd: null, searchCostUsd: null, queryCount: 2,
      normalized: { inputTokens: 100, outputTokens: 200 },
      startedAt: "2026-12-24T00:00:00.000Z" },
    { attemptId: "a2", attemptNumber: 2, plan: "ultra", service: "ai_chat",
      provider: "gemini", model: "m", outcome: "http_503",
      estimatedCostUsd: 0.5, searchCostUsd: 0, queryCount: 0,
      normalized: { inputTokens: 50, outputTokens: 0 },
      startedAt: "2026-12-24T00:01:00.000Z" }
  ];
  const r = reconcilePeriod(rows, [{ attemptId: "a1", amountUsd: 1 }],
    { gross: 49, fees: 2.95 });
  assert.equal(r.unresolvedCount, 0);
  assert.equal(r.searchCostUnknownCount, 0);
  close(r.totalCostUsd, 1.5);
  assert.equal(r.retryAttemptCount, 1);
  close(r.retryCostUsd, 0.5);
  close(r.failureCostUsd, 0.5);
  close(r.successCostUsd, 1);
  assert.equal(r.searchQueries, 2);
  const ultra = r.breakdowns.byPlan.ultra;
  assert.equal(ultra.attempts, 2);
  assert.equal(ultra.failures, 1);
  assert.equal(ultra.retries, 1);
  close(ultra.invoicedCostUsd, 1);
  close(ultra.estimatedCostUsd, 0.5);
  close(ultra.costPerSuccessfulAttempt, 1.5);
  assert.equal(r.breakdowns.byOutcome.http_503.attempts, 1);
  assert.equal(r.margin.incomplete, false);
});

test("reconcile: no-timestamp attempts excluded from period; their invoices excluded, not thrown", () => {
  const rows = [
    { attemptId: "a1", plan: "pro", service: "ai_chat", provider: "gemini",
      model: "m", outcome: "success", estimatedCostUsd: 1,
      startedAt: "2026-12-10T00:00:00.000Z" },
    { attemptId: "a2", plan: "pro", service: "ai_chat", provider: "gemini",
      model: "m", outcome: "success", estimatedCostUsd: 2 }
  ];
  const r = reconcilePeriod(rows, [{ attemptId: "a2", amountUsd: 2 }], {
    gross: 100, start: "2026-12-01T00:00:00.000Z",
    end: "2026-12-31T00:00:00.000Z"
  });
  assert.equal(r.attemptCount, 1);
  assert.equal(r.excludedNoTimestampCount, 1);
  assert.equal(r.excludedInvoiceCount, 1);
  close(r.totalCostUsd, 1);
});

test("reconcile: conflicting duplicate telemetry warned", () => {
  const base = { attemptId: "a1", plan: "pro", service: "ai_chat",
    provider: "gemini", model: "m", outcome: "success" };
  const r = reconcilePeriod([
    { ...base, estimatedCostUsd: 1 },
    { ...base, estimatedCostUsd: 9 }
  ], [], { gross: 100 });
  assert.equal(r.duplicatesRemoved, 1);
  assert.equal(r.duplicateConflicts, 1);
  assert.ok(r.warnings.some(w => /conflicting/.test(w)));
});

test("estimateCost: explicit search queries without search price => unknown, not omitted", () => {
  const n = normalizeUsage("gemini", {
    promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 0
  });
  assert.equal(estimateCost({ ...n, queryCount: 2 }, { in: 1, out: 1 }), null);
  close(estimateCost({ ...n, queryCount: 2 }, { in: 1, out: 1, search: 0.014 }),
    200 / 1e6 + 0.028);
  // Token-only callers (no query count) unchanged.
  close(estimateCost(n, { in: 1, out: 1 }), 200 / 1e6);
});

test("reconciliation CSV: summary + breakdowns, unknown blank, formula guard", () => {
  const r = reconcilePeriod([
    { attemptId: "a1", plan: "=evil", service: "ai_chat", provider: "gemini",
      model: "m", outcome: "timeout", estimatedCostUsd: null }
  ], [], { label: "2026-12", gross: 100 });
  const csv = reconciliationToCsv(r);
  assert.ok(csv.startsWith("section,key,attempts"));
  assert.ok(csv.includes("summary,2026-12,1,0,1"));
  assert.ok(csv.includes("'=evil"));
  assert.ok(csv.includes("incomplete"));
});

test("planEconomics: heavy margins match audited simulation exactly", () => {
  const e = planEconomics();
  const pct = (plan, period) => e.plans[plan][period].marginPct;
  close(pct("lite", "monthly"), 67.06, 0.01);
  close(pct("lite", "annual"), 62.75, 0.01);
  close(pct("pro", "monthly"), 64.36, 0.01);
  close(pct("pro", "annual"), 56.86, 0.01);
  close(pct("max", "monthly"), 58.41, 0.01);
  close(pct("max", "annual"), 48.79, 0.01);
  close(pct("ultra", "monthly"), 51.14, 0.01);
  close(pct("ultra", "annual"), 39.46, 0.01);
  assert.equal(e.plans.lite.annual.meetsTarget, true);
  assert.equal(e.plans.pro.annual.meetsTarget, false);
  assert.equal(e.plans.ultra.monthly.meetsTarget, false);
});

test("planEconomics: quantified 60% options (price / credits / cost / search)", () => {
  const e = planEconomics();
  // Ultra annual: $470 -> $711.05, or 15,000 -> 9,911 credits,
  // or 33.9% Deep cost reduction to $7.93/M avg.
  close(e.plans.ultra.annual.requiredGrossPrice, 711.05, 0.01);
  assert.equal(e.plans.ultra.annual.maxCreditsAtCurrentPrice, 9911);
  close(e.plans.ultra.annual.requiredCostReductionPct, 33.9, 0.1);
  close(e.plans.ultra.annual.requiredAvgUsdPerMillionTokens, 7.93, 0.01);
  close(e.plans.ultra.annual.searchSurchargeCreditsFor60, 14.13, 0.01);
  // Pro annual needs only $144 -> $155.26 (discount 20% -> 13.7%).
  close(e.plans.pro.annual.requiredGrossPrice, 155.26, 0.01);
  close(e.plans.pro.requiredAnnualDiscountPct, 13.74, 0.01);
  // Max monthly $29 -> $30.13.
  close(e.plans.max.monthly.requiredGrossPrice, 30.13, 0.01);
  // Search-quota worst case within credits (Ultra 4,500 queries).
  const worst = e.plans.ultra.annual.searchQuotaWorstCase;
  assert.equal(worst.queriesPerMonth, 4500);
  close(worst.costUsd, 72, 1e-9);
  close(worst.marginPct, -93.7, 0.1);
  // Boost stays above target even spent entirely on Deep.
  assert.ok(e.boost.mini.deepMarginPct > 60);
  assert.ok(e.boost.power.deepMarginPct > 60);
  close(e.freeWelcomeCoreCostUsd, 0.14, 1e-9);
});

test("planEconomics: output-heavy split worsens Deep margin (sensitivity)", () => {
  const e = planEconomics({ inputShare: 0.2 });
  close(e.plans.ultra.monthly.heavyCostUsd, 31.5, 1e-9);
  assert.ok(e.plans.ultra.monthly.marginPct < 32);
});

test("worker: trace-total margin alert, attempt timestamps, no raw queries, image tracing, model dedupe", async () => {
  const src = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.ok(src.includes("traceTotalCostUsd"), "summary must carry trace total");
  assert.ok(/marginAlert\(traceTotalCostUsd/.test(src),
    "margin alert must use whole-trace cost incl. retries");
  assert.ok(src.includes("startedAt: row.startedAt"));
  assert.ok(!src.includes("queries: row.queries"),
    "raw search queries must not be logged");
  assert.ok(!src.includes("sources: row.sources"),
    "raw source URLs must not be logged");
  assert.ok(src.includes("sourceCount:"));
  assert.ok(src.includes("pricing: route.pricing || null"),
    "image attempts traced with their pinned route pricing");
  assert.ok(src.includes("costUsd: 0.008") && src.includes("costUsd: 0.0336"),
    "Standard/Quality route costs pinned for margin tracing");
  assert.ok(src.includes("trace: chatTrace"),
    "image cascade must share the chat trace");
  assert.equal((src.match(/models = dedupeModels\(models\)/g) || []).length, 2,
    "Gemini/Groq text cascades dedupe fallback models");
  assert.ok(src.includes("const IMAGE_ROUTES = Object.freeze({"),
    "image routes are pinned, not a deduped env model chain");
  assert.ok(!src.includes("OPENROUTER_IMAGE_MODEL") || src.includes("OPENROUTER_IMAGE_MODEL are ignored"),
    "no env override can swap in a loss-making image model");
});
