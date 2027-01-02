import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker, { resetProviderCircuitBreakerForTests } from "../worker.js";
import {
  classifyProviderFailure, createRetryBudget,
  parseProviderStreamError, deltaContentText
} from "../worker-reliability.mjs";
import { guestGuard, verification } from "./credit-fixtures.mjs";

// Specialist B gateway remediation (2026-12-28, evidence F3-F8/F10).
// Mock-only: no provider calls, no payment, no price/credit/model change.
// Owner-decision items (downgrade charging, Lite free-router, model
// replacement, Max/Ultra differentiation) are intentionally untouched.

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
let seq = 0;
const nextRequestId = () =>
  `00000000-0000-4000-8000-${String(0xb000 + (++seq)).padStart(12, "0")}`;
const nextUserId = () =>
  `9f6d10a8-e03a-4f6b-8aa2-${String(0xb100 + (++seq)).padStart(12, "0")}`;

const baseEnv = {
  GEMINI_API_KEY: "unit-gemini",
  GROQ_API_KEY: "unit-groq",
  OPENROUTER_API_KEY: "unit-openrouter",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

async function withFetch(fetchMock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = fetchMock;
  try { return await run(); } finally { globalThis.fetch = original; }
}

function sseResponse(chunks) {
  const body = chunks
    .map(c => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`)
    .join("") + "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  });
}

/**
 * Supabase + provider mock. `reserveHandler(body, callIndex)` may override
 * the reserve RPC; `reservationRow` is returned by the credit_reservations
 * read-back used by hold adoption.
 */
function makeMock(providerHandler, {
  plan = "lite",
  reserveHandler = null,
  reservationRow = null,
  captured = {}
} = {}) {
  captured.calls = [];
  captured.reserves = [];
  captured.settles = 0;
  captured.releases = 0;
  captured.readbacks = 0;
  const uid = nextUserId();
  const guard = guestGuard();
  return async (input, options = {}) => {
    const url = new URL(input);
    const guarded = ["token", "token-content"].includes(options.body?.get?.("response"))
      || url.pathname.endsWith("/jevexa_guest_limit")
      || url.pathname.endsWith("/jevexa_guest_limit_v2")
      || url.pathname.endsWith("/jevexa_guest_release")
      || url.pathname.endsWith("/jevexa_guest_release_v2")
      ? guard(url, options) : null;
    if (guarded) return guarded;
    if (url.hostname.endsWith("supabase.co")) {
      if (url.pathname === "/auth/v1/user") return Response.json({ id: uid });
      if (url.pathname === "/rest/v1/user_credits") {
        return Response.json([{ plan, balance: 900 }]);
      }
      if (url.pathname === "/rest/v1/credit_transactions") return Response.json([]);
      if (url.pathname === "/rest/v1/outreach_sequences") {
        if ((options.method || "GET") === "POST") {
          const row = JSON.parse(options.body);
          return Response.json([{ id: "44444444-4444-4444-8444-444444444444", ...row }], { status: 201 });
        }
        return Response.json([]);
      }
      if (url.pathname === "/rest/v1/outreach_suppressions") return Response.json([]);
      if (url.pathname === "/rest/v1/jevexa_service_pricing") {
        return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
      }
      if (url.pathname === "/rest/v1/credit_reservations") {
        captured.readbacks += 1;
        return Response.json(reservationRow ? [reservationRow] : []);
      }
      if (url.pathname === "/rest/v1/rpc/jevexa_rate_limit_check"
        || url.pathname === "/rest/v1/rpc/jevexa_feature_quota_claim"
        || url.pathname === "/rest/v1/rpc/jevexa_web_search_claim"
        || url.pathname === "/rest/v1/rpc/jevexa_web_search_release") {
        return Response.json({ allowed: true, ok: true, used: 0, count: 1, remaining: 99 });
      }
      if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
        const body = JSON.parse(options.body);
        captured.reserves.push(body);
        if (reserveHandler) {
          const override = await reserveHandler(body, captured.reserves.length);
          if (override) return override;
        }
        return Response.json({
          ok: true, duplicate: false, status: "reserved",
          reserved_credits: 100, balance: 900
        });
      }
      if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
        captured.settles += 1;
        const charged = JSON.parse(options.body).p_metadata.charged_credits;
        captured.lastSettle = JSON.parse(options.body);
        return Response.json({ ok: true, charged_credits: charged, balance: 1000 - charged });
      }
      if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
        captured.releases += 1;
        return Response.json({ ok: true, status: "released", balance: 1000 });
      }
      return Response.json({});
    }
    captured.calls.push({ host: url.hostname, url, options });
    return providerHandler(url, options, captured);
  };
}

function chatRequest(body, requestId) {
  return new Request("https://jevexa.test/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer unit-token",
      "Idempotency-Key": requestId
    },
    body: JSON.stringify(body)
  });
}

function parseSseEvents(text) {
  const events = [];
  for (const block of text.split("\n\n")) {
    const event = block.match(/^event: (.+)$/m)?.[1];
    const data = block.match(/^data: (.+)$/m)?.[1];
    if (event && data) {
      try { events.push({ event, data: JSON.parse(data) }); } catch { /* heartbeat */ }
    }
  }
  return events;
}

const geminiOk = (text = "Gemini answer") => Response.json({
  candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
  modelVersion: "gemini-3.5-flash-lite",
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
});
const groqOk = (text = "Groq answer") => Response.json({
  model: "openai/gpt-oss-120b",
  choices: [{ message: { content: text }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
});

/* ---- F5/F8 primitives ---- */

test("classifyProviderFailure: Gemini block finish reasons and blockReason are safety", () => {
  for (const finishReason of [
    "SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII",
    "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "content_filter"
  ]) {
    const c = classifyProviderFailure({ status: 200, finishReason });
    assert.equal(c.safetyBlocked, true, finishReason);
    assert.equal(c.crossProviderFailover, false, finishReason);
  }
  const blocked = classifyProviderFailure({ status: 200, blockReason: "PROHIBITED_CONTENT" });
  assert.equal(blocked.safetyBlocked, true);
  assert.equal(
    classifyProviderFailure({ status: 200, blockReason: "BLOCK_REASON_UNSPECIFIED" }).safetyBlocked,
    false);
  // Non-safety finish reasons stay non-safety.
  for (const finishReason of ["STOP", "MAX_TOKENS", "RECITATION", "length", "stop"]) {
    assert.equal(
      classifyProviderFailure({ status: 200, finishReason }).safetyBlocked,
      false, finishReason);
  }
});

test("parseProviderStreamError: SSE error chunks keep status + classification", () => {
  const rate = parseProviderStreamError({ error: { code: 429, message: "rate limited" } });
  assert.equal(rate.status, 429);
  assert.equal(rate.classification.kind, "rate_limit");
  const safety = parseProviderStreamError({
    error: { code: "content_policy_violation", message: "blocked by moderation" }
  });
  assert.equal(safety.classification.safetyBlocked, true);
  assert.equal(safety.classification.crossProviderFailover, false);
  const invalid = parseProviderStreamError({
    error: { code: 404, message: "No endpoints found for google/gemini-2.5-pro" }
  });
  assert.equal(invalid.classification.kind, "invalid_model");
  const pay = parseProviderStreamError({ error: { code: 402, message: "insufficient credits" } });
  assert.equal(pay.classification.kind, "payment_required");
  assert.equal(pay.classification.intraProviderFailover, false);
  assert.equal(parseProviderStreamError({ choices: [{ delta: { content: "hi" } }] }), null);
  assert.equal(parseProviderStreamError(null), null);
  assert.equal(parseProviderStreamError({ error: null }), null);
});

test("deltaContentText: string and parts-array delta content", () => {
  assert.equal(deltaContentText("hello"), "hello");
  assert.equal(deltaContentText([{ type: "text", text: "he" }, { text: "llo" }, { type: "image" }, { type: "reasoning", text: "secret" }]), "hello");
  assert.equal(deltaContentText(null), "");
  assert.equal(deltaContentText(42), "");
});

test("retry budget: circuit-breaker-managed flag is explicit, default off (chat manages its own)", () => {
  assert.equal(createRetryBudget(8).circuitBreakerManaged, false);
  assert.equal(createRetryBudget(8, { circuitBreakerManaged: true }).circuitBreakerManaged, true);
});

/* ---- F3 streaming actual-model capture ---- */

test("Groq stream: provider identity stripped from client payload, mismatch flagged (final-master)", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "api.groq.com") {
      return sseResponse([
        { model: "openai/gpt-oss-120b", choices: [{ delta: { content: "Hello " } }] },
        { model: "openai/gpt-oss-120b", choices: [{ delta: { content: "world" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
      ]);
    }
    return Response.json({}, { status: 500 });
  }, { captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    const done = events.find(e => e.event === "done");
    assert.ok(done, JSON.stringify(events));
    assert.equal(done.data.reply, "Hello world");
    assert.equal(done.data.actualModelUsed, undefined); assert.equal(done.data.provider, undefined);
    assert.equal(done.data.modelMismatch, true);
    assert.equal(captured.settles, 1);
  });
});

test("Gemini stream: provider identity stripped from client payload (final-master)", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "generativelanguage.googleapis.com") {
      return sseResponse([
        { modelVersion: "gemini-3.1-flash-lite",
          candidates: [{ content: { parts: [{ text: "Gemini streamed" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }
      ]);
    }
    return Response.json({}, { status: 500 });
  }, { plan: "pro", captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "pro", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    const done = events.find(e => e.event === "done");
    assert.ok(done, JSON.stringify(events));
    assert.equal(done.data.actualModelUsed, undefined); assert.equal(done.data.provider, undefined);
    assert.equal(done.data.modelMismatch, true);
  });
});

/* ---- F7 OpenRouter streaming usage + parts delta ---- */

test("OpenRouter stream: include_usage requested, parts delta read, measured usage settles", async () => {
  const requestId = nextRequestId();
  const captured = {};
  let orPayload = null;
  const mock = makeMock(async (url, options) => {
    if (url.hostname === "openrouter.ai") {
      orPayload = JSON.parse(options.body);
      return sseResponse([
        { model: "meta-llama/llama-3.1-8b-instruct",
          choices: [{ delta: { content: [{ type: "text", text: "OR " }, { type: "text", text: "answer" }] } }] },
        { model: "meta-llama/llama-3.1-8b-instruct", choices: [{ delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } }
      ]);
    }
    // Groq + Gemini stop intra-provider on 402; cascade reaches OpenRouter.
    return Response.json({ error: { message: "insufficient balance" } }, { status: 402 });
  }, { captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    const done = events.find(e => e.event === "done");
    assert.ok(done, JSON.stringify(events));
    assert.equal(done.data.reply, "OR answer");
    assert.equal(done.data.actualModelUsed, undefined); assert.equal(done.data.provider, undefined);
    assert.equal(orPayload.stream, true);
    assert.deepEqual(orPayload.stream_options, { include_usage: true });
    assert.equal(captured.settles, 1);
    assert.equal(captured.lastSettle.p_metadata.estimated, false, "measured usage, no char estimate");
    assert.equal(captured.lastSettle.p_usage_tokens, 60); // r183: system instructions free, billable = user input est. + output
  });
});

/* ---- F5 Gemini stream safety ---- */

test("Gemini stream prompt block (blockReason) does not fail over and charges 0", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "generativelanguage.googleapis.com") {
      return sseResponse([{ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }]);
    }
    return groqOk("should not run");
  }, { plan: "pro", captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "pro", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    const error = events.find(e => e.event === "error");
    assert.ok(error, JSON.stringify(events));
    assert.match(error.data.error, /safety/i);
    assert.deepEqual(captured.calls.map(c => c.host), ["generativelanguage.googleapis.com"]);
    assert.equal(captured.settles, 0);
    assert.equal(captured.releases, 1);
  });
});

test("Gemini stream partial text then PROHIBITED_CONTENT is safety-blocked, 0 charged, no failover", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "generativelanguage.googleapis.com") {
      return sseResponse([
        { candidates: [{ content: { parts: [{ text: "partial " }] } }] },
        { candidates: [{ content: { parts: [] }, finishReason: "PROHIBITED_CONTENT" }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 } }
      ]);
    }
    return groqOk("should not run");
  }, { plan: "pro", captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "pro", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    assert.ok(events.find(e => e.event === "error"), JSON.stringify(events));
    assert.equal(events.find(e => e.event === "done"), undefined);
    assert.deepEqual(captured.calls.map(c => c.host), ["generativelanguage.googleapis.com"]);
    assert.equal(captured.settles, 0);
    assert.equal(captured.releases, 1);
  });
});

/* ---- F8 SSE error chunks ---- */

test("Groq SSE safety error chunk does not fail over and charges 0", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "api.groq.com") {
      return sseResponse([
        { error: { code: "content_policy_violation", message: "blocked by moderation" } }
      ]);
    }
    return geminiOk("should not run");
  }, { captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    const error = events.find(e => e.event === "error");
    assert.ok(error, JSON.stringify(events));
    assert.match(error.data.error, /safety/i);
    assert.deepEqual(captured.calls.map(c => c.host), ["api.groq.com"]);
    assert.equal(captured.settles, 0);
    assert.equal(captured.releases, 1);
  });
});

test("Groq SSE 429 error chunk fails over to the next Groq model", async () => {
  const requestId = nextRequestId();
  const captured = {};
  let groqCalls = 0;
  const mock = makeMock(async (url) => {
    if (url.hostname === "api.groq.com") {
      groqCalls += 1;
      if (groqCalls === 1) {
        return sseResponse([{ error: { code: 429, message: "rate limited" } }]);
      }
      return sseResponse([
        { model: "openai/gpt-oss-20b", choices: [{ delta: { content: "recovered" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
      ]);
    }
    return Response.json({}, { status: 500 });
  }, { captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    const done = events.find(e => e.event === "done");
    assert.ok(done, JSON.stringify(events));
    assert.equal(done.data.reply, "recovered");
    assert.equal(groqCalls, 2);
  });
});

test("OpenRouter SSE 402 error chunk stops intra-provider retry and releases", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "openrouter.ai") {
      return sseResponse([{ error: { code: 402, message: "insufficient credits" } }]);
    }
    return Response.json({ error: { message: "insufficient balance" } }, { status: 402 });
  }, { captured });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "lite", thinkingLevel: "instant", stream: true }, requestId),
      baseEnv);
    const events = parseSseEvents(await res.text());
    assert.ok(events.find(e => e.event === "error"), JSON.stringify(events));
    assert.equal(
      captured.calls.filter(c => c.host === "openrouter.ai").length, 1,
      "402 is an account problem: no second OpenRouter model attempt");
    assert.equal(captured.settles, 0);
    assert.equal(captured.releases, 1);
  });
});

/* ---- F4 paid-tier notice not mangled ---- */

test("every server capability notice passes the frontend publicChatNotice filter unchanged", async () => {
  const [workerSrc, creditsSrc] = await Promise.all([read("worker.js"), read("credits.js")]);
  const fnStart = creditsSrc.indexOf("function publicChatNotice");
  const fnEnd = creditsSrc.indexOf("\n    }", fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, "publicChatNotice found in credits.js");
  const publicChatNotice = new Function(
    `${creditsSrc.slice(fnStart, fnEnd + 6)}; return publicChatNotice;`)();
  // Notices are pushed as literals, ternary branches and template
  // literals (r150 search/thinking disclosures): extract every string
  // inside each push(...) and substitute sample labels for ${...}.
  const notices = [];
  for (const push of workerSrc.matchAll(/capabilityNoticeParts\.push\(([\s\S]*?)\);/g)) {
    for (const lit of push[1].matchAll(/"([^"]+)"|`([^`]+)`/g)) {
      notices.push((lit[1] ?? lit[2]).replace(/\$\{[^}]+\}/g, "High"));
    }
  }
  assert.ok(notices.length >= 4, "capability notices found");
  for (const notice of notices) {
    assert.equal(publicChatNotice(notice), notice, `notice mangled: ${notice}`);
  }
  assert.ok(
    notices.some(n => /free-tier model/.test(n)),
    "paid-tier fallback notice still disclosed");
  assert.ok(!workerSrc.includes("Paid OpenRouter routing"),
    "provider name removed from the user-facing notice");
});

