import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  attemptTrace,
  beginAttempt,
  finishAttempt,
  financeLedgerEnabled,
  financeLedgerRows,
  writeFinanceLedger,
  scheduleFinanceLedgerWrite,
  FINANCE_LEDGER_FLAG
} from "../provider-accounting.mjs";

// Durable finance ledger (migration #26): flagged write path, counts /
// costs / unit-price snapshot only, dedupe on attempt_id, fail-soft.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UNIT = { in: 0.30, out: 2.50, search: 0.014, estimate: true };
const ENABLED = { [FINANCE_LEDGER_FLAG]: "true" };
const CONFIG = { url: "https://project.supabase.co", service: "service-key" };

function sampleTrace() {
  const trace = attemptTrace({ plan: "pro", requestId: "req-1", service: "ai_chat" });
  const failed = beginAttempt(trace, "gemini", "gemini-x", "req-1", "ai_chat", UNIT,
    { reasoning: { thinkingBudget: 3072 } });
  finishAttempt(failed, { outcome: "http_500", httpStatus: 500 });
  const ok = beginAttempt(trace, "gemini", "gemini-x", "req-1", "ai_chat", UNIT, {
    reasoning: { thinkingBudget: 3072 },
    search: { requested: true, attempted: true }
  });
  finishAttempt(ok, {
    outcome: "success",
    httpStatus: 200,
    usage: {
      promptTokenCount: 1000,
      candidatesTokenCount: 400,
      thoughtsTokenCount: 100,
      cachedContentTokenCount: 200,
      totalTokenCount: 1500
    },
    queries: ["secret user query"],
    sources: ["https://example.com/private-source"]
  });
  return trace;
}

function captureLogger() {
  const lines = [];
  return { lines, log: line => lines.push(JSON.parse(line)) };
}

test("flag is OFF by default and only exact true enables it", () => {
  assert.equal(financeLedgerEnabled({}), false);
  assert.equal(financeLedgerEnabled(null), false);
  assert.equal(financeLedgerEnabled({ [FINANCE_LEDGER_FLAG]: "1" }), false);
  assert.equal(financeLedgerEnabled({ [FINANCE_LEDGER_FLAG]: "yes" }), false);
  assert.equal(financeLedgerEnabled({ [FINANCE_LEDGER_FLAG]: " true " }), true);
  assert.equal(financeLedgerEnabled({ [FINANCE_LEDGER_FLAG]: "TRUE" }), true);
});

test("rows: counts/costs/price snapshot only, credits recorded once on delivering attempt", () => {
  const { rows, skippedPending, skippedInvalid } =
    financeLedgerRows(sampleTrace(), { creditsCharged: 12.5 });
  assert.equal(rows.length, 2);
  assert.equal(skippedPending, 0);
  assert.equal(skippedInvalid, 0);
  const [failed, ok] = rows;
  assert.equal(failed.outcome, "http_500");
  assert.equal(failed.credits_charged, null);
  assert.equal(ok.credits_charged, 12.5);
  assert.equal(rows.reduce((n, r) => n + (r.credits_charged || 0), 0), 12.5);
  assert.equal(ok.input_tokens, 1000);
  assert.equal(ok.output_tokens, 500); // candidates + thoughts
  assert.equal(ok.reasoning_tokens, 100);
  assert.equal(ok.cached_tokens, 200);
  assert.equal(ok.reasoning_level, "high"); // 3072 budget
  assert.equal(ok.search_requested, true);
  assert.equal(ok.search_executed, true);
  assert.equal(ok.search_grounded, true);
  assert.equal(ok.query_count, 1);
  assert.equal(ok.source_count, 1);
  assert.equal(ok.input_usd_per_1m, 0.30);
  assert.equal(ok.output_usd_per_1m, 2.50);
  assert.equal(ok.search_usd_per_query, 0.014);
  assert.equal(ok.price_is_estimate, true);
  assert.ok(ok.price_snapshot_at);
  assert.ok(ok.estimated_cost_usd > 0);
  assert.ok(Math.abs(
    ok.token_cost_usd + ok.search_cost_usd - ok.estimated_cost_usd) < 1e-12);
  // No user-derived content anywhere in the payload.
  const payload = JSON.stringify(rows);
  assert.ok(!payload.includes("secret user query"));
  assert.ok(!payload.includes("example.com"));
  for (const row of rows) {
    assert.ok(!("user_id" in row) && !("queries" in row) && !("sources" in row));
  }
});

