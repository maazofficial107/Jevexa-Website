#!/usr/bin/env node
/**
 * reconcile-margin.mjs — offline JEVEXA margin reconciliation.
 *
 * No production DB, no network, no credentials. Inputs are files the
 * owner exports manually:
 *   --attempts <file>   Cloudflare Worker log export containing
 *                       provider_attempt JSON events (NDJSON / JSON
 *                       array / log lines). provider_cost summaries
 *                       in the same export are ignored (double-count
 *                       guard); attempt rows already include retries
 *                       and search.
 *   --invoices <file>   Optional invoice CSV (attempt_id, amount_usd,
 *                       provider, category, ...). See parseInvoiceCsv.
 *   --period <file>     Optional JSON: {label,start,end,gross,fees,
 *                       discounts,adjustments,files,infrastructure,
 *                       other,elapsed,searchExpensesAdditional,
 *                       retryExpensesAdditional}
 *   --csv               Print the flat CSV export instead of JSON.
 *   --economics         Print the quantified plan-economics table
 *                       (simulation only; changes nothing commercial).
 *
 * Example:
 *   node scripts/reconcile-margin.mjs --attempts logs.ndjson \
 *     --invoices invoices.csv --period period.json
 *   node scripts/reconcile-margin.mjs --economics
 */
import { readFile } from "node:fs/promises";
import {
  parseAttemptLogExport, parseInvoiceCsv, reconcilePeriod,
  reconciliationToCsv, planEconomics
} from "../provider-accounting.mjs";

function argValue(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : null;
}

async function main() {
  if (process.argv.includes("--economics")) {
    console.log(JSON.stringify(planEconomics(), null, 2));
    return;
  }
  const attemptsPath = argValue("--attempts");
  if (!attemptsPath) {
    console.error(
      "Usage: node scripts/reconcile-margin.mjs --attempts <log-export> " +
      "[--invoices <csv>] [--period <json>] [--csv] | --economics");
    process.exitCode = 2;
    return;
  }
  const parsed = parseAttemptLogExport(await readFile(attemptsPath, "utf8"));

  let invoices = [];
  let invoiceErrors = [];
  const invoicesPath = argValue("--invoices");
  if (invoicesPath) {
    ({ invoices, errors: invoiceErrors } =
      parseInvoiceCsv(await readFile(invoicesPath, "utf8")));
  }

  let period = {};
  const periodPath = argValue("--period");
  if (periodPath) period = JSON.parse(await readFile(periodPath, "utf8"));

  const result = reconcilePeriod(parsed.attempts, invoices, period);
  if (process.argv.includes("--csv")) {
    process.stdout.write(reconciliationToCsv(result));
    if (invoiceErrors.length || result.margin.incomplete
        || parsed.telemetryLoss?.lossDetected) {
      process.exitCode = 3;
    }
    return;
  }
  console.log(JSON.stringify({
    logExport: {
      attemptCount: parsed.attemptCount,
      duplicatesRemoved: parsed.duplicatesRemoved,
      duplicateConflicts: parsed.duplicateConflicts,
      providerCostSummariesIgnored: parsed.providerCostSummariesIgnored,
      otherEventsIgnored: parsed.otherEventsIgnored,
      malformedLines: parsed.malformedLines,
      unknownCostCount: parsed.unknownCostCount,
      // Sequence-gap loss detection over stamped telemetry events:
      // lossDetected means the export is provably incomplete and the
      // reconciliation below understates provider cost.
      telemetryLoss: parsed.telemetryLoss
    },
    invoiceErrors,
    reconciliation: result
  }, null, 2));
  if (invoiceErrors.length || result.margin.incomplete
      || parsed.telemetryLoss?.lossDetected) {
    // Incomplete reconciliation is a finding, not a crash: exit 3 so
    // automation cannot mistake it for a verified healthy margin.
    process.exitCode = 3;
  }
}

main().catch(err => {
  console.error(`reconcile-margin: ${err?.message || err}`);
  process.exitCode = 1;
});
