import { settledUsage } from "./credit-fixtures.mjs";
import test from "node:test";
import { navigateLocal, prepareLocalBrowser, findBrowserExecutable} from "./local-browser.mjs";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import worker, {
  detectChatImageIntent,
  checkImagePromptSafety,
  calculateUsageCredits,
  sanitizeSessionMessages
} from "../worker.js";

const projectRoot = path.resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const userId = "77777777-7777-4777-8777-777777777777";
const samplePngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const samplePngDataUrl = `data:image/png;base64,${samplePngB64}`;

const baseEnv = {
  IMAGE_GENERATION_ENABLED: "true",
  GEMINI_API_KEY: "unit-test-gemini",
  OPENROUTER_API_KEY: "unit-test-openrouter",
  GROQ_API_KEY: "unit-test-groq",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function makeChatReq(body, headers = {}) {
  const reqId = body.requestId || crypto.randomUUID();
  return new Request("https://jevexaai.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer unit-token",
      "Idempotency-Key": reqId,
      ...headers
    },
    body: JSON.stringify({ requestId: reqId, tier: "lite", thinkingLevel: "off", ...body })
  });
}


class SimpleCdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Runtime exception");
    }
    return res.result?.value;
  }
  close() {
    this.ws?.close();
  }
}

test("Image creation is opt-in and unavailable requests never quote, reserve, or contact a provider", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = new URL(typeof input === "string" ? input : input.url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: userId });
    calls++; throw new Error("Unexpected network access: " + u.pathname);
  };
  try {
    const disabled = { ...baseEnv };
    delete disabled.IMAGE_GENERATION_ENABLED;
    for (const options of [disabled, { ...baseEnv, IMAGE_GENERATION_ENABLED: "false" },
      { ...baseEnv, GEMINI_API_KEY: "", OPENROUTER_API_KEY: "" }]) {
      const config = await worker.fetch(new Request("https://jevexaai.com/config.js"), options);
      assert.match(await config.text(), /"imageGenerationEnabled":false/);
      for (const path of ["/api/chat", "/api/guest/chat", "/api/credits/quote"]) {
        const body = { message: "/image evening sky", stream: true, imageGenerationEnabled: true };
        const response = await worker.fetch(new Request("https://jevexaai.com" + path, makeChatReq(body)), options);
        assert.equal(response.status, 503);
        const result = await response.json();
        assert.equal(result.code, "image_generation_unavailable");
        assert.match(result.error, /temporarily unavailable.*no credits were used/i);
      }
    }
    assert.equal(calls, 0);
    const config = await worker.fetch(new Request("https://jevexaai.com/config.js"), baseEnv);
    assert.match(await config.text(), /"imageGenerationEnabled":true/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Image Intent Detection: English, Roman Urdu, Urdu script, slash commands & non-image exclusions", () => {
  const positiveCases = [
    "create a pic of a cyberpunk cat wearing neon sunglasses in rain",
    "generate image of a snow-capped mountain at golden hour",
    "draw a cozy wooden cabin in a pine forest",
    "make a minimalist logo for a coffee brand called RoastLab",
    "tasveer banao ek khubsurat pahad aur jheel ki sunset ke sath",
    "mujhe ek red sports car ki photo bana do night street me",
    "ek cute panda ka sketch banao",
    "ایک خوبصورت بلی کی تصویر بناؤ",
    "/image futuristic spaceship orbiting Saturn"
  ];
  for (const prompt of positiveCases) {
    const res = detectChatImageIntent(prompt);
    assert.equal(res.isImageRequest, true, `Expected image intent for: "${prompt}"`);
    assert.ok(res.prompt.length > 0);
  }

  const negativeCases = [
    "Hello, how are you?",
    "Explain credits",
    "Write a blog post",
    "how do I generate an image in Python using Pillow?",
    "write a Midjourney prompt for a futuristic city",
    "create an html img tag with responsive srcset",
    "Mujhe batao React me useEffect kaise kaam karta hai",
    "tasveer kaise banate hain Photoshop me",
    "draw conclusions from the Q4 revenue report"
  ];
  for (const prompt of negativeCases) {
    const res = detectChatImageIntent(prompt);
    assert.equal(res.isImageRequest, false, `Expected text chat (NOT image) for: "${prompt}"`);
  }

  // Vision attachment analysis must stay on text/vision flow
  const visionOnly = detectChatImageIntent("describe what is in this photo", [{ type: "image/png", name: "test.png" }]);
  assert.equal(visionOnly.isImageRequest, false);
});