/* ---- F10 reserve-fallback stranded hold ---- */

const freshRow = (service, reservedCredits = 100) => ({
  status: "reserved",
  service,
  reserved_credits: reservedCredits,
  created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 600_000).toISOString()
});
// SQL duplicate responses carry the existing hold's reserved_credits.
const duplicateReserve = (reservedCredits = 100) => Response.json({
  ok: true, duplicate: true, status: "reserved",
  reserved_credits: reservedCredits, balance: 900
});
const commitThen500For = (reservedCredits = 100) => async (body, callIndex) =>
  callIndex === 1
    ? Response.json({ message: "upstream lost" }, { status: 500 })
    : duplicateReserve(reservedCredits);
const commitThen500 = commitThen500For(100);

test("chat reserve: primary commit-then-500 + fallback duplicate adopts the hold and settles", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "generativelanguage.googleapis.com") return geminiOk();
    return Response.json({}, { status: 500 });
  }, {
    plan: "pro",
    reserveHandler: commitThen500,
    reservationRow: freshRow("ai_chat_pro"),
    captured
  });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "pro", thinkingLevel: "instant" }, requestId),
      baseEnv);
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(captured.reserves.length, 2, "primary + fallback reserve");
    assert.ok(captured.readbacks >= 1, "hold read back before adoption");
    assert.equal(captured.settles, 1);
    assert.equal(captured.releases, 0);
  });
});

