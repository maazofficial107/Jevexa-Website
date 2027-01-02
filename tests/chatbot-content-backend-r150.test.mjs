import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import {
  SERVER_DEADLINES_MS,
  searchReservePlan,
  capExecutedSearchQueries,
  partialSettlementPlan,
  detectImageMimeType,
  parseGuestDeviceCookie
} from "../worker-reliability.mjs";
import { attemptTrace, beginAttempt, finishAttempt, appliedCapabilities } from "../provider-accounting.mjs";

/* ---------------- pure policy helpers ---------------- */

test("H2 search reserve plan covers worst case capped by quota headroom (boundaries)", () => {
  assert.deepEqual(searchReservePlan({ dailyLimit: 15, usedToday: 14 }),
    { allowed: true, headroom: 1, reservedQueries: 1 });
  assert.deepEqual(searchReservePlan({ dailyLimit: 15, usedToday: 15 }),
    { allowed: false, headroom: 0, reservedQueries: 0 });
  assert.deepEqual(searchReservePlan({ dailyLimit: 15, usedToday: 13 }),
    { allowed: true, headroom: 2, reservedQueries: 2 });
  assert.deepEqual(searchReservePlan({ dailyLimit: 15, usedToday: 0 }),
    { allowed: true, headroom: 15, reservedQueries: 3 });
  assert.deepEqual(searchReservePlan({ dailyLimit: 0, usedToday: 0 }),
    { allowed: false, headroom: 0, reservedQueries: 0 });
  assert.equal(searchReservePlan({ dailyLimit: 50, usedToday: 49 }).reservedQueries, 1);
  assert.equal(searchReservePlan({ dailyLimit: 150, usedToday: 200 }).allowed, false);
});

test("H2 executed search queries are capped to the reserved/quota amount before settle", () => {
  assert.equal(capExecutedSearchQueries({ executedQueries: 3, reservedQueries: 1 }), 1);
  assert.equal(capExecutedSearchQueries({ executedQueries: 3, reservedQueries: 3 }), 3);
  assert.equal(capExecutedSearchQueries({ executedQueries: 0, reservedQueries: 3 }), 0);
  assert.equal(capExecutedSearchQueries({ executedQueries: 9, reservedQueries: 3 }), 3);
});

test("H1 partial settlement plan: only delivered output, capped at reserve, nothing delivered = no settle", () => {
  const none = partialSettlementPlan({ deliveredChars: 0, tokenEvents: 0, rate: 1, reservedCredits: 10 });
  assert.equal(none.shouldSettle, false);
  const some = partialSettlementPlan({ deliveredChars: 4000, tokenEvents: 40, rate: 1, reservedCredits: 10 });
  assert.equal(some.shouldSettle, true);
  assert.equal(some.deliveredTokens, 1000);
  assert.equal(some.settleTokens, 1000);
  assert.equal(some.capped, false);
  const capped = partialSettlementPlan({ deliveredChars: 400_000, tokenEvents: 900, rate: 8, reservedCredits: 0.5 });
  assert.equal(capped.shouldSettle, true);
  assert.equal(capped.capped, true);
  // 0.5 credits at 8x buys at most 62 tokens (62/1000*8 = 0.496 -> 0.50).
  assert.ok(capped.settleTokens <= 62, `settleTokens ${capped.settleTokens} exceeds reserve cap`);
  const withSearch = partialSettlementPlan({
    deliveredChars: 4000, tokenEvents: 10, rate: 2.5, reservedCredits: 20,
    executedSearchQueries: 5, reservedSearchQueries: 1
  });
  assert.equal(withSearch.searchQueries, 1);
});

test("image magic-byte detection ignores declared type", () => {
  assert.equal(detectImageMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])), "image/png");
  assert.equal(detectImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1])), "image/jpeg");
  const webp = new Uint8Array([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")]);
  assert.equal(detectImageMimeType(webp), "image/webp");
  assert.equal(detectImageMimeType(new TextEncoder().encode("<html>not an image</html>")), null);
  assert.equal(detectImageMimeType(new Uint8Array([])), null);
});

