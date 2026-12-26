import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";
import {
  createRetryBudget, createCircuitBreaker, createSseHeartbeat,
  createTelemetrySequencer, createInFlightGuard, detectTelemetryGaps,
  partialGenerationAccounting, shouldReleaseSearchClaim,
  isMissingRpcResponse, SSE_HEARTBEAT_FRAME
} from "../worker-reliability.mjs";
import { parseAttemptLogExport } from "../provider-accounting.mjs";
import { withChatMedia, CHAT_MEDIA_TIMEOUTS } from "../chat-media.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const requestId = "00000000-0000-4000-8000-000000000777";
const claimId = "11111111-1111-4111-8111-111111111111";
const userId = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";
const baseEnv = {
  GEMINI_API_KEY: "gemini-test",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "unit-test",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function makeChatReq(body) {
  return new Request("https://jevexa.test/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer token",
      "Idempotency-Key": requestId
    },
    body: JSON.stringify(body)
  });
}

/* ---------- unit: retry budget / circuit breaker ---------- */

test("retry budget caps total attempts across providers and reports usage", () => {
  const budget = createRetryBudget(3);
  assert.equal(budget.consume("gemini"), true);
  assert.equal(budget.consume("gemini"), true);
  assert.equal(budget.consume("groq"), true);
  assert.equal(budget.consume("openrouter"), false);
  assert.equal(budget.exhausted, true);
  assert.deepEqual(budget.snapshot(), {
    max: 3, used: 3, remaining: 0, byProvider: { gemini: 2, groq: 1 }
  });
});

test("circuit breaker opens on consecutive provider failures, half-opens one probe, success closes", () => {
  let now = 1_000;
  const breaker = createCircuitBreaker({ threshold: 3, cooldownMs: 20_000, now: () => now });
  // Client aborts / 4xx never trip it.
  breaker.recordFailure("gemini", { ok: false, aborted: true, status: 499 });
  breaker.recordFailure("gemini", { ok: false, status: 400 });
  assert.equal(breaker.isOpen("gemini"), false);
  breaker.recordFailure("gemini", { ok: false, status: 429 });
  breaker.recordFailure("gemini", { ok: false, timedOut: true, status: 504 });
  assert.equal(breaker.allow("gemini"), true);
  breaker.recordFailure("gemini", { ok: false, status: 503 });
  assert.equal(breaker.isOpen("gemini"), true);
  assert.equal(breaker.allow("gemini"), false);
  assert.equal(breaker.allow("groq"), true);
  now += 20_001;
  assert.equal(breaker.allow("gemini"), true, "half-open probe allowed");
  assert.equal(breaker.allow("gemini"), false, "only one probe at a time");
  breaker.recordSuccess("gemini");
  assert.equal(breaker.isOpen("gemini"), false);
  assert.equal(breaker.allow("gemini"), true);
});

/* ---------- unit: SSE heartbeat ---------- */

test("SSE heartbeat writes comment frames and reports disconnect once on write failure", async () => {
  const frames = [];
  let disconnects = 0;
  let tick = null;
  const heartbeat = createSseHeartbeat({
    write: async (frame) => { frames.push(frame); },
    intervalMs: 15_000,
    onDisconnect: () => { disconnects += 1; },
    setIntervalFn: (fn) => { tick = fn; return 1; },
    clearIntervalFn: () => {}
  });
  heartbeat.start();
  tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(frames, [SSE_HEARTBEAT_FRAME]);
  assert.equal(SSE_HEARTBEAT_FRAME, ": heartbeat\n\n");
  heartbeat.stop();
  assert.equal(disconnects, 0);

  const failing = createSseHeartbeat({
    write: async () => { throw new Error("client gone"); },
    onDisconnect: () => { disconnects += 1; },
    setIntervalFn: (fn) => { tick = fn; return 2; },
    clearIntervalFn: () => {}
  });
  failing.start();
  await failing.beatNow();
  assert.equal(disconnects, 1);
  assert.equal(failing.running, false);
});

/* ---------- unit: telemetry loss detection ---------- */

test("telemetry sequencer stamps monotonic seq + counters; gaps prove loss", () => {
  const seq = createTelemetrySequencer("iso-test");
  const a = seq.stamp("provider_attempt");
  const b = seq.stamp("provider_cost");
  assert.equal(a.telemetrySeq, 1);
  assert.equal(b.telemetrySeq, 2);
  assert.deepEqual(b.telemetryCounts, { provider_attempt: 1, provider_cost: 1 });
  seq.recordDropped("provider_attempt");
  assert.equal(seq.snapshot().dropped, 1);

  const complete = detectTelemetryGaps([
    { telemetrySeq: 1, telemetryIsolate: "i1" },
    { telemetrySeq: 2, telemetryIsolate: "i1" },
    { type: "legacy" }
  ]);
  assert.equal(complete.lossDetected, false);
  assert.equal(complete.unstampedEvents, 1);

  const lossy = detectTelemetryGaps([
    { telemetrySeq: 1, telemetryIsolate: "i1" },
    { telemetrySeq: 4, telemetryIsolate: "i1" },
    { telemetrySeq: 1, telemetryIsolate: "i2" }
  ]);
  assert.equal(lossy.lossDetected, true);
  assert.equal(lossy.missingSequences, 2);
});

