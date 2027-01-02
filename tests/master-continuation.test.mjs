import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";
import {
  normalizeUsage,
  marginAlert,
  rejectedOption,
  BINDING_USD_PER_CREDIT
} from "../provider-accounting.mjs";
import { generationRange } from "../credit-policy.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const requestId = "00000000-0000-4000-8000-000000000123";
const userId = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";
const baseEnv = {
  GEMINI_API_KEY: "unit-test-gemini-key",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function makeChatReq(body) {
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

// Pro-plan chat mock: auth, plan, pricing, reserve/settle RPCs; the Gemini
// handler is supplied per test. Returns captured settle metadata.
function proChatFetch(geminiHandler, { settleError = null, reserveError = null } = {}) {
  const captured = { settleMetadata: null, geminiPayloads: [] };
  const fetchMock = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json([]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 3, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      if (reserveError) return Response.json({ ok: false, error: reserveError });
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 3490 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      captured.settleMetadata = JSON.parse(options.body).p_metadata;
      if (settleError) return Response.json({ ok: false, error: settleError });
      const charged = captured.settleMetadata.charged_credits;
      return Response.json({ ok: true, charged_credits: charged, balance: 3500 - charged });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      return Response.json({ ok: true, balance: 3500 });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      const payload = JSON.parse(options.body);
      captured.geminiPayloads.push(payload);
      return geminiHandler(payload, captured.geminiPayloads.length);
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

const geminiReply = (groundingMetadata) => Response.json({
  candidates: [{
    ...(groundingMetadata ? { groundingMetadata } : {}),
    content: { parts: [{ text: "Answer" }] },
    finishReason: "STOP"
  }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 300, totalTokenCount: 500 }
});

/* ---------- unit: provider accounting helpers ---------- */

test("normalizeUsage: Gemini adds thoughts, OpenAI-compatible does not double-count reasoning", () => {
  const gemini = normalizeUsage("gemini", { promptTokens: 100, completionTokens: 100, thinkingTokens: 300 });
  assert.equal(gemini.outputTokens, 400);
  const groq = normalizeUsage("groq", { promptTokens: 100, completionTokens: 400, thinkingTokens: 300, reasoningIncluded: true });
  assert.equal(groq.outputTokens, 400);
});

test("BINDING_USD_PER_CREDIT derives from Ultra annual truth; marginAlert is a 40% ceiling, null when unknown", () => {
  assert.ok(Math.abs(BINDING_USD_PER_CREDIT - 470 / 180000) < 1e-12);
  assert.equal(marginAlert(null, 100), null);
  assert.equal(marginAlert(0.01, 100), false);
  assert.equal(marginAlert(1, 100), true);
});

test("rejectedOption requires option-specific rejection semantics", () => {
  assert.equal(rejectedOption({ error: { message: "Invalid thinkingConfig: thinkingLevel not supported" } }, "thinking"), true);
  assert.equal(rejectedOption({ error: { message: "googleSearch tool is not supported for this model" } }, "search"), true);
  assert.equal(rejectedOption({ error: { message: "Invalid value at contents[0].parts[0].text" } }, "thinking"), false);
  assert.equal(rejectedOption({ error: { message: "Invalid argument" } }, "search"), false);
});

test("generationRange: Pro 1000 input tokens => input 2.5 and range includes full 5.0", () => {
  const range = generationRange({ tier: "pro", thinkingLevel: "low", inputTokens: 1000 });
  assert.equal(range.inputCredits, 2.5);
  assert.ok(range.low <= 5 && range.high >= 5, `range ${range.low}-${range.high} must include 5`);
});

/* ---------- static wiring ---------- */

test("worker wires provider-accounting, chat-media and generationRange; strips only on rejectedOption", async () => {
  const workerSrc = await read("worker.js");
  for (const name of ["normalizeUsage", "attemptTrace", "beginAttempt", "finishAttempt",
    "traceSummary", "appliedCapabilities", "rejectedOption", "marginAlert", "BINDING_USD_PER_CREDIT",
    "withChatMedia", "checkedUpload", "chatBatchBytes", "planFileLimit", "planFileCount",
    "planMediaLimits", "ChatMediaError", "isChatMediaError", "generationRange"]) {
    assert.ok(workerSrc.includes(name), `worker.js must reference ${name}`);
  }
  assert.ok((workerSrc.match(/rejectedOption\(data, "thinking"\)/g) || []).length >= 3,
    "Gemini/Groq/OpenRouter thinking strips must all gate on rejectedOption");
  assert.ok(workerSrc.includes('rejectedOption(data, "search")'));
  assert.ok(workerSrc.includes("provider_attempt"), "attempt events must be emitted");
  assert.ok(/double-aggregat/.test(workerSrc), "legacy provider_cost double-aggregation warning must be documented");
});

test("stored media cascade is Gemini-only with no Groq/OpenRouter/text-only fallback", async () => {
  const workerSrc = await read("worker.js");
  const start = workerSrc.indexOf("runStoredMediaCascade =");
  assert.ok(start > 0);
  const slice = workerSrc.slice(start, start + 4000);
  assert.match(slice, /withChatMedia\(\s*storedAttachments,\s*env\.FILES_BUCKET/);
  assert.ok(!slice.includes("executeGroqWithFallback"));
  assert.ok(!slice.includes("executeOpenRouterWithFallback"));
  assert.ok(slice.includes("chat_media_error"));
});

test("quota mapping, quote fields, files endpoint and credits client wiring", async () => {
  const workerSrc = await read("worker.js");
  assert.ok(workerSrc.includes("function searchQuotaError(requestId, released)"));
  assert.ok(workerSrc.includes("searchQuotaError(requestId, true)"), "settle quota => released true");
  assert.ok(workerSrc.includes("searchQuotaError(requestId, false)"), "reservation quota => released false");
  assert.ok(workerSrc.includes("00:00 UTC"));
  for (const field of ["inputOnlyCredits", "estimatedRange", "outputTokens",
    "reasoningAllowance", "reservedCredits", "estimateDisclaimer",
    "estimatedCredits", "estimatedTypicalCredits"]) {
    assert.ok(workerSrc.includes(field), `quote must include ${field}`);
  }

  const filesSrc = await read("files-storage.mjs");
  assert.ok(filesSrc.includes('"/api/files/chat"'));
  assert.ok(filesSrc.includes('sourceTool: "ai_chat"'));
  assert.ok(filesSrc.includes("checkedUpload"));

  const creditsSrc = await read("credits.js");
  assert.ok(creditsSrc.includes("/api/files/chat"));
  assert.ok(creditsSrc.includes("INLINE_SAFE_BYTES = 8 * 1024 * 1024"));
  assert.ok(creditsSrc.includes("cleanupStoredChatUploads"));
  const quotaIdx = creditsSrc.indexOf("error.payload?.code === 'web_search_daily_limit'");
  const heldIdx = creditsSrc.indexOf("error.payload.released === false");
  assert.ok(quotaIdx > 0 && heldIdx > quotaIdx,
    "quota branch must precede the uncertain-reservation branch");
  assert.ok(!creditsSrc.includes("payload?.thinkingLevel || preferences.thinkingLevel"),
    "guest meta must not invent a thinking label");
});

test("asset version r65 everywhere in source/tests; package check covers new modules; pricing truth", async () => {
  const buildSrc = await read("scripts/build-assets.mjs");
  assert.ok(buildSrc.includes('ASSET_VERSION = "r181-20270102"'));
  const pkg = JSON.parse(await read("package.json"));
  assert.ok(pkg.scripts.check.includes("node --check provider-accounting.mjs"));
  assert.ok(pkg.scripts.check.includes("node --check chat-media.mjs"));
  const pricing = await read("pricing.html");
  assert.ok(pricing.includes("processing up to 50 MB"));
  assert.ok(pricing.includes("storage-backed upload"));
  assert.ok(pricing.includes("~24 MB raw per message"));
});

/* ---------- behavioural: search grounding charge ---------- */

test("grounded search (queries + sources) charges the +6 surcharge", async () => {
  const { fetchMock, captured } = proChatFetch(() => geminiReply({
    webSearchQueries: ["query"],
    groundingChunks: [{ web: { uri: "https://example.com/live", title: "Live" } }]
  }));
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(
      makeChatReq({ message: "Search news", tier: "pro", thinkingLevel: "low", webSearch: true }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.webSearchSurcharge, 6);
    assert.equal(data.creditsCharged, 7.25);
    assert.equal(data.searchStatus.state, "grounded");
    assert.equal(captured.settleMetadata.search_grounded, true);
  });
});

test("ungrounded executed search charges +6 per query and degrades honestly (r150 CB-M8)", async () => {
  const { fetchMock, captured } = proChatFetch(() => geminiReply({ webSearchQueries: ["query"] }));
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(
      makeChatReq({ message: "Search news", tier: "pro", thinkingLevel: "low", webSearch: true }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.webSearchSurcharge, 6);
    assert.equal(data.creditsCharged, 7.25);
    assert.notEqual(data.searchStatus.state, "grounded");
    assert.ok(data.degradedCapabilities.includes("web_search"));
    assert.match(data.notice, /may be outdated/);
    assert.match(data.notice, /search fee was charged per executed query/);
    assert.equal(captured.settleMetadata.search_grounded, false);
  });
});

/* ---------- behavioural: reasoning strip gating ---------- */

test("thinking-specific 400 strips reasoning, retries, and reports degraded thinking", async () => {
  const { fetchMock } = proChatFetch((payload) => {
    if (payload.generationConfig?.thinkingConfig) {
      return Response.json(
        { error: { message: "Invalid thinkingConfig: thinkingLevel HIGH is not supported for this model" } },
        { status: 400 });
    }
    return geminiReply(null);
  });
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(
      makeChatReq({ message: "Think hard", tier: "pro", thinkingLevel: "high" }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.degradedCapabilities.includes("thinking"));
    assert.ok(["reduced", "unavailable"].includes(data.reasoningStatus));
    assert.notEqual(data.thinkingLevel, "high");
    assert.equal(data.requestedThinkingLevel, "high");
    assert.equal(data.authorizedThinkingLevel, "high");
  });
});

test("generic unrelated 400 never strips thinking config", async () => {
  const { fetchMock, captured } = proChatFetch(() => Response.json(
    { error: { message: "Invalid value at contents[0].parts[0].text: field is required" } },
    { status: 400 }));
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(
      makeChatReq({ message: "Think hard", tier: "pro", thinkingLevel: "high" }), baseEnv);
    assert.notEqual(res.status, 200);
    assert.ok(captured.geminiPayloads.length >= 1);
    for (const payload of captured.geminiPayloads) {
      assert.ok(payload.generationConfig?.thinkingConfig,
        "thinkingConfig must be retained after a generic 400");
    }
  });
});

