import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import worker from "../worker.js";
import { calculateUsageCredits, computeCreditsExact } from "../credit-policy.mjs";
import { matchProducts } from "../polar.mjs";

const SUPABASE_URL = "https://byopcuspgnhwsrmsxqvm.supabase.co";
const POLAR_SECRET_BYTES = randomBytes(32);
const baseEnv = {
  SUPABASE_URL,
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  JEVEXA_ADMIN_EMAIL: "admin@jevexaai.com",
  JEVEXA_ADMIN_REQUIRE_AAL2: "log", // explicit: r176 prod-unset enforces
  POLAR_ENABLED: "true",
  POLAR_ACCESS_TOKEN: "polar-access-fixture",
  POLAR_WEBHOOK_SECRET: "whsec_" + POLAR_SECRET_BYTES.toString("base64"),
  TURNSTILE_PRODUCTION_ENABLED: "true",
  TURNSTILE_ENABLED: "true",
  TURNSTILE_SITE_KEY: "site-key-fixture",
  TURNSTILE_SECRET_KEY: "secret-key-fixture",
  GROQ_API_KEY: "groq-fixture",
  GEMINI_API_KEY: "gemini-fixture"
};

function signPolar(raw, id = randomUUID()) {
  const ts = String(Math.floor(Date.now() / 1000));
  const mac = createHmac("sha256", POLAR_SECRET_BYTES).update(`${id}.${ts}.${raw}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${mac}` };
}

// Reference implementation matching SQL public.jevexa_calc_credits exactly.
function sqlExactCredits(tokens, rateTenths, addOns = 0) {
  const num = BigInt(Math.max(0, tokens)) * BigInt(rateTenths);
  const roundedHundredths = (num + 50n) / 100n;
  const total = roundedHundredths + BigInt(addOns) * 100n;
  return Number(total < 10n ? 10n : total) / 100;
}

test("CR-01: exact integer-scaled credit rounding matches PostgreSQL numeric across Core, Pro, Max and Ultra boundaries", () => {
  const tiers = [
    ["lite", 10],
    ["pro", 25],
    ["max", 50],
    ["ultra", 80]
  ];
  const boundaryTokens = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 41, 42, 43,
    94, 95, 96, 100, 101, 104, 105, 106, 114, 115, 116,
    250, 255, 500, 999, 1000, 1001, 1005, 1234, 4999, 5000,
    12345, 50000, 199999, 200000
  ];
  for (const [tier, tenths] of tiers) {
    for (const tokens of boundaryTokens) {
      for (const addOns of [0, 1, 2, 3]) {
        const expected = sqlExactCredits(tokens, tenths, addOns);
        assert.equal(
          computeCreditsExact(tokens, tier, addOns),
          expected,
          `computeCreditsExact mismatch for tier=${tier}, tokens=${tokens}, addOns=${addOns}`
        );
        const calc = calculateUsageCredits({
          tier,
          totalTokens: tokens,
          searches: addOns === 2 ? 1 : 0,
          documents: addOns === 1 ? 1 : (addOns === 3 ? 1 : 0),
          generatedImages: addOns === 3 ? 1 : 0,
          executed: true
        });
        // addOns=3 = document +1 and one generated image. Image
        // generation settles EXACTLY flat Standard 12 (owner-approved
        // 2026-12-26): tokens x multiplier and the document add-on
        // never stack on top, at any tier/token boundary.
        const calcExpected = addOns === 3 ? 12 : expected;
        assert.equal(calc.credits, calcExpected, `calculateUsageCredits mismatch for tier=${tier}, tokens=${tokens}, addOns=${addOns}`);
        if (addOns === 3) {
          assert.equal(calc.totalTokens, 0, `flat image totalTokens tier=${tier}, tokens=${tokens}`);
          assert.equal(calc.providerTokens, tokens, `flat image providerTokens tier=${tier}, tokens=${tokens}`);
          assert.equal(calc.extraSurcharge, 12);
          assert.equal(calc.attachmentSurcharge, 0);
        }
      }
    }
  }
  // Half-way cases where binary float toFixed(2) historically drifted downward (0.105 -> "0.10")
  assert.equal(computeCreditsExact(105, "lite", 0), 0.11);
  assert.equal(computeCreditsExact(42, "pro", 0), 0.11);
  assert.equal(calculateUsageCredits({ tier: "pro", totalTokens: 42, executed: false }).credits, 0);
});

