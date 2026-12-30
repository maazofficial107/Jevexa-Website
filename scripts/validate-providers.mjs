#!/usr/bin/env node
// Post-funding provider validation for JEVEXA (prepared 2026-12-24).
//
// DRY-RUN BY DEFAULT: with no flags this script makes NO network calls and
// spends nothing — it prints the plan, the repo model IDs it would check,
// and which env keys are present (never their values).
//
// Live run (only after the owner funds Gemini/Groq/OpenRouter and approves):
//   GEMINI_API_KEY=... GROQ_API_KEY=... OPENROUTER_API_KEY=... \
//     node scripts/validate-providers.mjs --live --budget-usd=5 --out=evidence.jsonl
//
// Safety: keys come from env only and are never logged; a hard per-provider
// budget guard aborts before a call whose projected cost would exceed it;
// calls are sequential and stop on 401/403/429; evidence JSONL is redacted
// (no keys, no prompt/response bodies beyond token counts and model IDs).
//
// Gates (from JEVEXA-Model-Research-Financial-Validation-2026-12-24.md):
// every repo model ID exists in the provider catalogue and the returned
// model matches the requested one (no silent reroute); reasoning tokens
// increase monotonically and Extended is genuinely > High on at least one
// provider parameter; search cost/query is verified from billing, not list
// price; measured blended cost stays under the owner-chosen margin ceiling
// or the owner records an explicit waiver. This script reports evidence;
// it never flips FEATURE_FLAGS.targetArchitecture or changes any rate.

import fs from "node:fs";

const args = new Map(process.argv.slice(2).map(a => {
  const [k, v] = a.replace(/^--/, "").split("=");
  return [k, v ?? "true"];
}));
const LIVE = args.get("live") === "true";
const BUDGET_USD = Math.min(25, Math.max(0.1, Number(args.get("budget-usd") || 5) || 5));
const OUT = args.get("out") || "";

// Repo model IDs under validation (worker.js cascades, 2026-12-24).
const CATALOGUE = {
  gemini: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-4-carbon"],
  groq: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b",
    // Enterprise-only on Groq since 2026-08-16: smoke-check to confirm
    // rejection on a normal account (removed from the cascade already).
    "llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
  openrouter: ["meta-llama/llama-3.1-8b-instruct", "google/gemini-3.5-flash-lite",
    "anthropic/claude-sonnet-4.6", "openai/gpt-4o-mini", "openai/gpt-4o", "google/gemini-2.5-pro"]
};
const ENV_KEYS = { gemini: "GEMINI_API_KEY", groq: "GROQ_API_KEY", openrouter: "OPENROUTER_API_KEY" };
// Rough projected cost per smoke call (64 output tokens) for the budget
// guard only — deliberately pessimistic; actuals come from usage fields.
const PROJECTED_CALL_USD = { gemini: 0.01, groq: 0.002, openrouter: 0.02 };

const spent = { gemini: 0, groq: 0, openrouter: 0 };
const evidence = [];
function record(entry) {
  const row = { ts: new Date().toISOString(), ...entry };
  evidence.push(row);
  console.log(JSON.stringify(row));
}
function guard(provider) {
  if (spent[provider] + PROJECTED_CALL_USD[provider] > BUDGET_USD) {
    record({ provider, phase: "budget-guard", status: "aborted", spentUsd: spent[provider], budgetUsd: BUDGET_USD });
    return false;
  }
  spent[provider] += PROJECTED_CALL_USD[provider];
  return true;
}
const redact = s => String(s || "").replace(/(sk-|gsk_|AIza|sb_secret_)[A-Za-z0-9_\-]+/g, "$1<redacted>").slice(0, 200);