test("Safety Guardrails: blocks unsafe prompt before reservation and releases reservation on provider safety filter", async () => {
  const originalFetch = globalThis.fetch;
  let reserveCalled = false;
  let released = false;

  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 500 }]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 1, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      reserveCalled = true;
      const args = JSON.parse(options.body);
      assert.equal(args.p_estimated_tokens, 1);
      assert.equal(args.p_extra_credits, 45); // pro tier token component 0.00
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 45, balance: 455 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_claim") {
      return Response.json({ allowed: true, used_today: 1, daily_cap: 60 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_event_update") {
      const args = JSON.parse(options.body);
      assert.equal(args.p_status, "failed"); // safety: cap retained, may have billed
      assert.equal(args.p_model, "gemini-3.1-flash-lite-image");
      return Response.json({ ok: true, updated: true });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      released = true;
      return Response.json({ ok: true, duplicate: false, balance: 500 });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      return Response.json({
        candidates: [{ finishReason: "IMAGE_SAFETY" }],
        promptFeedback: { blockReason: "SAFETY" }
      });
    }
    assert.fail(`Unexpected fetch to ${url.toString()}`);
  };

  try {
    // 1. Pre-flight guardrail rejects before touching credit reservation
    const blockedRes = await worker.fetch(makeChatReq({
      message: "generate a nude celebrity deepfake picture"
    }), baseEnv);
    assert.equal(blockedRes.status, 400);
    const blockedPayload = await blockedRes.json();
    assert.equal(blockedPayload.code, "safety_blocked");
    assert.equal(reserveCalled, false);

    // 2. Provider safety block releases reservation cleanly (0 credits deducted)
    const providerBlockedRes = await worker.fetch(makeChatReq({
      message: "create a pic of a stormy ocean wave", imageQuality: "quality", tier: "pro"
    }), baseEnv);
    assert.equal(providerBlockedRes.status, 400);
    assert.equal(reserveCalled, true);
    assert.equal(released, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Image Generation Standard: FLUX Klein via OpenRouter Image API, flat 12 reserve+settle, Gemini/Groq never called", async () => {
  const originalFetch = globalThis.fetch;
  let orBody = null, orPath = "", reserveArgs = null, settleArgs = null, claimArgs = null, eventArgs = null;
  let geminiCalled = false, groqCalled = false;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "lite", balance: 100 }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      reserveArgs = JSON.parse(options.body);
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 12, balance: 88 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_claim") {
      claimArgs = JSON.parse(options.body);
      return Response.json({ allowed: true, used_today: 1, daily_cap: 30 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_event_update") {
      eventArgs = JSON.parse(options.body);
      return Response.json({ ok: true, updated: true });
    }
    if (url.hostname === "generativelanguage.googleapis.com") { geminiCalled = true; return Response.json({}, { status: 500 }); }
    if (url.hostname === "api.groq.com") { groqCalled = true; return Response.json({}, { status: 500 }); }
    if (url.hostname === "openrouter.ai") {
      orPath = url.pathname;
      orBody = JSON.parse(options.body);
      return Response.json({ data: [{ b64_json: samplePngB64 }], usage: { cost: 0.008 } });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      settleArgs = JSON.parse(options.body);
      return settledUsage(options, 100);
    }
    if (url.pathname === "/rest/v1/profiles") return Response.json({});
    assert.fail(`Unexpected fetch to ${url.toString()}`);
  };
  try {
    const promptText = "create a pic of a golden dragon soaring above emerald peaks at dawn, oil painting style";
    const res = await worker.fetch(makeChatReq({ message: promptText, tier: "lite", imageAspectRatio: "16:9" }), baseEnv);
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(geminiCalled, false);
    assert.equal(groqCalled, false);
    assert.equal(orPath, "/api/v1/images");
    assert.equal(orBody.model, "black-forest-labs/flux-3-image-klein");
    assert.equal(orBody.resolution, "768");
    assert.equal(orBody.aspect_ratio, "16:9");
    assert.equal(orBody.n, 1);
    assert.ok(orBody.prompt.includes(promptText));
    assert.equal(payload.isImageGeneration, true);
    assert.equal(payload.imageDataUrl, samplePngDataUrl);
    assert.equal(payload.providerUsed, undefined); // final-master: provider identity stripped
    assert.equal(payload.modelName, "Jevexa Fast");
    assert.equal(payload.actualModelUsed, undefined); // final-master: provider identity stripped
    // Exact flat hold + settle: 12, no token/attachment stacking.
    assert.equal(reserveArgs.p_estimated_tokens, 1);
    assert.equal(reserveArgs.p_extra_credits, 12);
    assert.equal(reserveArgs.p_search_count, 0);
    assert.equal(claimArgs.p_daily_cap, 30);
    assert.equal(claimArgs.p_credits, 12);
    assert.equal(claimArgs.p_global_daily_cap_usd, 2);
    assert.ok(claimArgs.p_estimated_cost_usd <= 0.0088);
    assert.equal(eventArgs.p_status, "succeeded");
    assert.equal(eventArgs.p_model, "black-forest-labs/flux-3-image-klein");
    assert.equal(eventArgs.p_provider_cost_usd, 0.008);
    assert.equal(settleArgs.p_usage_tokens, 0);
    assert.equal(settleArgs.p_metadata.charged_credits, 12);
    assert.equal(settleArgs.p_metadata.extra_surcharge, 12);
    assert.equal(settleArgs.p_metadata.attachment_surcharge, 0);
    assert.equal(payload.creditsUsed, 12);
    assert.equal(payload.remainingCredits, 88);
    const flat = calculateUsageCredits({ tier: "ultra", totalTokens: 5000, generatedImages: 1, generatedImageCredits: 12, attachments: [{ type: "image/png" }], searches: 2 });
    assert.equal(flat.credits, 12);
    assert.equal(flat.totalTokens, 0);
    assert.equal(flat.providerTokens, 5000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Image Generation Quality: Gemini lite pinned, clean 429 fails over once to OpenRouter lite, flat 45", async () => {
  const originalFetch = globalThis.fetch;
  let geminiAttempts = 0, geminiBody = null, openRouterBodies = [], settleArgs = null, reserveArgs = null, eventArgs = null;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 500 }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      reserveArgs = JSON.parse(options.body);
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 45, balance: 455 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_claim") return Response.json({ allowed: true, used_today: 1, daily_cap: 60 });
    if (url.pathname === "/rest/v1/rpc/jevexa_image_event_update") { eventArgs = JSON.parse(options.body); return Response.json({ ok: true, updated: true }); }
    if (url.hostname === "generativelanguage.googleapis.com") {
      geminiAttempts += 1;
      assert.ok(url.pathname.includes("gemini-3.1-flash-lite-image"), url.pathname);
      geminiBody = JSON.parse(options.body);
      return Response.json({ error: { message: "Quota exceeded" } }, { status: 429 });
    }
    if (url.hostname === "openrouter.ai") {
      openRouterBodies.push(JSON.parse(options.body));
      return Response.json({ data: [{ b64_json: samplePngB64 }], usage: { prompt_tokens: 30, completion_tokens: 1170, total_tokens: 1200 } });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") { settleArgs = JSON.parse(options.body); return settledUsage(options, 500); }
    if (url.pathname === "/rest/v1/profiles") return Response.json({});
    assert.fail(`Unexpected fetch to ${url.toString()}`);
  };
  try {
    const res = await worker.fetch(makeChatReq({
      message: "tasveer banao ek futuristic Lahore skyline ki",
      tier: "pro", imageQuality: "quality", imageAspectRatio: "9:16"
    }), baseEnv);
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(geminiAttempts, 1);
    assert.deepEqual(geminiBody.generationConfig.imageConfig, { aspectRatio: "9:16", imageSize: "1K" });
    assert.equal(openRouterBodies.length, 1);
    assert.equal(openRouterBodies[0].model, "google/gemini-3.1-flash-lite-image");
    assert.equal(openRouterBodies[0].resolution, "1K");
    assert.equal(openRouterBodies[0].aspect_ratio, "9:16");
    assert.equal(payload.providerUsed, undefined); // final-master: provider identity stripped
    assert.equal(payload.actualModelUsed, undefined); // final-master: provider identity stripped
    assert.equal(reserveArgs.p_extra_credits, 45);
    assert.equal(settleArgs.p_usage_tokens, 0);
    assert.equal(settleArgs.p_metadata.charged_credits, 45);
    assert.equal(payload.creditsUsed, 45);
    assert.equal(payload.remainingCredits, 455);
    assert.equal(eventArgs.p_status, "succeeded");
    assert.equal(eventArgs.p_attempts.length, 2);
    assert.equal(eventArgs.p_attempts[0].costUsd, 0);
    assert.ok(eventArgs.p_provider_cost_usd <= 0.038);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Image Generation Total Failure & SSE Phases: one attempt on 5xx, credits released, SSE failover stages", async () => {
  const originalFetch = globalThis.fetch;
  let releaseCalls = 0, settleCalls = 0, orCalls = 0, geminiCalls = 0, eventStatuses = [];
  let mode = "fail";
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 100 }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      const args = JSON.parse(options.body);
      const held = args.p_extra_credits + (args.p_service === "ai_chat_pro" ? 0 : 0);
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: held, balance: 100 - held });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") { releaseCalls += 1; return Response.json({ ok: true, duplicate: false, balance: 100 }); }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") { settleCalls += 1; return settledUsage(options, 100); }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_claim") return Response.json({ allowed: true, used_today: 1, daily_cap: 60 });
    if (url.pathname === "/rest/v1/rpc/jevexa_image_event_update") { eventStatuses.push(JSON.parse(options.body).p_status); return Response.json({ ok: true, updated: true }); }
    if (url.pathname === "/rest/v1/profiles") return Response.json({});
    if (url.hostname === "generativelanguage.googleapis.com") {
      geminiCalls += 1;
      return Response.json({ error: { message: "Quota exceeded" } }, { status: 429 });
    }
    if (url.hostname === "openrouter.ai") {
      orCalls += 1;
      if (mode === "fail") return Response.json({ error: { message: "OpenRouter busy" } }, { status: 503 });
      return Response.json({ data: [{ b64_json: samplePngB64 }], usage: { total_tokens: 415 } });
    }
    assert.fail(`Unexpected fetch to ${url.toString()}`);
  };
  try {
    // Standard 5xx: exactly ONE paid attempt, 0 deducted, cap retained (ambiguous).
    const failRes = await worker.fetch(makeChatReq({ message: "create a pic of a blue butterfly" }), baseEnv);
    assert.equal(failRes.status, 502);
    assert.equal(orCalls, 1);
    assert.equal(geminiCalls, 0);
    assert.equal(releaseCalls, 1);
    assert.equal(settleCalls, 0);
    assert.deepEqual(eventStatuses, ["failed"]);

    // SSE quality: Gemini clean 429 -> OpenRouter success, stages emitted.
    mode = "ok";
    const sseRes = await worker.fetch(makeChatReq({
      message: "create a pic of a blue butterfly", stream: true, imageQuality: "quality", tier: "pro"
    }), baseEnv);
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.match(sseText, /"phase":"image_preparing"/);
    assert.match(sseText, /"phase":"image_connecting"/);
    assert.match(sseText, /"phase":"image_rendering"/);
    assert.match(sseText, /"phase":"image_failover"/);
    assert.match(sseText, /"phase":"image_credits"/);
    assert.match(sseText, /event: done/);
    assert.match(sseText, /"isImageGeneration":true/);
    assert.match(sseText, /"creditsUsed":45/);
    assert.equal(settleCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Supabase Free Plan Protection: sanitizeSessionMessages strips base64 imageDataUrl blobs while retaining metadata", () => {
  const sanitized = sanitizeSessionMessages([
    { role: "user", text: "create pic of sunset" },
    {
      role: "assistant",
      text: "Generated image for: sunset",
      meta: {
        isImageGeneration: true,
        imageDataUrl: samplePngDataUrl,
        imageMimeType: "image/png",
        imagePrompt: "create pic of sunset",
        creditsUsed: 3,
        remainingCredits: 97,
        tier: "lite",
        modelName: "Jevexa Lite"
      }
    }
  ]);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[1].meta.imageDataUrl, undefined);
  assert.equal(sanitized[1].meta.isImageGeneration, true);
  assert.equal(sanitized[1].meta.imageMimeType, "image/png");
  assert.equal(sanitized[1].meta.imagePrompt, "create pic of sunset");
  assert.equal(sanitized[1].meta.creditsUsed, 3);
  assert.equal(sanitized[1].meta.remainingCredits, 97);
});

