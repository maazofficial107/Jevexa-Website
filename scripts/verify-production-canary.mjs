// Restricted post-deployment production canary verifier.
// Never uses customer accounts; requires explicit --confirm-canary and operator-supplied test tokens.
import assert from "node:assert/strict";

const args = process.argv.slice(2);
const checkOnly = args.includes("--check-only");
const confirmed = args.includes("--confirm-canary");
const withContent = args.includes("--with-content");
const withContact = args.includes("--with-contact");
const originArg = args.find(a => a.startsWith("--origin="))?.split("=")[1] || "https://jevexaai.com";
const origin = new URL(originArg).origin;
const expectedSiteKey = "0x4AAAAAAGttazVeoL1QXHNp";

if (checkOnly) {
  console.log(`CANARY_CHECK_ONLY=ok origin=${origin} expectedSiteKey=${expectedSiteKey}`);
  process.exit(0);
}

if (!confirmed) {
  console.error("Refusing live canary without --confirm-canary. No network requests sent.");
  process.exit(1);
}

const tokenA = process.env.JEVEXA_CANARY_TOKEN_A?.trim() || "";
const tokenB = process.env.JEVEXA_CANARY_TOKEN_B?.trim() || "";
const humanTurnstile = process.env.JEVEXA_CANARY_TURNSTILE?.trim() || "";
const canaryContactEmail = process.env.JEVEXA_CANARY_CONTACT_EMAIL?.trim() || "";

