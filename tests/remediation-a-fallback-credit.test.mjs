import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";
import {
  createCircuitBreaker, parseRetryAfterMs, retryBackoffMs,
  createCascadeDeadline, classifyProviderFailure,
  creditReconciliationState, MAX_RETRY_WAIT_MS
} from "../worker-reliability.mjs";
import { attemptTrace, beginAttempt, finishAttempt, traceSummary } from "../provider-accounting.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const requestId = "00000000-0000-4000-8000-0000000000a1";
const userId = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";
const env = {
  GEMINI_API_KEY: "unit-test-gemini",
  GROQ_API_KEY: "unit-test-groq",
  OPENROUTER_API_KEY: "unit-test-openrouter",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function chatReq(body) {
  return new Request("https://jevexa.test/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer unit-test-token",
      "Idempotency-Key": requestId
    },
    body: JSON.stringify(body)
  });
}

async function withFetch(fetchMock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = fetchMock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

function supabaseMock(providerHandler, captured, uid = userId) {
  return async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: uid });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "lite", balance: 1000 }]);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json([]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      captured.reserves += 1;
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 100, balance: 900 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      captured.settles += 1;
      const charged = JSON.parse(options.body).p_metadata.charged_credits;
      return Response.json({ ok: true, charged_credits: charged, balance: 1000 - charged });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      captured.releases += 1;
      return Response.json({ ok: true, balance: 1000 });
    }
    return providerHandler(url, options);
  };
}

/* ---- Retry-After / backoff / deadline primitives ---- */

test("parseRetryAfterMs: seconds, HTTP-date, invalid, negative and huge values are bounded", () => {
  assert.equal(parseRetryAfterMs("2"), 2000);
  assert.equal(parseRetryAfterMs("0"), 0);
  assert.equal(parseRetryAfterMs("-5"), null);
  assert.equal(parseRetryAfterMs("not-a-date"), null);
  assert.equal(parseRetryAfterMs(""), null);
  assert.equal(parseRetryAfterMs(null), null);
  const now = Date.parse("2026-12-28T00:00:00Z");
  assert.equal(parseRetryAfterMs("Mon, 28 Dec 2026 00:00:03 GMT", { nowMs: now }), 3000);
  assert.equal(parseRetryAfterMs("Mon, 28 Dec 2026 00:00:00 GMT", { nowMs: now + 5000 }), 0);
  assert.equal(parseRetryAfterMs("999999"), 60_000, "hard cap, never huge");
  assert.equal(parseRetryAfterMs("999999", { capMs: 5000 }), 5000);
});

test("retryBackoffMs: exponential with jitter, Retry-After floor, always within cap", () => {
  const noJitter = () => 0;
  assert.equal(retryBackoffMs({ attempt: 0, random: noJitter }), 60);
  assert.equal(retryBackoffMs({ attempt: 1, random: noJitter }), 120);
  assert.equal(retryBackoffMs({ attempt: 2, random: noJitter }), 240);
  assert.ok(retryBackoffMs({ attempt: 10, random: () => 0.999 }) <= MAX_RETRY_WAIT_MS);
  assert.equal(retryBackoffMs({ attempt: 0, retryAfterMs: 900, random: noJitter }), 900);
  assert.equal(retryBackoffMs({ attempt: 0, retryAfterMs: 60_000, random: noJitter }), MAX_RETRY_WAIT_MS);
  for (let i = 0; i < 50; i++) {
    const v = retryBackoffMs({ attempt: 3 });
    assert.ok(v >= 240 && v <= MAX_RETRY_WAIT_MS, `bounded jitter ${v}`);
  }
});

test("cascade deadline: remaining shrinks, expiry blocks new attempts only", () => {
  let now = 1000;
  const d = createCascadeDeadline({ budgetMs: 5000, now: () => now });
  assert.equal(d.expired(), false);
  assert.equal(d.remainingMs(), 5000);
  now += 4999;
  assert.equal(d.expired(), false);
  now += 1;
  assert.equal(d.expired(), true);
  assert.equal(d.remainingMs(), 0);
  assert.equal(d.snapshot().budgetMs, 5000);
});

/* ---- failure classification ---- */