test("chat reserve: adopted under-held reservation still fails the under-hold guard and releases", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async () => geminiOk("should not run"), {
    plan: "pro",
    reserveHandler: commitThen500For(0.1),
    reservationRow: freshRow("ai_chat_pro", 0.1),
    captured
  });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "pro", thinkingLevel: "instant" }, requestId),
      baseEnv);
    assert.equal(res.status, 503);
    assert.equal(captured.calls.length, 0, "no provider call on an under-held adoption");
    assert.equal(captured.releases, 1, "adopted hold released, not stranded");
    assert.equal(captured.settles, 0);
  });
});

test("chat reserve: definitive primary failure + duplicate is NOT adopted (genuine duplicate 409)", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async () => geminiOk("should not run"), {
    plan: "pro",
    reserveHandler: async (body, callIndex) =>
      callIndex === 1
        ? Response.json({ message: "Service is unavailable" }, { status: 400 })
        : duplicateReserve(),
    reservationRow: freshRow("ai_chat_pro"),
    captured
  });
  await withFetch(mock, async () => {
    const res = await worker.fetch(
      chatRequest({ message: "hello, explain photosynthesis briefly", tier: "pro", thinkingLevel: "instant" }, requestId),
      baseEnv);
    // Primary definitively rolled back, so the reserved hold belongs to a
    // concurrent duplicate execution: never adopt or release it here.
    assert.notEqual(res.status, 200);
    assert.equal(captured.calls.length, 0);
    assert.equal(captured.settles, 0);
    assert.equal(captured.releases, 0, "concurrent hold untouched");
  });
});