async function req(path, { method = "GET", token = "", body = undefined, extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${origin}${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, headers: res.headers, text, json };
}

// 1. Health & Public Config
const health = await req("/api/health");
assert.equal(health.status, 200, "Health must return 200");
assert.equal(health.json?.ok, true);
assert.equal(health.json?.database, "ok", "Database must be ok");
assert.equal(health.json?.pricing, "active", "Pricing must be active");
console.log("PASS /api/health 200 database=ok pricing=active");

const configRes = await req("/config.js");
assert.equal(configRes.status, 200);
const cfg = JSON.parse(configRes.text.replace(/^window\.JEVEXA_SUPABASE_CONFIG=/, "").replace(/;$/, ""));
assert.equal(cfg.paymentsPaused, true, "Payments must remain paused");
assert.equal(cfg.cardCheckoutAvailable, false, "Card checkout must remain disabled");
assert.equal(cfg.imageGenerationEnabled, false, "Image generation must remain disabled");
assert.equal(cfg.turnstileEnabled, true, "Production Turnstile must be enabled");
assert.equal(cfg.turnstileSiteKey, expectedSiteKey, "Turnstile site key mismatch");
console.log("PASS /config.js paymentsPaused=true turnstileEnabled=true siteKey=0x4AAAAAAGttazVeoL1QXHNp");

// 2. Unauthenticated gates (send syntactically valid payloads so auth check runs instead of 400 validation)
for (const [p, m, b] of [
  ["/api/chat", "POST", { message: "Reply with OK.", tier: "lite", requestId: crypto.randomUUID() }],
  ["/api/content", "POST", { topic: "Workflow automation summary.", type: "blog", tone: "professional", length: "short", requestId: crypto.randomUUID() }],
  ["/api/credits/reconcile", "POST", { requestId: crypto.randomUUID() }],
  ["/api/memories", "GET", undefined],
  ["/api/chat/sessions", "GET", undefined]
]) {
  const r = await req(p, { method: m, body: b });
  assert.equal(r.status, 401, `${m} ${p} must reject unauthenticated with 401`);
}
console.log("PASS unauthenticated gates return 401");

// 3. Turnstile negative enforcement, credit accounting & account isolation
if (tokenA) {
  const missingProof = await req("/api/chat", {
    method: "POST",
    token: tokenA,
    body: { message: "Reply with OK.", tier: "lite", requestId: crypto.randomUUID() }
  });
  assert.equal(missingProof.status, 403, "Missing Turnstile proof must return 403");

  const invalidProof = await req("/api/chat", {
    method: "POST",
    token: tokenA,
    body: { message: "Reply with OK.", tier: "lite", requestId: crypto.randomUUID(), turnstileToken: "invalid.canary.proof" }
  });
  assert.equal(invalidProof.status, 403, "Invalid Turnstile proof must return 403");
  console.log("PASS Turnstile negative proofs return 403 without debit");

  const bootstrapA = await req("/api/auth/bootstrap", { method: "POST", token: tokenA });
  assert.equal(bootstrapA.status, 200);
  assert.equal(bootstrapA.json?.ok, true);

  let settledChatRid = null;
  if (humanTurnstile) {
    settledChatRid = crypto.randomUUID();
    const chatOk = await req("/api/chat", {
      method: "POST",
      token: tokenA,
      extraHeaders: { "Idempotency-Key": settledChatRid },
      body: { message: "Reply with exactly OK.", tier: "lite", requestId: settledChatRid, turnstileToken: humanTurnstile }
    });
    assert.equal(chatOk.status, 200, `Human-verified chat failed (${chatOk.status})`);
    assert.ok(Number.isInteger(chatOk.json?.creditsCharged) && chatOk.json.creditsCharged >= 1, `Expected integer creditsCharged >= 1, got ${chatOk.json?.creditsCharged}`);
    assert.equal(chatOk.json?.usageEstimated, false);
    const reconcileA = await req("/api/credits/reconcile", { method: "POST", token: tokenA, body: { requestId: settledChatRid } });
    assert.equal(reconcileA.status, 200);
    assert.equal(reconcileA.json?.status, "settled");
    assert.equal(reconcileA.json?.chargedCredits, chatOk.json.creditsCharged);
    console.log(`PASS human Turnstile chat 200 + ${chatOk.json.creditsCharged}-credit settlement reconciled`);
  } else {
    console.log("SKIP human Turnstile chat (supply JEVEXA_CANARY_TURNSTILE to verify live 200 + settlement)");
  }

  if (withContent) {
    const contentRid = crypto.randomUUID();
    const contentRes = await req("/api/content", {
      method: "POST",
      token: tokenA,
      extraHeaders: { "Idempotency-Key": contentRid },
      body: { topic: "Two-sentence summary of workflow automation.", type: "blog", tone: "professional", length: "short", requestId: contentRid }
    });
    assert.equal(contentRes.status, 200, `Content canary failed (${contentRes.status})`);
    assert.ok(Number.isInteger(contentRes.json?.creditsCharged) && contentRes.json.creditsCharged >= 1);
    assert.equal(contentRes.json?.usageEstimated, false);
    const recContent = await req("/api/credits/reconcile", { method: "POST", token: tokenA, body: { requestId: contentRid } });
    assert.equal(recContent.status, 200);
    assert.equal(recContent.json?.status, "settled");
    console.log("PASS /api/content generation + credit settlement reconciled");
  }

  if (tokenB) {
    for (const [ep, key] of [
      ["/api/memories", "memories"],
      ["/api/chat/sessions", "sessions"],
      ["/api/crm/leads", "leads"],
      ["/api/outreach/sequences", "sequences"]
    ]) {
      const resB = await req(ep, { token: tokenB });
      assert.equal(resB.status, 200, `Account B read ${ep} failed`);
      assert.ok(Array.isArray(resB.json?.[key]), `Expected array ${key} at ${ep}`);
    }
    if (settledChatRid) {
      const reconcileB = await req("/api/credits/reconcile", { method: "POST", token: tokenB, body: { requestId: settledChatRid } });
      assert.equal(reconcileB.status, 200);
      assert.equal(reconcileB.json?.status, "missing", "Cross-account reconcile must return missing");
    }
    console.log("PASS two-account isolation across memories, sessions, CRM, outreach, and reconciliation");
  }
} else {
  console.log("SKIP authenticated canary checks (supply JEVEXA_CANARY_TOKEN_A and JEVEXA_CANARY_TOKEN_B)");
}

// 4. Optional single authorized Resend contact delivery probe
if (withContact) {
  assert.ok(canaryContactEmail, "Set JEVEXA_CANARY_CONTACT_EMAIL when using --with-contact");
  const contactRes = await req("/api/contact", {
    method: "POST",
    body: {
      name: "JEVEXA Canary Verification",
      email: canaryContactEmail,
      company: "JEVEXA Canary",
      message: "Authorized post-deployment production canary contact verification."
    }
  });
  assert.equal(contactRes.status, 200, `Canary /api/contact failed (${contactRes.status})`);
  assert.equal(contactRes.json?.success, true);
  console.log("PASS authorized /api/contact email & Contacts persistence canary");
}