test("guest device cookie parsing is strict", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const sig = "a".repeat(64);
  assert.deepEqual(parseGuestDeviceCookie(`other=1; jevexa_guest_device=v1.${id}.${sig}`),
    { id, signature: sig });
  assert.equal(parseGuestDeviceCookie("jevexa_guest_device=v1.not-a-uuid." + sig), null);
  assert.equal(parseGuestDeviceCookie(`jevexa_guest_device=v1.${id}.short`), null);
  assert.equal(parseGuestDeviceCookie(""), null);
  assert.equal(parseGuestDeviceCookie(null), null);
});

test("CG-M1 server deadlines are exported constants the client must exceed", () => {
  assert.equal(SERVER_DEADLINES_MS.guest, 60_000);
  assert.equal(SERVER_DEADLINES_MS.tool, 90_000);
  assert.equal(SERVER_DEADLINES_MS.content, 90_000);
  assert.equal(SERVER_DEADLINES_MS.guestContent, 60_000);
  assert.equal(SERVER_DEADLINES_MS.chat, 120_000);
});

test("CB-M8 appliedCapabilities exposes executed-but-ungrounded query count", () => {
  const trace = attemptTrace({ plan: "pro", requestId: "r", service: "ai_chat" });
  const a = beginAttempt(trace, "gemini", "m", "r", "ai_chat", null,
    { search: { requested: true, attempted: true } });
  finishAttempt(a, {
    outcome: "success",
    usage: { promptTokenCount: 10, candidatesTokenCount: 10 },
    queries: ["q one", "q two"],
    sources: []
  });
  const caps = appliedCapabilities(trace,
    { requestedThinking: "instant", authorizedThinking: "instant", searchRequested: true, searchAuthorized: true });
  assert.equal(caps.searchStatus.state, "empty");
  assert.equal(caps.searchStatus.executedQueryCount, 2);
  assert.equal(caps.searchStatus.ungroundedQueryCount, 2);
  assert.equal(caps.searchStatus.groundedQueryCount, 0);
});

/* ---------------- integration harness ---------------- */

const USER_ID = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";
const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  GEMINI_API_KEY: "gemini-test",
  GROQ_API_KEY: "groq-test"
};
const turnstileEnv = {
  TURNSTILE_ENABLED: "true", TURNSTILE_PRODUCTION_ENABLED: "true",
  TURNSTILE_SITE_KEY: "site-test", TURNSTILE_SECRET_KEY: "secret-test"
};

