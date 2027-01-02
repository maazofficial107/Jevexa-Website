import { settledUsage, verification, guestGuard } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

const requestId = "00000000-0000-4000-8000-000000000701";
const userId = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";

const baseEnv = {
  GROQ_API_KEY: "unit-groq",
  GEMINI_API_KEY: "unit-gemini",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

test("Guest chat SSE opens immediately and fast-fails over when the first model stalls", async () => {
  const originalFetch = globalThis.fetch;
  const guard = guestGuard();
  const requestedModels = [];
  // Deterministic preflight gate (not a 100ms wall-clock race, which
  // flakes when browser suites saturate the CPU): guest-limit stays
  // pending until the test releases it, so SSE headers arriving first
  // proves they are not blocked by preflight on any machine speed.
  let releaseGuestLimit;
  const guestLimitGate = new Promise(resolve => { releaseGuestLimit = resolve; });
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname.endsWith("/jevexa_guest_limit")) {
      await guestLimitGate;
    }
    const guarded = guard(url, options);
    if (guarded) return guarded;
    if (url.hostname === "api.groq.com") {
      const requestBody = JSON.parse(options.body);
      requestedModels.push(requestBody.model);
      assert.equal(requestBody.stream, true);
      if (requestBody.model === "openai/gpt-oss-20b") {
        return new Promise((_, reject) => {
          options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
      }
      return new Response([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Fast " }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "reply." }, finish_reason: "stop" }], usage: { prompt_tokens: 15, completion_tokens: 2, total_tokens: 17 } })}\n\n`,
        "data: [DONE]\n\n"
      ].join(""), { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({}, { status: 500 });
  };

  try {
    const request = new Request("https://jevexa.test/api/guest/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
        "CF-Connecting-IP": "203.0.113.204"
      },
      body: JSON.stringify({ message: "explain gravity briefly", stream: true, turnstileToken: "valid-token", requestId }) // r170: pure greetings bypass provider
    });
    const responsePromise = worker.fetch(request, { ...baseEnv, ...verification, GROQ_API_KEY: "unit-groq" });
    const response = await Promise.race([
      responsePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("SSE headers were blocked by guest preflight")), 5000))
    ]);
    releaseGuestLimit();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type"), /text\/event-stream/);
    assert.equal(response.headers.get("Cache-Control"), "no-cache, no-transform");
    assert.equal(response.headers.get("X-Accel-Buffering"), "no");

    const streamText = await response.text();
    assert.ok(streamText.includes('event: token\n'));
    assert.ok(streamText.includes('"text":"Fast "'));
    assert.ok(streamText.includes('event: done\n'));
    assert.ok(streamText.includes('"reply":"Fast reply."'));
    assert.deepEqual(requestedModels.slice(0, 2), ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Release 1: Zero daily credit spend cap lets Free users spend freely from balance", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 85 }]);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json([{ amount: -30 }]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") return Response.json([{ fixed_credits: 1, enabled: true, integration_status: "available" }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 84 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      return settledUsage(options, 85);
    }
    if (url.hostname === "api.groq.com") {
      return Response.json({
        choices: [{ message: { content: "Spent freely without daily cap." } }],
        usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 }
      });
    }
    return Response.json([], { status: 200 });
  };

  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer unit-token",
        "Idempotency-Key": requestId
      },
      body: JSON.stringify({ message: "Hello, explain photosynthesis briefly", tier: "lite" })
    }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.reply, "Spent freely without daily cap.");
    assert.equal(data.remainingCredits, 84.9);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Release 2: Bounded guest free tries on /api/guest/chat & /api/guest/content enforce 3-try limit", async () => {
  const originalFetch = globalThis.fetch;
  const guard = guestGuard();
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const url = new URL(input);
    const guarded = guard(url, options);
    if (guarded) return guarded;
    if (url.hostname === "api.groq.com") {
      return Response.json({
        choices: [{ message: { content: "Guest preview response" } }],
        usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 }
      });
    }
    return Response.json({}, { status: 500 });
  };

  try {
    // Guest chat tries 1..3 succeed, 4th returns 403 guest_limit_reached
    const ipHeaders = { "cf-turnstile-response": "token", "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" };
    for (let i = 1; i <= 3; i++) {
      const res = await worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
        method: "POST",
        headers: ipHeaders,
        body: JSON.stringify({ message: `Try ${i}` })
      }), { ...baseEnv, ...verification });
      assert.equal(res.status, 200);

      const data = await res.json();
      assert.equal(data.guestMode, true);
      assert.ok(data.timing.backendMs >= data.timing.generationMs);
      assert.ok(data.timing.allowanceMs >= 0);
      assert.equal(data.creditsCharged, 0);
      assert.equal(data.triesUsed, i);
      assert.equal(data.remainingTries, 3 - i);
    }
    const blockedChat = await worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
      method: "POST",
      headers: ipHeaders,
      body: JSON.stringify({ message: "Try 4" })
    }), { ...baseEnv, ...verification });
    assert.equal(blockedChat.status, 403);
    const blockedData = await blockedChat.json();
    assert.equal(blockedData.code, "guest_limit_reached");

    // Guest content try succeeds
    const contentRes = await worker.fetch(new Request("https://jevexa.test/api/guest/content", {
      method: "POST",
      headers: { ...ipHeaders, "cf-turnstile-response": "token-content" },
      body: JSON.stringify({ topic: "Launch announcement", type: "blog", tone: "professional", length: "short" })
    }), { ...baseEnv, ...verification });
    assert.equal(contentRes.status, 200);
    const contentData = await contentRes.json();
    assert.equal(contentData.guestMode, true);
    assert.equal(contentData.triesUsed, 1);
    assert.equal(contentData.remainingTries, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Release 3: legacy webhook route removed (404); canonical checkout is Polar-only paused 503", async () => {
  const checkoutRes = await worker.fetch(new Request("https://jevexaai.com/api/billing/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token" },
    body: JSON.stringify({ plan: "lite", cycle: "monthly", provider: "legacy" })
  }), baseEnv);
  // B-02: /api/billing/checkout is the canonical Polar route; with Polar
  // unconfigured it is an honest 503, never the retired-gateway 410, and a
  // legacy provider field cannot resurrect a legacy checkout.
  assert.equal(checkoutRes.status, 503);
  assert.equal((await checkoutRes.json()).code, "checkout_unavailable");

  const webhookRes = await worker.fetch(new Request("https://jevexaai.com/api/legacy-gateway/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "merchant_id=10000100&payment_status=COMPLETE"
  }), baseEnv);
  assert.equal(webhookRes.status, 404);
  assert.equal((await webhookRes.json()).error, "API endpoint not found");
});

