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
  SUPABASE_ANON_KEY: "unit-anon",
  SUPABASE_SERVICE_ROLE_KEY: "unit-service",
  JEVEXA_ENVIRONMENT: "production"
};

test("Release 1: Zero daily credit spend cap lets Free users spend freely from balance", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 85 }]);
    if (url.pathname === "/rest/v1/credit_transactions") return Response.json([{ amount: -30 }]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") return Response.json([{ fixed_credits: 1, enabled: true, integration_status: "available" }]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1, balance: 84 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      return Response.json({ ok: true, charged_credits: 1, balance: 84 });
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
      body: JSON.stringify({ message: "Hello", tier: "lite" })
    }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.reply, "Spent freely without daily cap.");
    assert.equal(data.remainingCredits, 84);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Release 2: Bounded guest free tries on /api/guest/chat & /api/guest/content enforce 3-try limit", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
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
    const ipHeaders = { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" };
    // Guest allowance is per-browser cookie (round 3): simulate a cookie jar
    // so shared IPs do not consume a fresh visitor's tries.
    let guestCookie = "";
    for (let i = 1; i <= 3; i++) {
      const res = await worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
        method: "POST",
        headers: guestCookie ? { ...ipHeaders, Cookie: guestCookie } : ipHeaders,
        body: JSON.stringify({ message: `Try ${i}` })
      }), baseEnv);
      assert.equal(res.status, 200);
      guestCookie = (res.headers.get("Set-Cookie") || "").split(";")[0] || guestCookie;
      const data = await res.json();
      assert.equal(data.guestMode, true);
      assert.equal(data.triesUsed, i);
      assert.equal(data.remainingTries, 3 - i);
    }
    const blockedChat = await worker.fetch(new Request("https://jevexa.test/api/guest/chat", {
      method: "POST",
      headers: { ...ipHeaders, Cookie: guestCookie },
      body: JSON.stringify({ message: "Try 4" })
    }), baseEnv);
    assert.equal(blockedChat.status, 403);
    const blockedData = await blockedChat.json();
    assert.equal(blockedData.code, "guest_limit_reached");

    // Guest content try succeeds
    const contentRes = await worker.fetch(new Request("https://jevexa.test/api/guest/content", {
      method: "POST",
      headers: ipHeaders,
      body: JSON.stringify({ topic: "Launch announcement", type: "blog", tone: "professional", length: "short" })
    }), baseEnv);
    assert.equal(contentRes.status, 200);
    const contentData = await contentRes.json();
    assert.equal(contentData.guestMode, true);
    assert.equal(contentData.triesUsed, 1);
    assert.equal(contentData.remainingTries, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Release 3: PayFast card checkout and signed ITN webhook verification", async () => {
  const originalFetch = globalThis.fetch;
  let capturedRpc = null;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId, email: "buyer@jevexaai.com" });
    if (url.pathname === "/rest/v1/billing_orders" && options.method === "POST") {
      return Response.json([{ id: "ord_pf_101" }]);
    }
    if (url.pathname === "/rest/v1/billing_orders" && options.method === "PATCH") {
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_apply_safepay_payment") {
      capturedRpc = JSON.parse(options.body);
      return Response.json({ ok: true, status: "paid" });
    }
    return Response.json({}, { status: 404 });
  };

  const payfastEnv = {
    ...baseEnv,
    JEVEXA_PAYMENTS_ACTIVE: "true",
    PAYFAST_MERCHANT_ID: "10000100",
    PAYFAST_MERCHANT_KEY: "46f0cd694581a",
    PAYFAST_PASSPHRASE: "test-passphrase",
    PAYFAST_ENV: "sandbox"
  };

  try {
    // Paused by default when JEVEXA_PAYMENTS_ACTIVE is unset
    const pausedRes = await worker.fetch(new Request("https://jevexaai.com/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token" },
      body: JSON.stringify({ plan: "lite", cycle: "monthly", provider: "payfast" })
    }), { ...baseEnv, PAYFAST_MERCHANT_ID: "10000100", PAYFAST_MERCHANT_KEY: "46f0cd694581a" });
    assert.equal(pausedRes.status, 503);

    const res = await worker.fetch(new Request("https://jevexaai.com/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token" },
      body: JSON.stringify({ plan: "lite", cycle: "monthly", provider: "payfast" })
    }), payfastEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.provider, "payfast");
    assert.equal(data.checkoutActionUrl, "https://sandbox.payfast.co.za/eng/process");
    assert.equal(data.formFields.amount, "5.00");
    assert.equal(data.formFields.merchant_id, "10000100");
    assert.ok(typeof data.formFields.signature === "string" && data.formFields.signature.length === 32);

    // Reject invalid signature on PayFast ITN webhook
    const badWebhook = await worker.fetch(new Request("https://jevexaai.com/api/payfast/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        merchant_id: "10000100",
        m_payment_id: "ord_pf_101",
        payment_status: "COMPLETE",
        amount_gross: "5.00",
        signature: "00000000000000000000000000000000"
      }).toString()
    }), payfastEnv);
    assert.equal(badWebhook.status, 400);
    assert.equal(capturedRpc, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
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

  // 2. Pricing modal styling + paused checkout banner + digit wrap fix
  assert.match(stylesCss, /\.auth-modal\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(pricingHtml, /pricing-pause-notice/);
  assert.match(checkoutHtml, /Checkout Temporarily Paused/);
  assert.match(stylesCss, /\.amount\s*\{[\s\S]*?white-space:\s*nowrap/);

  // 3. Dedicated /security route & honest support & credit explainer
  assert.match(securityHtml, /Security &amp; <span class="gradient-text">Data Protection<\/span>/);
  assert.match(indexHtml, /1 Credit = 500 Tokens/);
  assert.match(indexHtml, /wa\.me\/923237776107/);
  assert.doesNotMatch(supportJs, /setTimeout\(async[\s\S]*?2000\)/);

  // 4. Analytics math (+6% / +15% / +25%), Social word-boundary snippet & no fake 96% Impact, Data Management cleanup
  assert.match(analyticsJs, /Math\.round\(revenue \* 1\.06\)/);
  assert.match(analyticsJs, /Math\.round\(revenue \* 1\.15\)/);
  assert.match(analyticsJs, /Math\.round\(revenue \* 1\.25\)/);
  assert.doesNotMatch(socialJs, /% Impact/);
  assert.match(socialJs, /formatTopicSnippet/);
  assert.match(dataMgmtJs, /Invalid email — kept for review/);
  assert.match(dataMgmtJs, /Incomplete phone number/);
  assert.match(dataMgmtJs, /Negative monetary value \(kept/);
});