function harness(overrides = {}) {
  const state = {
    plan: "pro",
    searchUsedToday: 0,
    reservedCredits: 50,
    reserveBalance: 50,
    calls: [],
    turnstileAction: "chat",
    turnstileChallengeTs: new Date().toISOString(),
    guestCounts: { chat: 0, content: 0, startedAt: Date.now() },
    reservationRow: null,
    rateLimitStatus: 200,
    ...overrides
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    let body = null;
    try { body = options.body ? JSON.parse(options.body) : null; } catch { body = null; }
    state.calls.push({ url, options, body });
    if (url.hostname === "challenges.cloudflare.com") {
      return Response.json({
        success: true, action: state.turnstileAction, hostname: "jevexa.test",
        challenge_ts: state.turnstileChallengeTs
      });
    }
    if (url.pathname === "/auth/v1/user") return Response.json({ id: USER_ID });
    if (url.pathname === "/rest/v1/user_credits") {
      return Response.json([{ plan: state.plan, balance: 100 }]);
    }
    if (url.pathname === "/rest/v1/credit_transactions") {
      return Response.json(state.searchUsedToday > 0
        ? [{ id: "t1", metadata: { search_count: state.searchUsedToday, web_search: true } }] : []);
    }
    if (url.pathname.endsWith("/jevexa_rate_limit_check")) {
      if (state.rateLimitStatus !== 200) {
        return Response.json({ code: "PGRST202", message: "Could not find the function public.jevexa_rate_limit_check" }, { status: state.rateLimitStatus });
      }
      return Response.json({ allowed: true });
    }
    if (url.pathname.endsWith("/jevexa_credit_reserve")) {
      return Response.json({
        ok: true, duplicate: false, status: "reserved",
        reserved_credits: state.reservedCredits, balance: state.reserveBalance
      });
    }
    if (url.pathname.endsWith("/jevexa_credit_settle")) {
      return Response.json({
        ok: true, duplicate: false,
        charged_credits: body.p_metadata.charged_credits, balance: 90
      });
    }
    if (url.pathname.endsWith("/jevexa_credit_release")) {
      return Response.json({ ok: true, released: true, balance: 100 });
    }
    if (url.pathname.endsWith("/jevexa_web_search_claim")) {
      return Response.json({ allowed: true, used: state.searchUsedToday, claim_id: crypto.randomUUID() });
    }
    if (url.pathname.endsWith("/jevexa_web_search_release")) {
      return Response.json({ ok: true, released: true });
    }
    if (url.pathname.endsWith("/jevexa_feature_quota_claim")) {
      return Response.json({ allowed: true, used: 0, claim_id: crypto.randomUUID() });
    }
    if (url.pathname.endsWith("/jevexa_guest_limit_v2")) {
      if (state.guestV2Missing) return Response.json({ code: "PGRST202", message: "Could not find the function" }, { status: 404 });
      const tool = body.p_tool;
      if (tool !== "status") {
        if (state.guestCounts[tool] >= 3) return Response.json({ denied: true, startedAt: state.guestCounts.startedAt });
        state.guestCounts[tool] += 1;
      }
      return Response.json({ ...state.guestCounts });
    }
    if (url.pathname.endsWith("/jevexa_guest_release_v2")) {
      if (state.guestV2Missing) return Response.json({ code: "PGRST202", message: "Could not find the function" }, { status: 404 });
      if (state.guestCounts[body.p_tool] > 0) state.guestCounts[body.p_tool] -= 1;
      return Response.json({ ok: true, released: true });
    }
    if (url.pathname.endsWith("/jevexa_guest_limit")) {
      const tool = body.p_tool;
      if (tool !== "status") {
        if (state.guestCounts[tool] >= 3) return Response.json({ denied: true, startedAt: state.guestCounts.startedAt });
        state.guestCounts[tool] += 1;
      }
      return Response.json({ ...state.guestCounts });
    }
    if (url.pathname.endsWith("/jevexa_guest_release")) {
      if (state.guestCounts[body.p_tool] > 0) state.guestCounts[body.p_tool] -= 1;
      return Response.json({ ok: true, released: true });
    }
    if (url.pathname === "/rest/v1/credit_reservations") {
      return Response.json(state.reservationRow ? [state.reservationRow] : []);
    }
    if (state.provider) {
      const res = await state.provider(url, options, body);
      if (res) return res;
    }
    return Response.json({ ok: true });
  };
  return {
    state,
    restore() { globalThis.fetch = originalFetch; },
    callsTo(suffix) { return state.calls.filter(c => c.url.pathname.endsWith(suffix)); }
  };
}

function chatRequest(body, headers = {}) {
  const requestId = body.requestId || crypto.randomUUID();
  return new Request("https://jevexa.test/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json", Authorization: "Bearer test-token",
      "Idempotency-Key": requestId, ...headers
    },
    body: JSON.stringify({ requestId, message: "Hello there", tier: "lite", thinkingLevel: "instant", ...body })
  });
}

function geminiReply({ text = "Answer text.", queries = [], sources = [], finishReason = "STOP" } = {}) {
  return {
    candidates: [{
      finishReason,
      content: { parts: [{ text }] },
      ...(queries.length || sources.length ? {
        groundingMetadata: {
          webSearchQueries: queries,
          groundingChunks: sources.map(uri => ({ web: { title: "Src", uri } }))
        }
      } : {})
    }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 }
  };
}