test("CR-02, HI-01, HI-02, HI-08, HI-11, ME-01, ME-02, ME-11: follow-up migration SQL covers all required invariants", () => {
  const migPath = "supabase/migrations/20261221000400_phase1_rounding_refunds_disputes_and_hygiene.sql";
  assert.equal(existsSync(migPath), true);
  const sql = readFileSync(migPath, "utf8");
  assert.match(sql, /public\.jevexa_calc_credits/i);
  assert.match(sql, /create table if not exists public\.polar_boost_events/i);
  assert.match(sql, /from public\.polar_boost_checkouts/i);
  assert.match(sql, /if v_kind = 'list_open_alerts' then[\s\S]*?if v_event_id is null then/i);
  assert.match(sql, /dispute\.updated/);
  assert.match(sql, /public\.jevexa_provision_welcome_wallet/i);
  assert.match(sql, /trg_user_files_enforce_quota/i);
  assert.match(sql, /public\.jevexa_check_workspace_fk_integrity/i);
  for (const key of [
    "ai_chat", "ai_chat_pro", "ai_chat_max", "ai_chat_ultra",
    "content_generation", "email_outreach", "mini_crm",
    "document_ocr", "social_assistant", "business_analytics",
    "workflow_automation", "data_management"
  ]) {
    assert.ok(sql.includes(`'${key}'`), `Missing canonical service pricing key ${key}`);
  }
  const readme = readFileSync("supabase/migrations/README.md", "utf8");
  assert.match(readme, /20261221000400_phase1_rounding_refunds_disputes_and_hygiene\.sql/);
});

test("HI-02 & HI-11: admin billing alerts listing needs no event_id, and dispute.updated routes status cleanly", async t => {
  const adjustPayloads = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = new URL(url);
    if (u.pathname === "/auth/v1/user") {
      return Response.json({ id: randomUUID(), email: "admin@jevexaai.com", email_confirmed_at: new Date().toISOString() });
    }
    if (u.pathname === "/rest/v1/rpc/jevexa_polar_adjust") {
      const { p } = JSON.parse(init.body || "{}");
      adjustPayloads.push(p);
      if (p.kind === "list_open_alerts") return Response.json({ ok: true, alerts: [] });
      return Response.json({ ok: true, dispute_status: p.dispute_status });
    }
    return Response.json({ ok: true });
  });

  const alertsRes = await worker.fetch(new Request("https://jevexaai.com/api/admin/billing-alerts?limit=25", {
    method: "GET",
    headers: { Authorization: "Bearer admin-jwt" }
  }), baseEnv);
  assert.equal(alertsRes.status, 200);
  const listCall = adjustPayloads.find(p => p.kind === "list_open_alerts");
  assert.ok(listCall);
  assert.equal(listCall.limit, 25);
  assert.equal(listCall.event_id, undefined);

  const disputeRaw = JSON.stringify({
    api_version: "2026-10",
    timestamp: new Date().toISOString(),
    type: "dispute.updated",
    data: {
      id: randomUUID(),
      order_id: randomUUID(),
      subscription_id: randomUUID(),
      status: "won",
      amount: 1500,
      customer: { external_id: randomUUID() }
    }
  });
  const disputeRes = await worker.fetch(new Request("https://jevexaai.com/api/webhooks/polar", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...signPolar(disputeRaw) },
    body: disputeRaw
  }), baseEnv);
  assert.equal(disputeRes.status, 200);
  const disputeCall = adjustPayloads.find(p => p.kind === "dispute.updated");
  assert.ok(disputeCall);
  assert.equal(disputeCall.dispute_status, "won");
});