/* ---------- behavioural: quota errors ---------- */

test("reservation web_search_daily_limit => 429 released=false (not uncertain)", async () => {
  const { fetchMock } = proChatFetch(() => geminiReply(null), { reserveError: "web_search_daily_limit" });
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(
      makeChatReq({ message: "Search news", tier: "pro", thinkingLevel: "low", webSearch: true }), baseEnv);
    assert.equal(res.status, 429);
    const data = await res.json();
    assert.equal(data.code, "web_search_daily_limit");
    assert.equal(data.released, false);
    assert.match(data.error, /00:00 UTC/);
  });
});

test("settle web_search_daily_limit => 429 released=true", async () => {
  const { fetchMock } = proChatFetch(
    () => geminiReply({
      webSearchQueries: ["query"],
      groundingChunks: [{ web: { uri: "https://example.com/live", title: "Live" } }]
    }),
    { settleError: "web_search_daily_limit" });
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(
      makeChatReq({ message: "Search news", tier: "pro", thinkingLevel: "low", webSearch: true }), baseEnv);
    assert.equal(res.status, 429);
    const data = await res.json();
    assert.equal(data.code, "web_search_daily_limit");
    assert.equal(data.released, true);
  });
});

/* ---------- behavioural: stored references + quote + upload ---------- */