test("rows: pending attempts skipped, duplicates deduped, prose retry_reason dropped", () => {
  const trace = sampleTrace();
  beginAttempt(trace, "groq", "m", "req-1", "ai_chat", UNIT); // stays pending
  trace.attempts[0].row.retryReason = "user typed something private here";
  const dup = { ...trace.attempts[1].row };
  const { rows, skippedPending, duplicatesRemoved } =
    financeLedgerRows([...trace.attempts, dup], {});
  assert.equal(rows.length, 2);
  assert.equal(skippedPending, 1);
  assert.equal(duplicatesRemoved, 1);
  assert.equal(rows[0].retry_reason, null);
});

test("rows: no verified price (image) keeps cost and snapshot null, never $0", () => {
  const trace = attemptTrace({ plan: "max", requestId: "req-img", service: "ai_chat" });
  const attempt = beginAttempt(trace, "gemini", "image-model", "req-img", "ai_chat", null);
  finishAttempt(attempt, { outcome: "success", httpStatus: 200 });
  const { rows } = financeLedgerRows(trace, { creditsCharged: 40 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].estimated_cost_usd, null);
  assert.equal(rows[0].input_usd_per_1m, null);
  assert.equal(rows[0].price_snapshot_at, null);
  assert.equal(rows[0].reconciliation_required, true);
  assert.equal(rows[0].credits_charged, 40);
});

test("write: flag off is a no-op with zero I/O", async () => {
  let calls = 0;
  const result = await writeFinanceLedger({
    env: {}, config: CONFIG, trace: sampleTrace(),
    fetchImpl: async () => { calls += 1; return { ok: true }; }
  });
  assert.equal(result.status, "disabled");
  assert.equal(calls, 0);
  assert.equal(scheduleFinanceLedgerWrite({ env: {}, trace: sampleTrace() }), null);
});

test("write: batch insert dedupes on attempt_id via ignore-duplicates", async () => {
  let seen = null;
  const result = await writeFinanceLedger({
    env: ENABLED, config: CONFIG, trace: sampleTrace(), creditsCharged: 3,
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 201 };
    }
  });
  assert.equal(result.status, "written");
  assert.equal(result.written, 2);
  assert.equal(result.lost, 0);
  assert.equal(seen.url,
    "https://project.supabase.co/rest/v1/provider_attempt_ledger?on_conflict=attempt_id");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers.Prefer, "resolution=ignore-duplicates,return=minimal");
  assert.equal(seen.init.headers.apikey, "service-key");
  assert.equal(seen.init.headers.Authorization, "Bearer service-key");
  const body = JSON.parse(seen.init.body);
  assert.equal(body.length, 2);
  assert.ok(body.every(r => r.attempt_id && r.trace_id));
});

test("write: sb_secret_ key goes in apikey only, never Authorization", async () => {
  let headers = null;
  await writeFinanceLedger({
    env: ENABLED,
    config: { url: "https://project.supabase.co", service: "sb_secret_example" },
    trace: sampleTrace(),
    fetchImpl: async (_url, init) => {
      headers = init.headers;
      return { ok: true, status: 201 };
    }
  });
  assert.equal(headers.apikey, "sb_secret_example");
  assert.ok(!("Authorization" in headers));
});

test("write: table absent (migration not applied) is fail-soft and loss-logged with counts", async () => {
  const logger = captureLogger();
  const result = await writeFinanceLedger({
    env: ENABLED, config: CONFIG, trace: sampleTrace(), logger,
    fetchImpl: async () => ({
      ok: false, status: 404,
      json: async () => ({ code: "PGRST205", message: "table missing" })
    })
  });
  assert.equal(result.status, "table_absent");
  assert.equal(result.lost, 2);
  assert.equal(logger.lines.length, 1);
  assert.equal(logger.lines[0].type, "finance_ledger_write_failed");
  assert.equal(logger.lines[0].reason, "table_absent");
  assert.equal(logger.lines[0].attempted, 2);
  assert.equal(logger.lines[0].lost, 2);
  assert.equal(logger.lines[0].errorCode, "PGRST205");
  assert.ok(!JSON.stringify(logger.lines).includes("service-key"));
});

test("write: HTTP error, network error and timeout never throw", async () => {
  const logger = captureLogger();
  const http = await writeFinanceLedger({
    env: ENABLED, config: CONFIG, trace: sampleTrace(), logger,
    fetchImpl: async () => ({
      ok: false, status: 500, json: async () => ({ code: "XX000" })
    })
  });
  assert.equal(http.status, "failed");
  assert.equal(http.httpStatus, 500);
  const network = await writeFinanceLedger({
    env: ENABLED, config: CONFIG, trace: sampleTrace(), logger,
    fetchImpl: async () => { throw new Error("boom"); }
  });
  assert.equal(network.status, "failed");
  assert.equal(network.reason, "network_error");
  const timeout = await writeFinanceLedger({
    env: ENABLED, config: CONFIG, trace: sampleTrace(), logger, timeoutMs: 5,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    })
  });
  assert.equal(timeout.status, "failed");
  assert.equal(timeout.reason, "timeout");
  assert.equal(logger.lines.length, 3);
  assert.ok(logger.lines.every(l => l.type === "finance_ledger_write_failed" && l.lost === 2));
});