test("HI-03: daily/monthly feature quota enforcement blocks OCR, Social, Analytics, and Workflows with 429 at limit", async t => {
  const userId = randomUUID();
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = new URL(url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: userId, email: "u@example.test" });
    if (u.pathname === "/rest/v1/rpc/jevexa_feature_quota_claim") {
      // enforceFeatureQuota claims atomically via this RPC first; at the
      // limit it returns allowed:false and the handler answers 429.
      return Response.json({ allowed: false, used: 20, count: 20, remaining: 0 });
    }
    if (u.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (u.pathname === "/rest/v1/credit_transactions") {
      // Return 20 usage rows (hits free OCR=3, Social=5, Analytics=3, Workflows=20 limits)
      return Response.json(Array.from({ length: 20 }, (_, i) => ({ id: i + 1 })));
    }
    if (u.pathname === "/rest/v1/credit_reservations") return Response.json([]);
    throw new Error("Should not reach reserve/provider when quota exceeded: " + u.pathname);
  });

  const headers = { "Content-Type": "application/json", Authorization: "Bearer user-jwt" };
  // r150 local-first: pasted text parses locally at 0 credits and does
  // not burn daily quota, even when the Vision quota is exhausted.
  // The paid Vision quota leg (real image file) follows below.
  const localOcrRes = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
    method: "POST", headers, body: JSON.stringify({ requestId: randomUUID(), documentType: "invoice", documentText: "Invoice 1 Total $10", currency: "USD" })
  }), baseEnv);
  assert.equal(localOcrRes.status, 200);
  const localOcrBody = await localOcrRes.json();
  assert.equal(localOcrBody.local_extraction, true);
  assert.equal(localOcrBody.charged_credits, 0);
  // Paid Vision OCR (attached file) is still quota-blocked at the limit.
  const ocrRes = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
    method: "POST", headers, body: JSON.stringify({ requestId: randomUUID(), documentType: "invoice", fileName: "invoice.png", fileData: "data:image/png;base64,iVBORw0KGgo=", currency: "USD" })
  }), baseEnv);
  assert.equal(ocrRes.status, 429);
  assert.equal((await ocrRes.json()).code, "ocr_daily_limit");

  const socialRes = await worker.fetch(new Request("https://jevexaai.com/api/social/generate", {
    method: "POST", headers, body: JSON.stringify({ requestId: randomUUID(), platform: "linkedin", topic: "Launch announcement" })
  }), baseEnv);
  assert.equal(socialRes.status, 429);
  assert.equal((await socialRes.json()).code, "social_daily_limit");

  const analyticsRes = await worker.fetch(new Request("https://jevexaai.com/api/analytics/report", {
    method: "POST", headers, body: JSON.stringify({ requestId: randomUUID(), businessType: "saas", timeframe: "30d", metrics: { revenue: 1000, expenses: 500 } })
  }), baseEnv);
  assert.equal(analyticsRes.status, 429);
  assert.equal((await analyticsRes.json()).code, "analytics_daily_limit");

  const wfRes = await worker.fetch(new Request("https://jevexaai.com/api/workflows/run", {
    method: "POST", headers, body: JSON.stringify({ requestId: randomUUID(), steps: [{ type: "ai", name: "Summarize", config: { task: "summarize", instruction: "Summarize the input." } }], inputData: { text: "hello" } })
  }), baseEnv);
  assert.equal(wfRes.status, 429);
  assert.equal((await wfRes.json()).code, "workflow_monthly_limit");
});