test("Release 4: Auth UI isolation, forgot password flow, scroll preservation, /security route, and tool fixes", async () => {
  const indexHtml = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const pricingHtml = await readFile(new URL("../pricing.html", import.meta.url), "utf8");
  const checkoutHtml = await readFile(new URL("../checkout.html", import.meta.url), "utf8");
  const securityHtml = await readFile(new URL("../security.html", import.meta.url), "utf8");
  const scriptJs = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const stylesCss = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const analyticsJs = await readFile(new URL("../analytics.js", import.meta.url), "utf8");
  const dataMgmtJs = await readFile(new URL("../data-mgmt.js", import.meta.url), "utf8");
  const socialJs = await readFile(new URL("../social.js", import.meta.url), "utf8");
  const supportJs = await readFile(new URL("../support.js", import.meta.url), "utf8");

  // 1. Auth UI: Login title updates dynamically, Forgot Password hidden on Create Account, recovery form present
  assert.match(indexHtml, /id="forgotPasswordForm"/);
  assert.match(indexHtml, /id="passwordRecoveryForm"/);
  assert.match(scriptJs, /loginOptions\.hidden = true/);
  assert.match(scriptJs, /loginOptions\.hidden = false/);
  assert.match(scriptJs, /PASSWORD_RECOVERY/);
  assert.doesNotMatch(stylesCss, /body\.login-open\s*\{\s*position:\s*fixed/);

  // 2. Pricing modal styling + Polar checkout banner + digit wrap fix
  assert.match(stylesCss, /\.auth-modal\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(pricingHtml, /pricing-pause-notice/);
  assert.match(checkoutHtml, /Continue to Polar/);
  assert.match(stylesCss, /\.amount\s*\{[\s\S]*?white-space:\s*nowrap/);

  // 3. Dedicated /security route & honest support & credit explainer
  assert.match(securityHtml, /Security &amp; <span class="gradient-text">Data Protection<\/span>/);
  assert.match(indexHtml, /1 credit = 1,000 tokens/);
  assert.doesNotMatch(indexHtml, /7776107/);
  assert.doesNotMatch(supportJs, /setTimeout\(async[\s\S]*?2000\)/);

  // 4. Analytics honest forecast (data-driven, no fixed-% scenarios),
  // Social word-boundary snippet & no fake 96% Impact, Data Management cleanup
  assert.doesNotMatch(analyticsJs, /revenue \* 1\.06/);
  assert.doesNotMatch(analyticsJs, /revenue \* 1\.15/);
  assert.doesNotMatch(analyticsJs, /revenue \* 1\.25/);
  assert.doesNotMatch(analyticsJs, /Conservative \(\+6%\)/);
  assert.match(analyticsJs, /Data-driven forecast from a revenue history series/);
  assert.match(analyticsJs, /never fixed percentages\. Fewer than 3 points = insufficient data/);
  assert.match(analyticsJs, /Insufficient data — no forecast/);
  assert.doesNotMatch(socialJs, /% Impact/);
  assert.match(socialJs, /formatTopicSnippet/);
  assert.match(dataMgmtJs, /Invalid email — kept for review/);
  assert.match(dataMgmtJs, /Incomplete phone number/);
  assert.match(dataMgmtJs, /Negative monetary value \(kept/);
});