test("classifyProviderFailure: safety is explicit and never failover-eligible intra-provider", () => {
  for (const input of [
    { status: 400, errorText: "content_policy_violation" },
    { status: 400, errorText: "Your request was blocked by our moderation system" },
    { status: 200, finishReason: "content_filter" },
    { status: 200, finishReason: "SAFETY" },
    { status: 403, errorText: "safety_blocked: harmful content" }
  ]) {
    const c = classifyProviderFailure(input);
    assert.equal(c.kind, "safety", JSON.stringify(input));
    assert.equal(c.safetyBlocked, true);
    assert.equal(c.intraProviderFailover, false);
    assert.equal(c.crossProviderFailover, false);
  }
  // Ordinary 400s are not safety.
  assert.notEqual(classifyProviderFailure({ status: 400, errorText: "invalid temperature" }).kind, "safety");
});

test("classifyProviderFailure: invalid model (B07), 402, auth, 429, 5xx consistency", () => {
  const invalid = classifyProviderFailure({
    status: 404, errorText: "No endpoints found for google/gemini-2.5-pro"
  });
  assert.equal(invalid.kind, "invalid_model");
  assert.equal(invalid.invalidModel, true);
  assert.equal(invalid.intraProviderFailover, true);
  assert.equal(invalid.crossProviderFailover, true);

  const pay = classifyProviderFailure({ status: 402, errorText: "insufficient credits" });
  assert.equal(pay.kind, "payment_required");
  assert.equal(pay.intraProviderFailover, false, "same account, next model cannot fix 402");
  assert.equal(pay.crossProviderFailover, true);

  for (const status of [401, 403]) {
    const auth = classifyProviderFailure({ status, errorText: "unauthorized" });
    assert.equal(auth.kind, "auth");
    assert.equal(auth.intraProviderFailover, false);
    assert.equal(auth.crossProviderFailover, true);
  }
  assert.equal(classifyProviderFailure({ status: 429 }).kind, "rate_limit");
  assert.equal(classifyProviderFailure({ status: 503 }).kind, "provider_unavailable");
  assert.equal(classifyProviderFailure({ status: 429, errorText: "quota exceeded: limit 0" }).zeroQuota, true);
});

/* ---- circuit breaker probe leak (B35) ---- */

test("circuit breaker: neutral outcome clears half-open probe without tripping or closing", () => {
  let now = 0;
  const breaker = createCircuitBreaker({ threshold: 2, cooldownMs: 1000, now: () => now });
  breaker.recordFailure("groq", { ok: false, status: 503 });
  breaker.recordFailure("groq", { ok: false, status: 503 });
  assert.equal(breaker.isOpen("groq"), true);
  now += 1001;
  assert.equal(breaker.allow("groq"), true, "probe admitted");
  assert.equal(breaker.allow("groq"), false, "single probe");
  // Probe ends safety/abort/missing-key: neutral release must free the slot.
  breaker.recordNeutral("groq");
  assert.equal(breaker.snapshot().groq.probeInFlight, false);
  assert.equal(breaker.allow("groq"), true, "next probe admitted after neutral exit");
  breaker.recordNeutral("groq");
  assert.equal(breaker.snapshot().groq.streak, 2, "neutral does not reset or grow streak");
});

/* ---- credit reconciliation state (B31/B36) ---- */

test("creditReconciliationState: no-charge is claimed only when release is proven", () => {
  assert.deepEqual(
    creditReconciliationState({ outcome: "released", released: true }),
    { state: "released", chargedCredits: 0, noChargeProven: true, reconciliationRequired: false }
  );
  const held = creditReconciliationState({ outcome: "timeout_held" });
  assert.equal(held.state, "held_unconfirmed");
  assert.equal(held.chargedCredits, null);
  assert.equal(held.noChargeProven, false);
  assert.equal(held.reconciliationRequired, true);
  const settled = creditReconciliationState({ outcome: "settled", chargedCredits: 12 });
  assert.equal(settled.state, "settled");
  assert.equal(settled.chargedCredits, 12);
  assert.equal(creditReconciliationState({ outcome: "partial_failed", released: false }).noChargeProven, false);
  assert.equal(creditReconciliationState({ outcome: "duplicate", status: "reserved" }).state, "duplicate_reserved");
});

/* ---- provider accounting observability (B06/B07) ---- */

test("attempt trace records actual model, mismatch, failure kind and retry-after", () => {
  const trace = attemptTrace({ plan: "ultra", requestId, service: "Chat" });
  const a = beginAttempt(trace, "openrouter", "google/gemini-2.5-pro", requestId, "Chat", { in: 1, out: 1 });
  finishAttempt(a, { outcome: "invalid_model", httpStatus: 404, failureKind: "invalid_model", retryAfterMs: 2000 });
  const b = beginAttempt(trace, "gemini", "gemini-4-carbon", requestId, "Chat", { in: 1, out: 1 });
  finishAttempt(b, {
    outcome: "success", httpStatus: 200, actualModel: "gemini-3.1-flash-lite",
    usage: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
  });
  const rows = traceSummary(trace).attempts;
  assert.equal(rows[0].failureKind, "invalid_model");
  assert.equal(rows[0].retryAfterMs, 2000);
  assert.equal(rows[1].actualModel, "gemini-3.1-flash-lite");
  assert.equal(rows[1].modelMismatch, true);
});