test("H2 Pro at 14/15: reserve holds exactly 1 search and settle caps 3 grounded queries to 1", async () => {
  const h = harness({
    plan: "pro", searchUsedToday: 14,
    provider: async (url) => {
      if (url.hostname === "generativelanguage.googleapis.com") {
        return Response.json(geminiReply({
          queries: ["q1", "q2", "q3"], sources: ["https://example.com/a"]
        }));
      }
      return null;
    }
  });
  try {
    const res = await worker.fetch(chatRequest({
      tier: "pro", webSearch: true
    }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    const payload = await res.json();
    const reserve = h.callsTo("/jevexa_credit_reserve")[0];
    assert.equal(reserve.body.p_search_count, 1);
    assert.equal(reserve.body.p_extra_credits, 0);
    const settle = h.callsTo("/jevexa_credit_settle")[0];
    assert.equal(settle.body.p_metadata.search_count, 1);
    assert.equal(payload.webSearchSurcharge, 6);
  } finally { h.restore(); }
});

test("H2 Pro at 0/15: reserve holds worst-case 3 searches; 15/15 rejected before reserve", async () => {
  const h = harness({
    plan: "pro", searchUsedToday: 0,
    provider: async (url) => url.hostname === "generativelanguage.googleapis.com"
      ? Response.json(geminiReply({ queries: ["q1", "q2"], sources: ["https://example.com/a"] })) : null
  });
  try {
    const res = await worker.fetch(chatRequest({ tier: "pro", webSearch: true }),
      { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    await res.json();
    assert.equal(h.callsTo("/jevexa_credit_reserve")[0].body.p_search_count, 3);
    assert.equal(h.callsTo("/jevexa_credit_settle")[0].body.p_metadata.search_count, 2);
  } finally { h.restore(); }

  const h2 = harness({ plan: "pro", searchUsedToday: 15 });
  try {
    const res = await worker.fetch(chatRequest({ tier: "pro", webSearch: true }),
      { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 429);
    assert.equal(h2.callsTo("/jevexa_credit_reserve").length, 0);
  } finally { h2.restore(); }
});

test("CB-M8 executed-but-ungrounded search charges +6 per executed query, capped at reserve", async () => {
  const h = harness({
    plan: "pro", searchUsedToday: 14,
    provider: async (url) => url.hostname === "generativelanguage.googleapis.com"
      ? Response.json(geminiReply({ queries: ["q1", "q2", "q3"], sources: [] })) : null
  });
  try {
    const res = await worker.fetch(chatRequest({ tier: "pro", webSearch: true }),
      { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    const payload = await res.json();
    const settle = h.callsTo("/jevexa_credit_settle")[0];
    assert.equal(settle.body.p_metadata.search_count, 1);
    assert.equal(payload.webSearchSurcharge, 6);
    assert.doesNotMatch(payload.notice || "", /no search fee was charged/);
  } finally { h.restore(); }
});

test("H1 streaming disconnect after delivered tokens partial-settles instead of full release", async () => {
  const longText = "x".repeat(4000);
  const h = harness({
    plan: "free", reservedCredits: 50, reserveBalance: 50,
    provider: async (url, options) => {
      if (url.hostname === "api.groq.com") {
        const chunk = {
          choices: [{ delta: { content: longText }, finish_reason: null }]
        };
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
            // Provider hangs after emitting; client disconnect aborts it.
            options.signal?.addEventListener("abort", () => {
              try { controller.error(new DOMException("aborted", "AbortError")); } catch {}
            }, { once: true });
          }
        });
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return null;
    }
  });
  try {
    const abort = new AbortController();
    const req = new Request("https://jevexa.test/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer test-token",
        "Idempotency-Key": crypto.randomUUID(), Accept: "text/event-stream"
      },
      body: JSON.stringify({
        requestId: crypto.randomUUID(), message: "Write a lot", tier: "lite",
        thinkingLevel: "instant", stream: true
      }),
      signal: abort.signal
    });
    // Idempotency-Key must match body requestId after the r150 fix; rebuild properly.
    const body = JSON.parse(await req.clone().text());
    const req2 = new Request("https://jevexa.test/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer test-token",
        "Idempotency-Key": body.requestId, Accept: "text/event-stream"
      },
      body: JSON.stringify(body),
      signal: abort.signal
    });
    const pending = [];
    const res = await worker.fetch(req2, { ...baseEnv }, { waitUntil: p => pending.push(p) });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    let received = "";
    while (!received.includes("xxxx")) {
      const { value, done } = await reader.read();
      if (done) break;
      received += new TextDecoder().decode(value);
    }
    assert.ok(received.includes("xxxx"), "tokens were delivered before disconnect");
    abort.abort();
    await reader.cancel().catch(() => {});
    await Promise.allSettled(pending);
    // Allow pump cleanup microtasks.
    await new Promise(r => setTimeout(r, 50));
    const settles = h.callsTo("/jevexa_credit_settle");
    const releases = h.callsTo("/jevexa_credit_release");
    assert.equal(settles.length, 1, "partial delivery must settle, not release free");
    assert.equal(releases.length, 0);
    const meta = settles[0].body.p_metadata;
    assert.equal(meta.partial_settlement, true);
    assert.ok(meta.charged_credits > 0 && meta.charged_credits <= 50);
    assert.equal(settles[0].body.p_usage_tokens, 1000);
  } finally { h.restore(); }
});

test("CB-M7 non-stream provider timeout releases the reservation immediately (chat + content)", async () => {
  const timeoutProvider = async (url) => {
    if (url.hostname === "api.groq.com" || url.hostname === "generativelanguage.googleapis.com") {
      const err = new Error("timed out");
      err.name = "AbortError";
      throw err;
    }
    return null;
  };
  const h = harness({ plan: "free", provider: timeoutProvider });
  try {
    const res = await worker.fetch(chatRequest({}), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 504);
    const payload = await res.json();
    assert.match(payload.error, /released/i);
    assert.doesNotMatch(payload.error, /remains held/i);
    assert.equal(h.callsTo("/jevexa_credit_release").length, 1);
  } finally { h.restore(); }

  const h2 = harness({ plan: "free", provider: timeoutProvider });
  try {
    const requestId = crypto.randomUUID();
    const res = await worker.fetch(new Request("https://jevexa.test/api/content", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer test-token",
        "Idempotency-Key": requestId
      },
      body: JSON.stringify({
        topic: "A scheduling app", type: "blog", tone: "professional",
        length: "medium", requestId
      })
    }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 504);
    const payload = await res.json();
    assert.match(payload.error, /released/i);
    assert.equal(h2.callsTo("/jevexa_credit_release").length, 1);
  } finally { h2.restore(); }
});