test("stored ref with mismatched requestId is rejected before any provider call", async () => {
  const { fetchMock, captured } = proChatFetch(() => geminiReply(null));
  await withFetch(fetchMock, async () => {
    const fileId = "11111111-1111-4111-8111-111111111111";
    const res = await worker.fetch(makeChatReq({
      message: "Describe this image",
      tier: "pro",
      thinkingLevel: "low",
      attachments: [{
        name: "photo.png",
        type: "image/png",
        mimeType: "image/png",
        stored: true,
        objectKey: `users/${userId}/image/${fileId}.png`,
        fileId,
        requestId: "00000000-0000-4000-8000-000000000999",
        sizeBytes: 1024
      }]
    }), baseEnv);
    assert.equal(res.status, 403);
    const data = await res.json();
    assert.equal(data.code, "request_binding_mismatch");
    assert.equal(captured.geminiPayloads.length, 0);
  });
});

test("credit quote keeps legacy fields and adds range/reserved/disclaimer", async () => {
  const { fetchMock } = proChatFetch(() => geminiReply(null));
  await withFetch(fetchMock, async () => {
    const res = await worker.fetch(new Request("https://jevexa.test/api/credits/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit-test-token" },
      body: JSON.stringify({ message: "Explain photosynthesis in detail please", tier: "pro", thinkingLevel: "low" })
    }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Number.isFinite(data.estimatedCredits));
    assert.ok(Number.isFinite(data.estimatedTypicalCredits));
    assert.ok(Number.isFinite(data.inputOnlyCredits));
    assert.ok(data.estimatedRange.low <= data.estimatedRange.high);
    assert.ok(Number.isFinite(data.outputTokens));
    assert.ok(Number.isFinite(data.reasoningAllowance));
    assert.ok(Number.isFinite(data.reservedCredits));
    assert.match(data.estimateDisclaimer, /estimate/i);
  });
});