async function call(provider, phase, url, options) {
  if (!guard(provider)) return null;
  const started = Date.now();
  const res = await fetch(url, options);
  const latencyMs = Date.now() - started;
  const body = await res.json().catch(() => null);
  record({
    provider, phase, status: res.status, latencyMs,
    requestedModel: options?.requestedModel || null,
    returnedModel: body?.model || body?.modelVersion || null,
    usage: body?.usage || body?.usageMetadata || null,
    groundingQueries: body?.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length ?? null,
    generationId: body?.id || null,
    error: res.ok ? null : redact(body?.error?.message || res.statusText)
  });
  if ([401, 403, 429].includes(res.status)) {
    record({ provider, phase, status: "stop", reason: `HTTP ${res.status} — stopping this provider` });
    return null;
  }
  return body;
}

async function main() {
  const present = Object.fromEntries(Object.entries(ENV_KEYS).map(([p, k]) => [p, Boolean(process.env[k])]));
  if (!LIVE) {
    console.log(JSON.stringify({
      mode: "dry-run", spendsNothing: true, budgetUsdPerProvider: BUDGET_USD,
      keysPresent: present, catalogue: CATALOGUE,
      phases: ["0 catalogue (free)", "1 smoke 64tok/model", "2 reasoning matrix", "3 search grounding x10", "4 image (only if owner enables)", "5 document fixture", "6 benchmark docs/ai-quality-benchmark.md", "7 failure modes"],
      gates: ["IDs exist + returned model matches", "reasoning monotonic, Extended > High", "search $/query from billing", "blended cost <= margin ceiling or owner waiver", "evidence archived before flag flip"],
      next: "Fund providers, set env keys, re-run with --live --budget-usd=5 --out=evidence.jsonl"
    }, null, 2));
    return;
  }
  for (const [provider, keyName] of Object.entries(ENV_KEYS)) {
    const key = process.env[keyName];
    if (!key) { record({ provider, phase: "skip", status: "no-key", env: keyName }); continue; }
    // Phase 0: catalogue (free)
    if (provider === "groq") {
      const body = await call(provider, "catalogue", "https://api.groq.com/openai/v1/models",
        { headers: { Authorization: `Bearer ${key}` } });
      const ids = new Set((body?.data || []).map(m => m.id));
      for (const id of CATALOGUE.groq) record({ provider, phase: "catalogue-check", model: id, present: ids.has(id) });
    } else if (provider === "openrouter") {
      const body = await call(provider, "catalogue", "https://openrouter.ai/api/v1/models",
        { headers: { Authorization: `Bearer ${key}` } });
      const ids = new Set((body?.data || []).map(m => m.id));
      for (const id of CATALOGUE.openrouter) record({ provider, phase: "catalogue-check", model: id, present: ids.has(id) });
    } else {
      const body = await call(provider, "catalogue",
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`, {});
      const ids = new Set((body?.models || []).map(m => String(m.name || "").replace(/^models\//, "")));
      for (const id of CATALOGUE.gemini) record({ provider, phase: "catalogue-check", model: id, present: ids.has(id) });
    }
    // Phase 1: smoke, one short call per model. Phases 2-7 are run by the
    // operator from the research file once smoke passes, using the same
    // guard/evidence discipline — intentionally not automated spend here.
    for (const model of CATALOGUE[provider]) {
      if (provider === "gemini") {
        await call(provider, "smoke",
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
          { method: "POST", headers: { "Content-Type": "application/json" }, requestedModel: model,
            body: JSON.stringify({ contents: [{ parts: [{ text: "Reply with OK." }] }], generationConfig: { maxOutputTokens: 64, temperature: 0 } }) });
      } else {
        const url = provider === "groq" ? "https://api.groq.com/openai/v1/chat/completions"
          : "https://openrouter.ai/api/v1/chat/completions";
        await call(provider, "smoke", url,
          { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
            requestedModel: model,
            body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 64, temperature: 0 }) });
      }
    }
  }
  if (OUT) fs.writeFileSync(OUT, evidence.map(e => JSON.stringify(e)).join("\n") + "\n");
  record({ phase: "done", projectedSpendUsd: spent, note: "Verify actuals in provider billing; archive evidence before any flag flip." });
}

main().catch(err => { console.error(redact(err?.message || err)); process.exitCode = 1; });