test("content reserve: primary commit-then-500 + fallback duplicate adopts the hold", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "api.groq.com") return groqOk("Content body");
    return Response.json({}, { status: 500 });
  }, {
    reserveHandler: commitThen500For(5),
    reservationRow: freshRow("content_generation", 5),
    captured
  });
  await withFetch(mock, async () => {
    const res = await worker.fetch(new Request("https://jevexa.test/api/content", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer unit-token",
        "Idempotency-Key": requestId
      },
      body: JSON.stringify({
        topic: "A new scheduling app", type: "blog", tone: "professional",
        length: "medium", requestId
      })
    }), baseEnv);
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(captured.settles, 1);
    assert.equal(captured.releases, 0);
  });
});

test("tool reserve (social): primary commit-then-500 + fallback duplicate adopts the hold", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "api.groq.com") {
      return groqOk(JSON.stringify({
        platform: "linkedin",
        hooks: [{ text: "Launch hook", label: "Direct Hook" }],
        post_body: "Launching autonomous workflows for founders.",
        hashtags: ["#automation"],
        best_time: "Tue mornings (audience local time)",
        char_count: 45, platform_limit: 3000,
        call_to_action: "Try it today", strategy_tip: "Post weekly"
      }));
    }
    return Response.json({}, { status: 500 });
  }, {
    reserveHandler: commitThen500For(5),
    reservationRow: freshRow("social_assistant", 5),
    captured
  });
  await withFetch(mock, async () => {
    const res = await worker.fetch(new Request("https://jevexa.test/api/social/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token" },
      body: JSON.stringify({ requestId, platform: "linkedin", topic: "Launching autonomous workflows" })
    }), baseEnv);
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(captured.settles, 1);
    assert.equal(captured.releases, 0);
  });
});

