# Margin monitoring & offline reconciliation

Internal finance only. Nothing here charges customers or changes
prices, credits, quotas or surcharges.

## What is recorded

- Every provider attempt (first try, fallback, retry, image
  generation) emits one `provider_attempt` Worker log event with
  plan, service, provider, model, outcome, timestamps, normalized
  token usage, query/source **counts** (never raw queries/URLs),
  estimated USD cost (token + search for that attempt), and
  `reconciliationRequired` when cost is unknown.
- The legacy `provider_cost` summary event is **not** an additional
  expense. Its `traceTotalCostUsd` / margin alert now cover the whole
  trace (all retries); unknown attempt cost makes the alert `null`
  (incomplete), never "safe".
- Image-generation attempts have no verified per-image price
  configured, so their cost stays unknown until invoiced. Do not
  borrow a text-token price for them.

Attempt events currently live in Cloudflare Worker logs only — there
is no durable finance table. Reconciliation is therefore an offline
export workflow (no production DB schema change):

1. Export Worker logs for the period (Cloudflare dashboard / logpush).
2. Export provider invoices to CSV. Attempt-level rows:
   `attempt_id,amount_usd`. Period totals (e.g. a provider invoice
   total with no attempt mapping): `provider,category,amount_usd` —
   only use a provider total when the attempt rows in the same run do
   **not** already cover that expense, or it double counts.
3. Write a period JSON with collected revenue:
   `{"label":"2026-12","start":"...","end":"...","gross":0,"fees":0,
   "discounts":0,"adjustments":0,"infrastructure":0,"other":0}`.
   Fees are subtracted once, inside `marginReport`.
4. Run:

   ```sh
   node scripts/reconcile-margin.mjs --attempts logs.ndjson \
     --invoices invoices.csv --period period.json
   node scripts/reconcile-margin.mjs --attempts logs.ndjson --csv
   node scripts/reconcile-margin.mjs --economics
   ```

Exit codes: `0` complete, `3` incomplete (unknown expense or invoice
CSV errors — margin must not be presented as verified/healthy),
`2` usage, `1` error.

## Rules that prevent false margins

- Unknown usage/cost is `null`, never $0; a period with unresolved
  attempts reports `incomplete` and `totalCostUsd: null`.
- Search/retry totals in the result are informational subsets of the
  attempt total. Genuinely separate expense enters only as explicit
  period-additional invoice rows or `searchExpensesAdditional` /
  `retryExpensesAdditional`.
- Duplicate attempt telemetry is deduped; duplicates with conflicting
  cost/outcome are reported as warnings.
- Attempts without a parseable `startedAt` are excluded from a
  period-filtered run (they cannot be attributed safely).
- Breakdowns (`byPlan/byService/byProvider/byModel/byOutcome`) carry
  attempts, successes/failures, retries, estimated vs invoiced cost,
  search queries, tokens, unresolved count, and cost per successful
  attempt (`null` while any bucket attempt is unresolved).

## Quantified options

`planEconomics()` / `--economics` reproduces the heavy-use margin
table and the exact price/credit/cost change each plan would need
for 60% under stated assumptions. It is a simulation for an owner
decision; it applies no commercial change.