test("CB-M6 missing TURNSTILE_ENABLED with production opt-in fails closed; explicit false is the kill switch", async () => {
  const provider = async (url) => url.hostname === "api.groq.com"
    ? Response.json({ choices: [{ message: { content: "Hi." } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
    : null;
  // Missing flag + eligible production: verification is required, no token -> 403, no reserve.
  const h = harness({ plan: "free", provider });
  try {
    const env = { ...baseEnv, TURNSTILE_PRODUCTION_ENABLED: "true",
      TURNSTILE_SITE_KEY: "site-test", TURNSTILE_SECRET_KEY: "secret-test" };
    const res = await worker.fetch(chatRequest({}), env, { waitUntil() {} });
    assert.equal(res.status, 403);
    assert.equal(h.callsTo("/jevexa_credit_reserve").length, 0);
  } finally { h.restore(); }
  // Typo flag value also fails closed.
  const hTypo = harness({ plan: "free", provider });
  try {
    const env = { ...baseEnv, TURNSTILE_PRODUCTION_ENABLED: "true", TURNSTILE_ENABLED: "yes",
      TURNSTILE_SITE_KEY: "site-test", TURNSTILE_SECRET_KEY: "secret-test" };
    const res = await worker.fetch(chatRequest({}), env, { waitUntil() {} });
    assert.equal(res.status, 403);
  } finally { hTypo.restore(); }
  // Explicit documented kill switch: TURNSTILE_ENABLED=false.
  const hOff = harness({ plan: "free", provider });
  try {
    const env = { ...baseEnv, TURNSTILE_PRODUCTION_ENABLED: "true", TURNSTILE_ENABLED: "false",
      TURNSTILE_SITE_KEY: "site-test", TURNSTILE_SECRET_KEY: "secret-test" };
    const res = await worker.fetch(chatRequest({}), env, { waitUntil() {} });
    assert.equal(res.status, 200);
    await res.json();
  } finally { hOff.restore(); }
});

test("Turnstile token is bound to its action and freshness (chat token cannot serve content, stale rejected)", async () => {
  const provider = async (url) => url.hostname === "api.groq.com"
    ? Response.json({ choices: [{ message: { content: "Hi." } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
    : null;
  // Guest content with a chat-action token: rejected, no try claimed.
  const h = harness({ provider, turnstileAction: "chat" });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/guest/content", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
      body: JSON.stringify({
        topic: "A topic", type: "blog", tone: "professional", length: "long",
        requestId: crypto.randomUUID(), turnstileToken: "token"
      })
    }), { ...baseEnv, ...turnstileEnv }, { waitUntil() {} });
    assert.equal(res.status, 403);
    assert.equal(h.state.guestCounts.content, 0);
  } finally { h.restore(); }
  // Stale challenge_ts on signed-in chat: rejected before reserve.
  const h2 = harness({
    plan: "free", provider,
    turnstileChallengeTs: new Date(Date.now() - 10 * 60_000).toISOString()
  });
  try {
    const res = await worker.fetch(chatRequest({ turnstileToken: "token" }),
      { ...baseEnv, ...turnstileEnv }, { waitUntil() {} });
    assert.equal(res.status, 403);
    assert.equal(h2.callsTo("/jevexa_credit_reserve").length, 0);
  } finally { h2.restore(); }
});

test("quote endpoint does not quote web search to Free/Lite", async () => {
  for (const plan of ["free", "lite"]) {
    const h = harness({ plan });
    try {
      const res = await worker.fetch(new Request("https://jevexa.test/api/credits/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
        body: JSON.stringify({
          message: "Search this", tier: plan === "lite" ? "pro" : "lite",
          thinkingLevel: "instant", webSearch: true
        })
      }), { ...baseEnv }, { waitUntil() {} });
      // Lite quoting a Pro tier is tier-gated anyway; use lite tier for the search check.
      assert.ok([403].includes(res.status), `${plan} quote status ${res.status}`);
      const payload = await res.json();
      assert.notEqual(payload.webSearchSurcharge, 6);
    } finally { h.restore(); }
  }
  const h = harness({ plan: "lite" });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/credits/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({ message: "Search this", tier: "lite", thinkingLevel: "instant", webSearch: true })
    }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "web_search_tier_required");
  } finally { h.restore(); }
});