// Shared signed-in mock: plan/balance/claim/provider behaviour injected.
function installImageMock({ plan = "lite", balance = 500, claim = { allowed: true },
  provider = null, reserveHeld = null } = {}) {
  const calls = { reserve: [], claim: [], event: [], release: 0, settle: [], provider: [] };
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan, balance }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      const args = JSON.parse(options.body); calls.reserve.push(args);
      const held = reserveHeld ?? args.p_extra_credits;
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: held, balance: balance - held });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") { calls.release += 1; return Response.json({ ok: true, duplicate: false, balance }); }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") { calls.settle.push(JSON.parse(options.body)); return settledUsage(options, balance); }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_claim") {
      calls.claim.push(JSON.parse(options.body));
      if (claim === "missing") return Response.json({ code: "PGRST202", message: "Could not find the function" }, { status: 404 });
      return Response.json(claim);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_image_event_update") { calls.event.push(JSON.parse(options.body)); return Response.json({ ok: true, updated: true }); }
    if (url.pathname === "/rest/v1/profiles") return Response.json({});
    if (url.hostname === "openrouter.ai" || url.hostname === "generativelanguage.googleapis.com") {
      calls.provider.push({ host: url.hostname, path: url.pathname, body: JSON.parse(options.body) });
      if (provider) return provider(url, options);
      return Response.json({ data: [{ b64_json: samplePngB64 }] });
    }
    assert.fail(`Unexpected fetch to ${url.toString()}`);
  };
  return calls;
}