/* ---- integration: safety stops cascade, credits released once ---- */

test("Groq safety rejection does not fail over to Gemini/OpenRouter and charges 0", async () => {
  const captured = { reserves: 0, settles: 0, releases: 0 };
  const calls = [];
  const fetchMock = supabaseMock(async (url) => {
    if (!url.hostname.endsWith("supabase.co")) calls.push(url.hostname);
    if (url.hostname === "api.groq.com") {
      return Response.json(
        { error: { code: "content_policy_violation", message: "blocked by moderation" } },
        { status: 400 }
      );
    }
    return Response.json({ candidates: [{ content: { parts: [{ text: "should not run" }] }, finishReason: "STOP" }] });
  }, captured, "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb2");
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(chatReq({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant" }), env);
    const data = await res.json();
    assert.equal(res.status, 400, JSON.stringify(data));
    assert.match(data.error, /safety/i);
    assert.deepEqual(calls, ["api.groq.com"], "no cross-provider failover on safety");
    assert.equal(captured.settles, 0);
    assert.equal(captured.releases, 1);
  });
});

test("Groq 402 stops intra-provider model failover but cascades to Gemini", async () => {
  const captured = { reserves: 0, settles: 0, releases: 0 };
  const calls = [];
  const fetchMock = supabaseMock(async (url) => {
    if (!url.hostname.endsWith("supabase.co")) calls.push(url.hostname);
    if (url.hostname === "api.groq.com") {
      return Response.json({ error: { message: "insufficient balance" } }, { status: 402 });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Gemini answer" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
      });
    }
    return Response.json({}, { status: 500 });
  }, captured, "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb3");
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(chatReq({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant" }), env);
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(calls.filter(h => h === "api.groq.com").length, 1, "one Groq attempt only on 402");
    assert.equal(captured.settles, 1);
    assert.equal(data.generation_mode, "ai");
    assert.equal(data.providerUsed, undefined); assert.equal(data.provider, undefined); // final-master: provider identity stripped, mismatch flag remains
  });
});

test("long Retry-After is honoured: no intra-provider retry, cross-provider proceeds fast", async () => {
  const captured = { reserves: 0, settles: 0, releases: 0 };
  const calls = [];
  const fetchMock = supabaseMock(async (url) => {
    if (!url.hostname.endsWith("supabase.co")) calls.push(url.hostname);
    if (url.hostname === "api.groq.com") {
      return Response.json({ error: { message: "rate limited" } },
        { status: 429, headers: { "Retry-After": "30" } });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Gemini answer" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
      });
    }
    return Response.json({}, { status: 500 });
  }, captured, "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb4");
  await withFetch(fetchMock, async () => {
    const started = Date.now();
    const res = await worker.fetch(chatReq({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant" }), env);
    assert.equal(res.status, 200);
    assert.ok(Date.now() - started < 5000, "did not wait out the 30s Retry-After");
    assert.equal(calls.filter(h => h === "api.groq.com").length, 1);
  });
});

test("support deterministic reply carries generation_mode and unique requestId", async () => {
  const req = new Request("https://jevexa.test/api/support/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Who is the owner of Jevexa?" })
  });
  const res = await worker.fetch(req, env);
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.match(data.reply, /Muhammad Maaz/);
  assert.equal(data.generation_mode, "deterministic");
  assert.ok(data.requestId && data.requestId !== "support-ai");
});

test("support AI uses unique request IDs and generation_mode observability", async () => {
  const src = await read("worker.js");
  assert.ok(!src.includes('requestId: "support-ai"'), "fixed support request ID removed");
  assert.ok(src.includes("generation_mode"), "generation_mode wired");
  assert.ok(src.includes("createCascadeDeadline"), "cascade deadline wired");
  assert.ok(src.includes("recordNeutral"), "breaker neutral release wired");
  // B07: model pin unchanged (no silent downgrade), observability only.
  assert.ok(src.includes('ultra: "google/gemini-2.5-pro"'), "Ultra fallback pin unchanged pending owner decision");
});