test("Idempotency-Key / body requestId mismatch is rejected, never silently overridden (chat)", async () => {
  const h = harness({ plan: "free" });
  try {
    const bodyId = crypto.randomUUID();
    const res = await worker.fetch(new Request("https://jevexa.test/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer test-token",
        "Idempotency-Key": crypto.randomUUID()
      },
      body: JSON.stringify({ requestId: bodyId, message: "Hello", tier: "lite", thinkingLevel: "instant" })
    }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 400);
    assert.equal(h.callsTo("/jevexa_credit_reserve").length, 0);
  } finally { h.restore(); }
});

test("guest responses do not leak provider/model and disclose truncation + caps + device cookie", async () => {
  const provider = async (url) => {
    if (url.hostname === "api.groq.com") {
      return Response.json({
        choices: [{ message: { content: "Guest content." }, finish_reason: "length" }],
        usage: { prompt_tokens: 10, completion_tokens: 750, total_tokens: 760 }
      });
    }
    return null;
  };
  const h = harness({ provider, turnstileAction: "content" });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/guest/content", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.11" },
      body: JSON.stringify({
        topic: "A topic", type: "blog", tone: "professional", length: "long",
        requestId: crypto.randomUUID(), turnstileToken: "token"
      })
    }), { ...baseEnv, ...turnstileEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.providerUsed, undefined);
    assert.equal(payload.provider, undefined);
    assert.equal(payload.actualModelUsed, undefined);
    assert.equal(payload.model, undefined);
    assert.equal(payload.truncated, true);
    assert.equal(payload.maxOutputTokens, 750);
    assert.equal(payload.guestOutputTokenCap, 750);
    assert.equal(payload.requestedMaxOutputTokens, 1200);
    assert.equal(payload.serverDeadlineMs, 60_000);
    const cookie = res.headers.get("set-cookie") || "";
    assert.match(cookie, /jevexa_guest_device=v1\./);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    // Claim used the v2 device+IP RPC.
    const claim = h.callsTo("/jevexa_guest_limit_v2")[0];
    assert.ok(claim, "expected v2 guest claim");
    assert.match(claim.body.p_device_hash, /^[0-9a-f]{64}$/);
    assert.match(claim.body.p_ip_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(claim.body.p_device_hash, claim.body.p_ip_hash);
  } finally { h.restore(); }
});