test("HI-06, LO-01, LO-02, LO-03, LO-04, LO-06, HI-07, HI-09: routing, portal, privacy, pricing, and package metadata", () => {
  const workerSrc = readFileSync("worker.js", "utf8");
  assert.match(workerSrc, /GEMINI_FLAGSHIP_MODELS\s*=\s*Object\.freeze\(\["gemini-4-carbon"/);
  assert.doesNotMatch(workerSrc, /GEMINI_FLAGSHIP_MODELS\s*=.*"gemini-4-argon"/);
  assert.match(workerSrc, /March 15, 2027/);

  const navAuth = readFileSync("nav-auth.js", "utf8");
  assert.match(navAuth, /\/api\/billing\/polar\/portal/);
  assert.match(navAuth, /Manage Subscription/);

  const scriptSrc = readFileSync("script.js", "utf8");
  assert.match(scriptSrc, /openPolarBillingPortal/);
  assert.match(scriptSrc, /Manage Subscription/);

  const pricing = readFileSync("pricing.html", "utf8");
  assert.match(pricing, /data-billing="monthly" aria-pressed="true"/);
  assert.match(pricing, /data-billing="annual" aria-pressed="false"/);
  assert.doesNotMatch(pricing, /278\.40|470\.40/);
  assert.match(pricing, /Annual: \$278\/yr billed yearly/); assert.match(pricing, /Annual: \$470\/yr billed yearly/);
  assert.match(pricing, /3\.5 MB/);

  const privacy = readFileSync("privacy-policy.html", "utf8");
  assert.match(privacy, /90 days/);
  assert.match(privacy, /2 days/);
  assert.match(privacy, /id="cookies"/);

  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.match(pkg.description, /10-tool AI SaaS platform/i);
});

test("HI-10: scheduled cleanup runs reservation sweep, R2 deletes, and rate-limit prune even when Polar tick fails", async t => {
  const called = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = new URL(url);
    called.push(u.pathname);
    if (u.pathname.endsWith("/jevexa_polar")) {
      return Response.json({ ok: false }, { status: 500 });
    }
    if (u.pathname.endsWith("/jevexa_user_files_pending_deletes")) return Response.json([]);
    return Response.json({ ok: true });
  });
  let d1Batched = false;
  const scheduledEnv = {
    ...baseEnv,
    FILES_BUCKET: { delete: async () => {} },
    DB: {
      prepare: () => ({ bind: () => ({}), all: async () => ({ results: [] }) }),
      batch: async () => { d1Batched = true; return []; }
    }
  };
  // r162 D1 quota fix: the D1 prune is hourly-gated (UTC minute 0), so
  // this tick uses a minute-0 scheduledTime; cleanup isolation from a
  // Polar failure is unchanged.
  const onHour = new Date();
  onHour.setUTCSeconds(0, 0);
  onHour.setUTCMinutes(0);
  await assert.rejects(
    () => worker.scheduled({ scheduledTime: onHour.getTime() }, scheduledEnv),
    /Polar credit refresh failed/
  );
  assert.ok(called.some(p => p.endsWith("/jevexa_polar")));
  assert.ok(called.some(p => p.endsWith("/jevexa_credit_sweep_expired")));
  assert.ok(called.some(p => p.endsWith("/jevexa_user_files_pending_deletes")));
  assert.ok(called.some(p => p.endsWith("/jevexa_rate_limits_prune")));
  assert.equal(d1Batched, true);
  // Off-hour tick: other cleanup still runs, D1 prune is gated out.
  d1Batched = false;
  const offHour = new Date(onHour);
  offHour.setUTCMinutes(37);
  await assert.rejects(
    () => worker.scheduled({ scheduledTime: offHour.getTime() }, scheduledEnv),
    /Polar credit refresh failed/
  );
  assert.equal(d1Batched, false, "off-hour tick must not run the D1 prune (r162)");
});

test("ME-03/F5: guest try claimed before inference and released on provider failure (net zero)", async t => {
  const rpcTools = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = new URL(url);
    if (u.hostname === "challenges.cloudflare.com") {
      return Response.json({ success: true, hostname: "jevexaai.com", action: "chat",
        challenge_ts: new Date().toISOString() });
    }
    // Migration #43 not applied: v2 claim/release are missing (PGRST202),
    // so the Worker falls back to the IP-only v1 RPCs asserted below.
    if (u.pathname === "/rest/v1/rpc/jevexa_guest_limit_v2"
      || u.pathname === "/rest/v1/rpc/jevexa_guest_release_v2") {
      return Response.json({ code: "PGRST202",
        message: "Could not find the function in the schema cache" }, { status: 404 });
    }
    if (u.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    if (u.pathname === "/rest/v1/rpc/jevexa_guest_limit") {
      const { p_tool } = JSON.parse(init.body || "{}");
      rpcTools.push(p_tool);
      return Response.json({ chat: 1, content: 0, startedAt: Date.now() });
    }
    if (u.pathname === "/rest/v1/rpc/jevexa_guest_release") {
      const { p_tool } = JSON.parse(init.body || "{}");
      rpcTools.push(`release:${p_tool}`);
      return Response.json({ ok: true, released: true });
    }
    return Response.json({ error: { message: "provider down" } }, { status: 503 });
  });

  const res = await worker.fetch(new Request("https://jevexaai.com/api/guest/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.12" },
    body: JSON.stringify({ message: "explain gravity briefly", turnstileToken: "valid-token" }) // r170: pure greetings use deterministic fast-path
  }), baseEnv);
  assert.equal(res.status, 503);
  assert.deepEqual(rpcTools, ["chat", "release:chat"], "Claim before inference, release on provider failure: net zero tries burned");
});

test("ME-09: matchProducts isolates drifted products without dropping healthy plans", () => {
  const goodLite = {
    id: randomUUID(), is_archived: false, is_recurring: true,
    recurring_interval: "month", recurring_interval_count: 1,
    prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 500 }]
  };
  const driftedPro = {
    id: randomUUID(), is_archived: false, is_recurring: true,
    recurring_interval: "month", recurring_interval_count: 1,
    prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 9999 }]
  };
  const matched = matchProducts([goodLite, driftedPro], { lite_monthly: goodLite.id, pro_monthly: driftedPro.id });
  assert.ok(matched.lite_monthly);
  assert.equal(matched.pro_monthly, undefined);
});