test("outreach reserve: primary commit-then-500 + fallback duplicate adopts the hold", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const mock = makeMock(async (url) => {
    if (url.hostname === "api.groq.com") {
      return groqOk(JSON.stringify({
        initial: { subject: "Quick intro", alternative_subject: "Hello there", body: "Hello, a short intro." },
        followup_1: { day: "Day 3", subject: "Re: Quick intro", body: "A short follow-up." },
        followup_2: { day: "Day 7", subject: "Closing the loop", body: "Final note with easy opt-out." }
      }));
    }
    return Response.json({}, { status: 500 });
  }, {
    reserveHandler: commitThen500For(5),
    reservationRow: freshRow("email_outreach", 5),
    captured
  });
  await withFetch(mock, async () => {
    const res = await worker.fetch(new Request("https://jevexa.test/api/outreach/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer unit-token",
        "Idempotency-Key": requestId
      },
      body: JSON.stringify({
        goal: "Automate client onboarding", recipient_name: "Sara", requestId, compliance_confirmed: true
      })
    }), baseEnv);
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.equal(captured.settles, 1);
  });
});

test("reserve adoption rejects an expired hold instead of generating on it", async () => {
  const requestId = nextRequestId();
  const captured = {};
  const expired = {
    ...freshRow("content_generation", 5),
    created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
    expires_at: new Date(Date.now() - 60_000).toISOString()
  };
  const mock = makeMock(async () => groqOk("should not run"), {
    reserveHandler: commitThen500,
    reservationRow: expired,
    captured
  });
  await withFetch(mock, async () => {
    const res = await worker.fetch(new Request("https://jevexa.test/api/content", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer unit-token",
        "Idempotency-Key": requestId
      },
      body: JSON.stringify({
        topic: "A new scheduling app", type: "blog", tone: "professional",
        length: "medium", requestId
      })
    }), baseEnv);
    assert.notEqual(res.status, 200);
    assert.equal(captured.calls.length, 0, "no generation on an expired hold");
    assert.equal(captured.settles, 0);
  });
});