test("guest claim falls back to IP-only RPC when v2 migration is not applied (safe without it)", async () => {
  const provider = async (url) => url.hostname === "api.groq.com"
    ? Response.json({ choices: [{ message: { content: "Guest content." }, finish_reason: "stop" }] })
    : null;
  const h = harness({ provider, turnstileAction: "content", guestV2Missing: true });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/guest/content", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.12" },
      body: JSON.stringify({
        topic: "A topic", type: "blog", tone: "professional", length: "short",
        requestId: crypto.randomUUID(), turnstileToken: "token"
      })
    }), { ...baseEnv, ...turnstileEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    await res.json();
    assert.ok(h.callsTo("/jevexa_guest_limit").length >= 1);
  } finally { h.restore(); }
});

test("signed-in content works OpenRouter-only and surfaces truncated + cap + deadline", async () => {
  const provider = async (url) => {
    if (url.hostname === "openrouter.ai") {
      return Response.json({
        choices: [{ message: { content: "Content here." }, finish_reason: "length" }],
        usage: { prompt_tokens: 20, completion_tokens: 1200, total_tokens: 1220 }
      });
    }
    return null;
  };
  const h = harness({ plan: "free", provider });
  try {
    const requestId = crypto.randomUUID();
    const env = { ...baseEnv, OPENROUTER_API_KEY: "or-test" };
    delete env.GEMINI_API_KEY;
    delete env.GROQ_API_KEY;
    const res = await worker.fetch(new Request("https://jevexa.test/api/content", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer test-token",
        "Idempotency-Key": requestId
      },
      body: JSON.stringify({
        topic: "A topic", type: "blog", tone: "professional", length: "long", requestId
      })
    }), env, { waitUntil() {} });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.truncated, true);
    assert.equal(payload.maxOutputTokens, 1200);
    assert.equal(payload.serverDeadlineMs, 90_000);
  } finally { h.restore(); }
});

test("/api/credits/release actually releases, idempotent and owner-scoped; settled cannot release", async () => {
  const requestId = crypto.randomUUID();
  const h = harness({ reservationRow: { status: "reserved", charged_credits: null, created_at: new Date(Date.now() - 11 * 60_000).toISOString() } });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/credits/release", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({ requestId })
    }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.released, true);
    assert.equal(payload.status, "released");
    assert.equal(h.callsTo("/jevexa_credit_release").length, 1);
    assert.equal(h.callsTo("/jevexa_credit_release")[0].body.p_user_id, USER_ID);
  } finally { h.restore(); }

  const h2 = harness({ reservationRow: { status: "settled", charged_credits: 1.5 } });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/credits/release", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({ requestId })
    }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).released, false);
    assert.equal(h2.callsTo("/jevexa_credit_release").length, 0);
  } finally { h2.restore(); }

  const h3 = harness({ reservationRow: { status: "released", charged_credits: null } });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/credits/release", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({ requestId })
    }), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).released, true);
  } finally { h3.restore(); }
});

test("chat/content rate-limit buckets fail closed when the limiter RPC is missing (404)", async () => {
  const h = harness({ plan: "free", rateLimitStatus: 404 });
  try {
    const res = await worker.fetch(chatRequest({}), { ...baseEnv }, { waitUntil() {} });
    assert.equal(res.status, 429);
    assert.equal(h.callsTo("/jevexa_credit_reserve").length, 0);
  } finally { h.restore(); }
});