test("POST /api/files/chat stores raw PNG with request binding; ZIP and missing request id rejected", async () => {
  const puts = [];
  const env = {
    ...baseEnv,
    FILES_BUCKET: {
      put: async (key, bytes, options) => { puts.push({ key, size: bytes.byteLength ?? bytes.length, options }); },
      head: async () => null,
      get: async () => null,
      delete: async () => {}
    }
  };
  const fetchMock = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 3500 }]);
    return Response.json([], { status: 200 });
  };
  // Minimal PNG signature + padding.
  const png = new Uint8Array(64);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await withFetch(fetchMock, async () => {
    const ok = await worker.fetch(new Request("https://jevexa.test/api/files/chat", {
      method: "POST",
      headers: {
        "Content-Type": "image/png",
        Authorization: "Bearer unit-test-token",
        "X-File-Name": encodeURIComponent("photo.png"),
        "X-Request-Id": requestId,
        "X-File-Size": String(png.byteLength),
        "X-Batch-Count": "1",
        "X-Batch-Bytes": String(png.byteLength)
      },
      body: png
    }), env);
    assert.equal(ok.status, 201);
    const data = await ok.json();
    assert.equal(data.stored.requestId, requestId);
    assert.ok(data.stored.objectKey.includes(`/image/`));
    assert.equal(puts.length, 1);
    assert.equal(puts[0].options.customMetadata.requestId, requestId);
    assert.equal(puts[0].options.customMetadata.sourceTool, "ai_chat");

    const zip = await worker.fetch(new Request("https://jevexa.test/api/files/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/zip",
        Authorization: "Bearer unit-test-token",
        "X-File-Name": "archive.zip",
        "X-Request-Id": requestId,
        "X-File-Size": "4"
      },
      body: new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    }), env);
    assert.equal(zip.status, 415);
    assert.equal((await zip.json()).code, "unsupported_stored_media");

    const noReq = await worker.fetch(new Request("https://jevexa.test/api/files/chat", {
      method: "POST",
      headers: {
        "Content-Type": "image/png",
        Authorization: "Bearer unit-test-token",
        "X-File-Name": "photo.png",
        "X-File-Size": String(png.byteLength)
      },
      body: png
    }), env);
    assert.equal(noReq.status, 400);
    assert.equal((await noReq.json()).code, "invalid_request_id");
  });
});
