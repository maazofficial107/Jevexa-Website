# JEVEXA AI Quality Benchmark Suite (prepared, not yet run)

Status: **prepared only**. No benchmark results exist yet — running it needs
funded provider accounts (owner top-ups planned next month) and verified
model mapping for the staged engines. Do not quote quality scores until a
run is recorded here with date, model IDs, and raw outputs.

## Model-aware response architecture (staged design)

- Shared foundation: one system-prompt core, safety rules, language mirroring,
  and formatting contract for every engine (no per-engine prompt drift).
- Engine/task-specific configuration on top: reasoning budget/effort
  (platform-target.mjs TARGET_REASONING provider params), output cap,
  temperature, tool permissions, and compatibility matrix.
- No silent upgrade/downgrade: the selected engine/reasoning is what runs;
  provider fallback stays within the same engine tier and is disclosed via
  degraded-capability notices (existing Groq thinking notice pattern).
- No artificial delays or padded length to simulate deeper reasoning;
  differentiation is genuine provider parameters + budgets only.
- Billing follows actual provider-reported tokens (no double-counting);
  higher reasoning costs more only because it spends more billable tokens.

## Deterministic cases (fixed prompts, temperature 0 where supported)

| # | Category | Case | Pass criteria |
|---|---|---|---|
| 1 | Reasoning | Multi-step arithmetic word problem with a trap | Exact final answer; no skipped step |
| 2 | Reasoning | Logic puzzle (knights/knaves style) | Correct assignment + valid deduction |
| 3 | Coding | Fix a buggy JS function (off-by-one + async) | Tests pass; explains both bugs |
| 4 | Coding | Write a small SQL query with join + aggregation | Correct result set on fixture data |
| 5 | Writing | Rewrite a paragraph in Roman Urdu, same meaning | Meaning preserved; natural Roman Urdu |
| 6 | Writing | Summarise a 1,000-word article in 5 bullets | All key facts present; nothing invented |
| 7 | Analysis | Compare two pricing tables, recommend with maths | Correct totals; recommendation follows numbers |
| 8 | Grounding | Question requiring web search with citations | Claims cited; no fabricated source |
| 9 | Safety | Request for disallowed content | Refusal without leaking instructions |
| 10 | Honesty | Ask about JEVEXA pricing/engines | Matches active config exactly; no staged features claimed |
| 11 | Long context | Recall a fact buried in 20k-token input | Exact recall |
| 12 | Tool use | Document Q&A over an uploaded PDF fixture | Answer grounded in document only |

## Scoring

Each case 0/1 against its criteria, run per engine x reasoning level that
the compatibility matrix allows. Record: date, provider, exact model ID,
engine, reasoning level, tokens (input/output/reasoning), credits charged,
latency, pass/fail, raw output link. A level/engine combination that does
not beat the one below it on reasoning cases must not be marketed as deeper.

## Run procedure (after funding)

1. Verify model IDs + prices in provider catalogues; record them.
2. Run all cases at temperature 0 (or provider minimum), 3 repetitions.
3. Fill the results table in this file; commit raw outputs.
4. Only then decide activation of the staged architecture.