/* ---- F6 circuit breaker on tools/guest/support (last: breaker is
        per-isolate module state and stays open for its cooldown) ---- */

test("circuit breaker: open Groq breaker is skipped by content, support and guest cascades", async () => {
  resetProviderCircuitBreakerForTests();
  const captured = {};
  let groqCalls = 0;
  const mock = makeMock(async (url) => {
    if (url.hostname === "api.groq.com") {
      groqCalls += 1;
      // Long Retry-After stops intra-provider retry: one attempt, fast.
      return Response.json({ error: { message: "rate limited" } },
        { status: 429, headers: { "Retry-After": "30" } });
    }
    if (url.hostname === "generativelanguage.googleapis.com") return geminiOk("Gemini fallback answer");
    return Response.json({}, { status: 500 });
  }, { captured });

  const contentCall = async () => {
    const requestId = nextRequestId();
    const res = await worker.fetch(new Request("https://jevexa.test/api/content", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer unit-token",
        "Idempotency-Key": requestId
      },
      body: JSON.stringify({
        topic: "A new scheduling app", type: "blog", tone: "professional",
        length: "medium", requestId
      })
    }), baseEnv);
    assert.equal(res.status, 200, await res.clone().text().catch(() => ""));
    return res.json();
  };

  await withFetch(mock, async () => {
    // Prime: 10 consecutive Groq failures open the breaker (threshold 10).
    for (let i = 0; i < 10; i++) await contentCall();
    const primedGroqCalls = groqCalls;
    assert.equal(primedGroqCalls, 10, "one Groq attempt per priming request");

    // Tool cascade now skips Groq entirely and answers via Gemini.
    const content = await contentCall();
    assert.equal(groqCalls, primedGroqCalls, "content cascade skipped open Groq breaker");
    assert.match(content.content, /Gemini fallback/);

    // Support cascade skips Groq too.
    const supportRes = await worker.fetch(new Request("https://jevexa.test/api/support/ai", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-turnstile-response": "token",
        "CF-Connecting-IP": "192.0.2.99"
      },
      body: JSON.stringify({ message: "How do I recover a missing draft?" })
    }), { ...baseEnv, ...verification });
    const support = await supportRes.json();
    assert.equal(supportRes.status, 200, JSON.stringify(support));
    assert.equal(groqCalls, primedGroqCalls, "support cascade skipped open Groq breaker");

    // Guest content cascade skips Groq too.
    const guestRes = await worker.fetch(new Request("https://jevexa.test/api/guest/content", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-turnstile-response": "token-content",
        "CF-Connecting-IP": "192.0.2.100"
      },
      body: JSON.stringify({
        topic: "A new scheduling app", type: "blog", tone: "professional",
        length: "medium", requestId: nextRequestId()
      })
    }), { ...baseEnv, ...verification });
    const guest = await guestRes.json();
    assert.equal(guestRes.status, 200, JSON.stringify(guest));
    assert.equal(groqCalls, primedGroqCalls, "guest cascade skipped open Groq breaker");

    // Fail-open: with Groq as the only keyed provider, an open breaker
    // must not refuse the request — the attempt still runs.
    const soloEnv = { ...baseEnv };
    delete soloEnv.GEMINI_API_KEY;
    delete soloEnv.OPENROUTER_API_KEY;
    const soloId = nextRequestId();
    const soloRes = await worker.fetch(new Request("https://jevexa.test/api/content", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer unit-token",
        "Idempotency-Key": soloId
      },
      body: JSON.stringify({
        topic: "A new scheduling app", type: "blog", tone: "professional",
        length: "medium", requestId: soloId
      })
    }), soloEnv);
    assert.equal(groqCalls, primedGroqCalls + 1, "fail-open attempted the only keyed provider");
    assert.equal(soloRes.status, 429);
    resetProviderCircuitBreakerForTests();
  });
});