test("write: explicit null config never falls back to raw env", async () => {
  let calls = 0;
  const logger = captureLogger();
  const result = await writeFinanceLedger({
    env: {
      ...ENABLED,
      SUPABASE_URL: "https://evil.example.com",
      SUPABASE_SERVICE_ROLE_KEY: "whatever"
    },
    config: null, trace: sampleTrace(), logger,
    fetchImpl: async () => { calls += 1; return { ok: true }; }
  });
  assert.equal(result.status, "config_missing");
  assert.equal(calls, 0);
  assert.equal(logger.lines[0].reason, "config_missing");
});

test("schedule: registers the batch with ctx.waitUntil and resolves written", async () => {
  let waited = null;
  const task = scheduleFinanceLedgerWrite({
    env: ENABLED, config: CONFIG, trace: sampleTrace(),
    ctx: { waitUntil: p => { waited = p; } },
    fetchImpl: async () => ({ ok: true, status: 201 })
  });
  assert.ok(task instanceof Promise);
  assert.equal(waited, task);
  assert.equal((await task).status, "written");
  // No ctx: still runs best-effort and never rejects.
  const bare = scheduleFinanceLedgerWrite({
    env: ENABLED, config: CONFIG, trace: sampleTrace(),
    fetchImpl: async () => { throw new Error("down"); }
  });
  assert.equal((await bare).status, "failed");
});

test("worker wiring: emit point schedules ledger, env/ctx threaded to cascades", () => {
  const worker = fs.readFileSync(path.join(repoRoot, "worker.js"), "utf8");
  assert.match(worker, /financeLedgerEnabled, scheduleFinanceLedgerWrite/);
  assert.match(worker, /if \(env && financeLedgerEnabled\(env\)\) \{/);
  assert.match(worker, /scheduleFinanceLedgerWrite\(\{\s*env, ctx, config, trace/);
  const cascadeSites = worker.match(/execute(?:Gemini|Groq|OpenRouter)WithFallback\(\{ env, ctx,/g) || [];
  assert.equal(cascadeSites.length, 36); // +3 workflow AI-step provider cascades (r150), all env/ctx-threaded
  for (const handler of [
    "handleContent", "handleCrmScore",
    "handleOutreachGenerate", "handleSupportAi"
  ]) {
    assert.match(worker, new RegExp(`async function ${handler}\\(request, env, ctx\\)`));
    assert.match(worker, new RegExp(`return ${handler}\\(request, env, ctx\\);`));
  }
  // Guest content (r150) is routed through the device-cookie wrapper,
  // which must still thread env/ctx to the handler unchanged.
  assert.match(worker, /async function handleGuestContent\(request, env, ctx\)/);
  assert.match(worker,
    /return withGuestDeviceCookie\(request, env, req => handleGuestContent\(req, env, ctx\)\);/);
});

test("migration #26: guard, RLS, grants, snapshot columns, no customer data columns", () => {
  const sql = fs.readFileSync(path.join(
    repoRoot, "supabase/migrations/20261224000500_provider_finance_ledger.sql"), "utf8");
  assert.match(sql, /prerequisite missing: apply 20261224000400 first/);
  assert.match(sql, /alter table public\.provider_attempt_ledger enable row level security/);
  assert.match(sql, /revoke all on table public\.provider_attempt_ledger from public, anon, authenticated/);
  assert.match(sql, /grant select, insert, update on table public\.provider_attempt_ledger to service_role/);
  for (const column of [
    "token_cost_usd", "search_cost_usd", "input_usd_per_1m",
    "output_usd_per_1m", "cached_input_usd_per_1m", "tool_usd_per_1m",
    "search_usd_per_query", "price_is_estimate", "price_snapshot_at"
  ]) {
    assert.ok(sql.includes(column), `missing ${column}`);
  }
  assert.doesNotMatch(sql, /\buser_id\b|\bprompt\b|\bquery_text\b|\bsource_url\b/);
  assert.match(sql, /insert into public\.applied_migrations/);
  assert.match(sql, /'20261224000500'/);
});