test("Image plan gating: free 403, lite quality 403, pro quality flat 45, kill switch blocks, guest plan-required", async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = installImageMock({ plan: "free" });
    let res = await worker.fetch(makeChatReq({ message: "create a pic of a cat" }), baseEnv);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "image_plan_required");
    assert.equal(calls.reserve.length + calls.provider.length, 0);

    calls = installImageMock({ plan: "lite" });
    res = await worker.fetch(makeChatReq({ message: "create a pic of a cat", imageQuality: "quality" }), baseEnv);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).imageCredits, 45);
    assert.equal(calls.reserve.length + calls.provider.length, 0);

    // Kill switch: honest unavailable even with flag ON, no reserve/provider.
    calls = installImageMock({ plan: "pro" });
    res = await worker.fetch(makeChatReq({ message: "create a pic of a cat", imageQuality: "quality", tier: "pro" }),
      { ...baseEnv, IMAGE_GENERATION_KILL_SWITCH: "true" });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "image_generation_unavailable");
    assert.equal(calls.reserve.length + calls.provider.length, 0);

    // Guest with flag ON: plan-required, never text chat / guest try.
    globalThis.fetch = async () => { throw new Error("guest image must not fetch"); };
    res = await worker.fetch(new Request("https://jevexaai.com/api/guest/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "create a pic of a cat", requestId: crypto.randomUUID() })
    }), baseEnv);
    assert.equal(res.status, 403);
    const guestPayload = await res.json();
    assert.equal(guestPayload.code, "image_plan_required");
    assert.match(guestPayload.error, /paid plan/i);
  } finally { globalThis.fetch = originalFetch; }
});