test("parseAttemptLogExport surfaces telemetryLoss across all event types", () => {
  const text = [
    JSON.stringify({ type: "provider_attempt", attemptId: "a1", telemetrySeq: 1, telemetryIsolate: "i1" }),
    JSON.stringify({ type: "provider_cost", telemetrySeq: 3, telemetryIsolate: "i1" })
  ].join("\n");
  const parsed = parseAttemptLogExport(text);
  assert.equal(parsed.attemptCount, 1);
  assert.equal(parsed.telemetryLoss.lossDetected, true);
  assert.equal(parsed.telemetryLoss.missingSequences, 1);
});

/* ---------- unit: partial accounting / claim release decision ---------- */

test("partial accounting records estimate but charges 0 and flags billing approval", () => {
  const accounting = partialGenerationAccounting({
    emittedChars: 400, tokenEvents: 12,
    estimatedPartialCredits: 1.25, providerCostUsd: 0.004,
    outcome: "disconnected"
  });
  assert.equal(accounting.partialGeneration, true);
  assert.equal(accounting.estimatedEmittedTokens, 100);
  assert.equal(accounting.chargedCredits, 0);
  assert.equal(accounting.reservationReleased, true);
  assert.equal(accounting.billingChangeRequiresApproval, true);
});

test("search claim release only for exact claim on non-grounded outcomes", () => {
  assert.equal(shouldReleaseSearchClaim({ claimId, outcome: "failed" }), true);
  assert.equal(shouldReleaseSearchClaim({ claimId, outcome: "degraded_success" }), true);
  assert.equal(shouldReleaseSearchClaim({ claimId, outcome: "disconnected" }), true);
  assert.equal(shouldReleaseSearchClaim({ claimId, outcome: "failed", searchGrounded: true }), false);
  assert.equal(shouldReleaseSearchClaim({ claimId: null, outcome: "failed" }), false);
  assert.equal(shouldReleaseSearchClaim({ claimId, outcome: "ok" }), false);
  assert.equal(isMissingRpcResponse(404, {}), true);
  assert.equal(isMissingRpcResponse(400, { code: "PGRST202" }), true);
  assert.equal(isMissingRpcResponse(500, { message: "boom" }), false);
});

test("in-flight guard suppresses concurrent duplicate and expires", () => {
  let now = 0;
  const guard = createInFlightGuard({ ttlMs: 1000, now: () => now });
  const release = guard.acquire("guest-chat:x");
  assert.ok(release);
  assert.equal(guard.acquire("guest-chat:x"), null);
  release();
  assert.ok(guard.acquire("guest-chat:x"));
  now += 2000;
  assert.ok(guard.acquire("guest-chat:x"), "expired entry must not block retry");
});

/* ---------- migration #27 shape ---------- */

test("migration #27 release RPC is exact-claim, settled-guarded, service_role only", async () => {
  const sql = await read("supabase/migrations/20261224000600_web_search_claim_release.sql");
  assert.match(sql, /create or replace function public\.jevexa_web_search_release\(/);
  assert.match(sql, /p_claim_id uuid/);
  assert.match(sql, /t\.request_id = p_request_id/);
  assert.match(sql, /search_already_settled/);
  assert.match(sql, /grant execute on function public\.jevexa_web_search_release\(uuid, uuid, timestamptz, uuid\)\s+to service_role/);
  assert.match(sql, /'20261224000600'/);
  assert.match(sql, /20261224000500/);
  assert.doesNotMatch(sql, /update public\.user_credits|insert into public\.credit_transactions/);
});

/* ---------- stored-media transfer timeout ---------- */

test("stored-media Gemini upload deadline is a 504 timeout, not a client abort", async () => {
  assert.ok(CHAT_MEDIA_TIMEOUTS.uploadMs >= 60_000);
  const fileId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const bucket = {
    head: async () => ({
      size: bytes.byteLength,
      customMetadata: {
        userId, fileId, requestId,
        createdAt: new Date().toISOString(),
        mimeType: "image/png", sizeBytes: String(bytes.byteLength)
      }
    }),
    get: async () => ({ size: bytes.byteLength, body: bytes })
  };
  const hangingFetch = (url, options = {}) => new Promise((resolve, reject) => {
    options.signal?.addEventListener("abort", () => {
      const err = new Error("aborted");
      err.name = "AbortError";
      reject(err);
    }, { once: true });
  });
  await assert.rejects(
    withChatMedia(
      [{ fileId, objectKey: `users/${userId}/image/${fileId}.png`, mimeType: "image/png", sizeBytes: bytes.byteLength }],
      bucket, "gemini-test", null,
      async () => { throw new Error("generate must not run"); },
      { userId, requestId, plan: "pro", fetch: hangingFetch, timeouts: { startMs: 20 } }
    ),
    (err) => err.code === "provider_upload_timeout" && err.status === 504
  );
});

/* ---------- integration: web-search claim release (mocked) ---------- */

function proSearchFetch(geminiHandler, { releaseStatus = 200 } = {}) {
  const captured = { releases: [], settleMetadata: null, creditReleases: 0 };
  const fetchMock = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json([]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 3490 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_web_search_claim") {
      return Response.json({ allowed: true, used: 0, limit: 15, claim_id: claimId });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_web_search_release") {
      captured.releases.push(JSON.parse(options.body));
      if (releaseStatus !== 200) {
        return Response.json({ code: "PGRST202", message: "Could not find the function" },
          { status: releaseStatus });
      }
      return Response.json({ ok: true, released: true, reason: "released" });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      captured.settleMetadata = JSON.parse(options.body).p_metadata;
      const charged = captured.settleMetadata.charged_credits;
      return Response.json({ ok: true, charged_credits: charged, balance: 3500 - charged });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      captured.creditReleases += 1;
      return Response.json({ ok: true, balance: 3500 });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return geminiHandler(JSON.parse(options.body));
    }
    return Response.json({}, { status: 200 });
  };
  return { fetchMock, captured };
}

async function withFetch(fetchMock, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchMock;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const searchBody = { message: "Search news", tier: "pro", thinkingLevel: "low", webSearch: true };

test("degraded (non-grounded) search success releases the daily claim, charge unchanged", async () => {
  const { fetchMock, captured } = proSearchFetch(() => Response.json({
    candidates: [{
      groundingMetadata: { webSearchQueries: ["query"] },
      content: { parts: [{ text: "Answer" }] }, finishReason: "STOP"
    }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 300, totalTokenCount: 500 }
  }));
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(makeChatReq(searchBody), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.webSearchSurcharge, 0);
    assert.equal(data.searchClaimReleased, true);
    assert.equal(captured.releases.length, 1);
    assert.equal(captured.releases[0].p_claim_id, claimId);
    assert.equal(captured.releases[0].p_request_id, requestId);
    assert.equal(captured.releases[0].p_user_id, userId);
  });
});

test("grounded search success does NOT release the claim", async () => {
  const { fetchMock, captured } = proSearchFetch(() => Response.json({
    candidates: [{
      groundingMetadata: {
        webSearchQueries: ["query"],
        groundingChunks: [{ web: { uri: "https://example.com/live", title: "Live" } }]
      },
      content: { parts: [{ text: "Answer" }] }, finishReason: "STOP"
    }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 300, totalTokenCount: 500 }
  }));
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(makeChatReq(searchBody), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.webSearchSurcharge, 2);
    assert.equal(captured.releases.length, 0);
  });
});

test("provider failure releases reservation AND search claim; missing release RPC is backward-compatible", async () => {
  for (const releaseStatus of [200, 404]) {
    const { fetchMock, captured } = proSearchFetch(
      () => Response.json({ error: { message: "model unavailable" } }, { status: 503 }),
      { releaseStatus }
    );
    await withFetch(fetchMock, async () => {
      const res = await worker.fetch(makeChatReq(searchBody), baseEnv);
      assert.ok(res.status >= 400, `status ${res.status}`);
      assert.equal(captured.releases.length, 1, "release attempted exactly once");
      assert.equal(captured.creditReleases, 1, "reservation still released");
    });
  }
});

/* ---------- static wiring ---------- */

test("worker wires heartbeat/disconnect/budget/breaker/telemetry into chat + guest streams", async () => {
  const workerSrc = await read("worker.js");
  for (const needle of [
    "createSseHeartbeat", "createRetryBudget", "createCircuitBreaker",
    "createTelemetrySequencer", "guestInFlightGuard",
    "jevexa_web_search_release", "partial_generation",
    "retry_budget_used",
    "provider_circuit_open", "duplicate_request"
  ]) {
    assert.ok(workerSrc.includes(needle), `worker.js must reference ${needle}`);
  }
  const reliabilitySrc = await read("worker-reliability.mjs");
  assert.ok(reliabilitySrc.includes("billingChangeRequiresApproval"));
  const pkg = JSON.parse(await read("package.json"));
  assert.ok(pkg.scripts.check.includes("node --check worker-reliability.mjs"));
});