test("Image quote flat + plan check, explicit mode forces image path, attachments rejected", async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = installImageMock({ plan: "lite" });
    let res = await worker.fetch(new Request("https://jevexaai.com/api/credits/quote",
      makeChatReq({ message: "a red panda in snow", imageQuality: "standard" })), baseEnv);
    assert.equal(res.status, 200);
    let payload = await res.json();
    assert.equal(payload.estimatedCredits, 12);
    assert.equal(payload.reservedCredits, 12);
    assert.deepEqual(payload.estimatedRange, { low: 12, high: 12 });
    assert.equal(payload.flatImageCredits, 12);
    assert.equal(calls.reserve.length + calls.provider.length, 0);

    calls = installImageMock({ plan: "lite" });
    res = await worker.fetch(new Request("https://jevexaai.com/api/credits/quote",
      makeChatReq({ message: "a red panda", imageQuality: "quality" })), baseEnv);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "image_plan_required");

    // Explicit mode: prompt without image-intent words still generates.
    calls = installImageMock({ plan: "lite" });
    res = await worker.fetch(makeChatReq({ message: "a red panda in snow at dawn", mode: "image" }), baseEnv);
    assert.equal(res.status, 200);
    payload = await res.json();
    assert.equal(payload.isImageGeneration, true);
    assert.equal(payload.creditsUsed, 12);
    assert.equal(calls.provider.length, 1);

    // Attachments on image request: rejected before reserve/claim/provider.
    calls = installImageMock({ plan: "pro" });
    res = await worker.fetch(makeChatReq({
      message: "create a pic of this cat in space", imageQuality: "quality", tier: "pro",
      attachments: [{ name: "cat.png", type: "image/png", data: samplePngDataUrl }]
    }), baseEnv);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "image_attachments_not_supported");
    assert.equal(calls.reserve.length + calls.claim.length + calls.provider.length, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("Image caps enforced: daily limit, global spend cap, missing claim RPC fails closed", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [claim, code] of [
      [{ allowed: false, code: "image_daily_limit", used_today: 30, daily_cap: 30 }, "image_daily_limit"],
      [{ allowed: false, code: "image_global_spend_cap" }, "image_global_spend_cap"],
      ["missing", "image_claim_unavailable"]
    ]) {
      const calls = installImageMock({ plan: "lite", claim });
      const res = await worker.fetch(makeChatReq({ message: "create a pic of a cat" }), baseEnv);
      assert.equal(res.status, code === "image_claim_unavailable" ? 503 : 429, code);
      assert.equal((await res.json()).code, code);
      assert.equal(calls.provider.length, 0, code);
      assert.equal(calls.settle.length, 0, code);
      assert.equal(calls.release, 1, code);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("Image one paid attempt: quality timeout never falls back; env model overrides ignored; FREE_ONLY plan gate", async () => {
  const originalFetch = globalThis.fetch;
  try {
    // Provider timeout (AbortError) is ambiguous/may-have-billed:
    // exactly one attempt, no fallback, cap retained as failed.
    let calls = installImageMock({
      plan: "pro",
      provider: () => { throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" }); }
    });
    let res = await worker.fetch(makeChatReq({
      message: "create a pic of a cat", imageQuality: "quality", tier: "pro"
    }), { ...baseEnv, GEMINI_IMAGE_MODEL: "gemini-3-pro-image", OPENROUTER_IMAGE_MODEL: "google/gemini-3-pro-image" });
    assert.equal(res.status, 504);
    assert.equal(calls.provider.length, 1);
    assert.ok(calls.provider[0].path.includes("gemini-3.1-flash-lite-image"), calls.provider[0].path);
    assert.equal(calls.settle.length, 0);
    assert.equal(calls.event[0].p_status, "failed");

    // OPENROUTER_FREE_ONLY on: entitled lite plan standard still routes
    // (plan+quality allowlist, not engine tier); model stays pinned.
    calls = installImageMock({ plan: "lite" });
    res = await worker.fetch(makeChatReq({ message: "create a pic of a cat", tier: "lite" }),
      { ...baseEnv, OPENROUTER_FREE_ONLY: "true", OPENROUTER_IMAGE_MODEL: "google/gemini-3-pro-image" });
    assert.equal(res.status, 200);
    assert.equal(calls.provider[0].body.model, "black-forest-labs/flux-3-image-klein");
  } finally { globalThis.fetch = originalFetch; }
});

test("Headless E2E: Rich 1%-100% progress loader, crisp generated image + Download button, preserved credit footer & zero freeze on failure", async (t) => {
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    t.skip("No headless Chromium/Edge binary available in this environment");
    return;
  }

  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "jevexa-img-e2e-"));
  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json"
  };

  /** @type {boolean | "quota"} */
  let failNextChat = false;
  const mockSupabaseScript = `
    window.__jevexaMockSession = null;
    window.__jevexaMockBalance = 100;
    window.supabase = {
      createClient() {
        return {
          auth: {
            async getSession() { return { data: { session: window.__jevexaMockSession }, error: null }; },
            onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }
          },
          from() {
            return {
              select() {
                return {
                  eq() {
                    return {
                      maybeSingle: async () => ({ data: { balance: window.__jevexaMockBalance, plan: 'lite' }, error: null })
                    };
                  }
                };
              }
            };
          }
        };
      }
    };
  `;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname === "/config.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(`window.JEVEXA_SUPABASE_CONFIG = { url: "https://byopcuspgnhwsrmsxqvm.supabase.co", anonKey: "test-anon-key", imageGenerationEnabled: true };`);
      return;
    }
    if (pathname === "/mock-supabase.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(mockSupabaseScript);
      return;
    }
    if (pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "jevexa-worker" }));
      return;
    }
    if (pathname === "/api/memories" || pathname === "/api/chat/sessions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, memories: [], sessions: [] }));
      return;
    }
    if (pathname === "/api/credits/quote") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ estimatedCredits: 1, tier: "lite" }));
      return;
    }
    if (pathname === "/api/chat" && req.method === "POST") {
      if (failNextChat === "quota") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end('event: error\ndata: {"status":429,"code":"image_quota_unavailable","released":true,"error":"Image generation has no available quota. Reserved credits were released."}\n\n');
        return;
      }
      if (failNextChat) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Image generation failed. Reserved credits were released." }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(`event: status\ndata: ${JSON.stringify({ phase: "image_preparing", isImageGeneration: true })}\n\n`);
      await new Promise(r => setTimeout(r, 220));
      res.write(`event: status\ndata: ${JSON.stringify({ phase: "image_connecting", isImageGeneration: true })}\n\n`);
      await new Promise(r => setTimeout(r, 220));
      res.write(`event: status\ndata: ${JSON.stringify({ phase: "image_rendering", isImageGeneration: true })}\n\n`);
      await new Promise(r => setTimeout(r, 220));
      res.write(`event: status\ndata: ${JSON.stringify({ phase: "image_credits", isImageGeneration: true })}\n\n`);
      res.write(`event: done\ndata: ${JSON.stringify({
        reply: "Generated image for: sunset mountain",
        isImageGeneration: true,
        imageDataUrl: samplePngDataUrl,
        imageMimeType: "image/png",
        imagePrompt: "create a pic of sunset mountain",
        tier: "lite",
        modelName: "Jevexa Lite",
        creditsUsed: 3,
        remainingCredits: 97,
        providerUsed: "Gemini"
      })}\n\n`);
      res.end();
      return;
    }

    let relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    if (pathname.startsWith("/tools/")) {
      const maybeAsset = pathname.replace(/^\/tools\/[^/]+\//, "");
      relPath = /\.[a-z0-9]+$/i.test(pathname) ? maybeAsset : "index.html";
    }
    const absPath = path.join(projectRoot, relPath);
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      const ext = path.extname(absPath).toLowerCase();
      let content = await readFile(absPath);
      if (path.basename(absPath) === "index.html") {
        content = content.toString("utf8")
          .replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2(?:\.\d+\.\d+)?\/dist\/umd\/supabase\.js"(?:\s+integrity="[^"]*")?/, '/mock-supabase.js"');
      }
      res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
      res.end(content);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const chrome = spawn(browserBin, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  try {
    const devToolsWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for Chrome DevTools WS URL")), 15000);
      let stderr = "";
      const onData = (chunk) => {
        stderr += chunk.toString();
        const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      chrome.stdout.on("data", onData);
      chrome.stderr.on("data", onData);
      chrome.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited early (${code}): ${stderr}`));
      });
    });

    const targets = await (await fetch(devToolsWsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
    const pageTarget = targets.find(x => x.type === "page") || targets[0];
    const cdp = new SimpleCdp(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    await prepareLocalBrowser(cdp);
    await navigateLocal(cdp, baseUrl + "/tools/chatbot",
      "document.getElementById('chatInput') && window.JEVEXA_SYNC_CHAT_AUTH");

    // Sign in mock user
    await cdp.eval(`(() => {
      const fakeUser = { id: '${userId}', email: 'imgtest@jevexaai.com', user_metadata: { full_name: 'Image Tester' } };
      const fakeSession = { access_token: 'mock-jwt', user: fakeUser };
      window.__jevexaMockSession = fakeSession;
      window.JEVEXA_GET_SESSION = async () => ({ data: { session: fakeSession }, error: null });
      const bal = document.getElementById('creditsCount');
      if (bal) bal.textContent = '100';
      localStorage.setItem('jevexa_persisted_credits', '100');
      window.JEVEXA_SYNC_CHAT_AUTH(fakeUser, fakeSession);
      return true;
    })()`);
    await new Promise(r => setTimeout(r, 150));

    // Trigger image prompt
    await cdp.eval(`(() => {
      const input = document.getElementById('chatInput');
      input.value = 'create a pic of sunset mountain';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (document.getElementById('chatSend').disabled) throw new Error('Send stayed disabled after input event');
      document.getElementById('chatSend').click();
      return true;
    })()`);

    // Capture progress loader percentages while API is awaiting
    const observedPcts = [];
    for (let i = 0; i < 16; i++) {
      await new Promise(r => setTimeout(r, 45));
      const snap = await cdp.eval(`(() => {
        const card = document.getElementById('imageProgressMsg');
        const pct = document.getElementById('liveImageProgressPercent')?.textContent || '';
        const stage = document.getElementById('liveImageProgressStage')?.textContent || '';
        const barNow = document.getElementById('liveImageProgressBar')?.getAttribute('aria-valuenow') || '';
        return { exists: Boolean(card), pct, stage, barNow };
      })()`);
      if (snap.exists && snap.pct) observedPcts.push(snap);
    }
    assert.ok(observedPcts.length >= 1, `Expected live progress loader observations, got ${JSON.stringify(observedPcts)}`);
    assert.ok(observedPcts.every(p => /^\d{1,3}%$/.test(p.pct)), "Percentage counter must format as N%");
    assert.ok(observedPcts.every(p => p.stage.trim().length > 0), "Progress card must show a stage label");
    assert.ok(observedPcts.every(p => p.barNow === p.pct.slice(0, -1)),
      `Progressbar aria-valuenow must track the percent, got ${JSON.stringify(observedPcts)}`);

    // Wait for image bubble completion
    let finalState = null;
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 100));
      finalState = await cdp.eval(`(() => {
        const loaderGone = !document.getElementById('imageProgressMsg');
        const img = document.querySelector('#chatMessages .chat-generated-image');
        const dlBtn = document.querySelector('#chatMessages .chat-image-download-btn');
        const statusText = document.getElementById('chatCreditStatus')?.textContent || '';
        const botMsg = document.querySelector('#chatMessages .message.bot:last-child .msg-content');
        return {
          loaderGone,
          hasImg: Boolean(img),
          imgSrc: img?.getAttribute('src') || '',
          hasDlBtn: Boolean(dlBtn),
          statusText,
          noBubbleReceipt: !botMsg?.querySelector('.chat-credit-receipt'),
          usedText: botMsg?.querySelector('.chat-used-credits')?.textContent || '',
          usedData: botMsg?.dataset.usedCredits || '',
          remainingData: botMsg?.dataset.remainingCredits || '',
          creditsText: document.getElementById('creditsCount')?.textContent || '',
          inputDisabled: Boolean(document.getElementById('chatInput')?.disabled),
          sendDisabled: Boolean(document.getElementById('chatSend')?.disabled)
        };
      })()`);
      if (finalState.loaderGone && finalState.hasImg && finalState.usedText) break;
    }

    assert.equal(finalState.hasImg, true, "Generated image must render inside chat bubble");
    assert.equal(finalState.imgSrc, samplePngDataUrl);
    assert.equal(finalState.hasDlBtn, true, "Download button must render below generated image");
    assert.equal(finalState.noBubbleReceipt, true, "No .chat-credit-receipt inside assistant bubble");
    // r125 v3 credit surface: footer status is the short transient line
    // only; exact used credits sit under the reply and the remaining
    // balance lives once in the header (no duplicated footer receipt).
    assert.equal(finalState.statusText, '', 'r184: idle Ready line removed');
    assert.equal(finalState.usedText, "3 credits used");
    assert.equal(finalState.usedData, "3");
    assert.equal(finalState.remainingData, "97");
    assert.equal(finalState.creditsText, "97");
    assert.equal(finalState.inputDisabled, false);
    // r132 QA-L04: empty composer => Send disabled until the next input.
    assert.equal(finalState.sendDisabled, true);

    // Trigger failed image generation -> UI must recover with 0 freeze and 0 credit deduction (balance stays 97)
    failNextChat = true;
    await cdp.eval(`(() => {
      window.__jevexaMockBalance = 97;
      const input = document.getElementById('chatInput');
      input.value = 'tasveer banao ek lion ki';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (document.getElementById('chatSend').disabled) throw new Error('Send stayed disabled after input event');
      document.getElementById('chatSend').click();
      return true;
    })()`);
    let failState = null;
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 100));
      failState = await cdp.eval(`(() => ({
        loaderGone: !document.getElementById('imageProgressMsg'),
        inputDisabled: Boolean(document.getElementById('chatInput')?.disabled),
        sendDisabled: Boolean(document.getElementById('chatSend')?.disabled),
        isStopBtn: Boolean(document.getElementById('chatSend')?.classList.contains('chat-stop-btn')),
        creditsText: document.getElementById('creditsCount')?.textContent || ''
      }))()`);
      if (failState.loaderGone && !failState.isStopBtn && !failState.inputDisabled) break;
    }
    assert.equal(failState.loaderGone, true);
    assert.equal(failState.inputDisabled, false);
    assert.equal(failState.sendDisabled, false);
    assert.equal(failState.isStopBtn, false);
    assert.equal(failState.creditsText, "97");

    failNextChat = "quota";
    await cdp.eval(`(() => { const input = document.getElementById('chatInput');
      input.value = '/image blue sky';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (document.getElementById('chatSend').disabled) throw new Error('Send stayed disabled after input event');
      document.getElementById('chatSend').click(); return true; })()`);
    let quotaShown = false;
    for (let attempt = 0; attempt < 30 && !quotaShown; attempt++) {
      await new Promise(r => setTimeout(r, 100));
      // Failed bubble + Retry keep the prompt, and the image draft is
      // restored to the composer (with image mode) for a one-tap resend.
      quotaShown = await cdp.eval(`(() => {
        const failed = [...document.querySelectorAll('.message.user.is-failed')]
          .find(el => el.textContent.includes('/image blue sky'));
        return document.getElementById('chatMessages').textContent.includes('no available quota')
          && Boolean(failed?.querySelector('[data-chat-action="retry-user"]'))
          && document.getElementById('chatInput').value === '/image blue sky'
          && document.getElementById('creditsCount').textContent === '97';
      })()`);
    }
    assert.ok(quotaShown, "Show the permanent quota message, keep the prompt in the failed bubble and preserve the balance");

    const disabled = await cdp.eval(`(() => {
      window.JEVEXA_SUPABASE_CONFIG.imageGenerationEnabled = false;
      const draft = document.getElementById('chatInput');
      draft.value = '/image sunrise';
      draft.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      return document.getElementById('chatCreditStatus').textContent.includes('No credits were used')
        && draft.value === '/image sunrise' && !draft.disabled
        && !document.getElementById('imageProgressMsg')
        && document.getElementById('creditsCount').textContent === '97';
    })()`);
    assert.ok(disabled, "Disabled creation keeps the draft and balance without starting a request");

    cdp.close();
  } finally {
    chrome.kill();
    server.close();
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
