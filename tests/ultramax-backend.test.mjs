import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import worker, { generateContextualSupportResponse } from "../worker.js";
import { PLANS_TRUTH, BOOST_PACKS } from "../studio-truth.mjs";
import { recordWorkerError, normalizeErrorRoute } from "../telemetry.mjs";

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const fmt = n => n.toLocaleString("en-US");

// Regression: seat/reasoning/search questions for a named plan must get the
// deterministic truth answer (previously they fell through to the LLM, which
// invented e.g. "2 seats, Core+Pro" for Pro).
test("ultramax: worker support seat/reasoning/search answers match PLANS_TRUTH for every plan", () => {
  for (const plan of Object.values(PLANS_TRUTH)) {
    for (const q of [
      `How many seats does the ${plan.name} plan have?`,
      `What reasoning does ${plan.name} include?`,
      `How much web search does ${plan.name} get?`,
      `${plan.name} plan price and credits?`
    ]) {
      const a = generateContextualSupportResponse(q).replaceAll("**", "");
      assert.ok(a.includes((plan.key === "ultra"
      ? "250 roster entries (not 250 login accounts"
      : `${plan.teamSeats} team seats (owner included)`)), `${q} -> seats: ${a}`);
      assert.ok(a.includes(plan.engines.split(" & ")[0]), `${q} -> engines: ${a}`);
      const credits = plan.key === "free" ? plan.welcomeCredits : plan.monthlyCredits;
      assert.ok(a.includes(fmt(credits)), `${q} -> credits: ${a}`);
      if (plan.webSearchDailyLimit > 0) {
        assert.ok(a.includes(`${plan.webSearchDailyLimit} requests/day`), `${q} -> search: ${a}`);
        assert.ok(a.includes("+2 credits per search query"), `${q} -> search cost stays +2: ${a}`);
      } else {
        assert.ok(/Web Search not included/.test(a), `${q} -> search locked: ${a}`);
      }
    }
    // Reasoning ceiling wording per plan.
    const reasoning = { free: "Instant & Low", lite: "Medium", pro: "High", max: "High", ultra: "Extended" }[plan.key];
    assert.ok(
      generateContextualSupportResponse(`What reasoning does ${plan.name} include?`).includes(reasoning),
      `${plan.name} reasoning ${reasoning}`
    );
  }
  // The exact invented answer must never appear for Pro.
  const pro = generateContextualSupportResponse("How many seats does Pro have?");
  assert.ok(!/\b2 seats\b/.test(pro) && pro.includes("15 team seats (owner included)"));
});

test("ultramax: worker support Roman Urdu seat answers match truth", () => {
  const pro = generateContextualSupportResponse("Pro plan mein kitni seats hain?");
  assert.ok(pro.includes("Team seats: 15 (owner included)"), pro);
  assert.ok(pro.includes("3,500"), pro);
  const ultra = generateContextualSupportResponse("Ultra mein kitni seats hain aur reasoning kya hai?");
  assert.ok(ultra.includes("Roster entries: 250 (250 login accounts nahi"), ultra);
  assert.ok(ultra.includes("Extended"), ultra);
  const free = generateContextualSupportResponse("Free plan mein kitni seats hain?");
  assert.ok(free.includes("Team seats: 3 (owner included)"), free);
});

test("ultramax: Boost answer values unchanged (750/$5, 2000/$10, 5500/$25, never expires while active)", () => {
  const a = generateContextualSupportResponse("What are the Boost top-up packs?");
  for (const pack of Object.values(BOOST_PACKS)) {
    assert.ok(a.includes(fmt(pack.credits)), a);
    assert.ok(a.includes(`$${pack.cents / 100}`), a);
  }
  assert.ok(/never expire while your account is active/.test(a), a);
});

function loadSupportPricingReply() {
  const sandbox = {
    window: {},
    document: { readyState: "complete", getElementById: () => null, addEventListener: () => {} },
    navigator: { onLine: true },
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(read("support.js"), sandbox);
  assert.equal(typeof sandbox.window.JEVEXA_SUPPORT_PRICING_REPLY, "function");
  return sandbox.window.JEVEXA_SUPPORT_PRICING_REPLY;
}

test("ultramax: support.js local fallback seat/reasoning/search answers match PLANS_TRUTH", () => {
  const reply = loadSupportPricingReply();
  for (const plan of Object.values(PLANS_TRUTH)) {
    for (const q of [
      `How many seats does the ${plan.name} plan have?`,
      `What reasoning tier does ${plan.name} include?`,
      `${plan.name} web search limit?`
    ]) {
      const a = reply(q);
      assert.ok(a, `no deterministic answer for: ${q}`);
      // Owner truth r164: team seats per tier; Ultra = 250 roster entries.
      assert.ok(a.includes(plan.key === "ultra"
        ? "Roster entries: 250 (not 250 login accounts; credits stay in the owner wallet)"
        : `Team seats: ${plan.teamSeats} (owner included; credits stay in the owner wallet)`), `${q} -> ${a}`);
      if (plan.webSearchDailyLimit > 0) {
        assert.ok(a.includes(`Live Web Search: ${plan.webSearchDailyLimit}/day (+2 credits per search query (a reply may run several))`), `${q} -> ${a}`);
      } else {
        assert.ok(/Live Web Search not included/.test(a), `${q} -> ${a}`);
      }
    }
  }
  const ru = reply("Pro mein kitni seats hain?");
  assert.ok(ru.includes("Team seats: 15 (owner shamil hai"), ru);
});

test("ultramax: /api/health never reports ok:true when database is degraded/unconfigured", async () => {
  const originalFetch = globalThis.fetch;
  const prodEnv = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production"
  };
  try {
    // Unconfigured outside production: honest payload, liveness HTTP 200.
    // (Runs first: a healthy payload is cached for 45s by design.)
    const unconfigured = await worker.fetch(new Request("https://jevexaai.com/api/health"), {});
    const unconfiguredBody = await unconfigured.json();
    assert.equal(unconfiguredBody.ok, false);
    assert.equal(unconfiguredBody.status, "degraded");
    assert.equal(unconfigured.status, 200);

    // Degraded DB ping in production: ok:false + 503 for uptime monitors.
    globalThis.fetch = async () => Response.json({ error: "down" }, { status: 500 });
    const degraded = await worker.fetch(new Request("https://jevexaai.com/api/health"), prodEnv);
    const degradedBody = await degraded.json();
    assert.equal(degraded.status, 503);
    assert.equal(degradedBody.ok, false);
    assert.equal(degradedBody.status, "degraded");
    assert.deepEqual(Object.keys(degradedBody).sort(), ["ok", "status", "time"]); // r98j minimal public health

    // Healthy DB: ok:true + 200 (existing contract preserved).
    globalThis.fetch = async () => Response.json([{ service_key: "ai_chat" }]);
    const healthy = await worker.fetch(new Request("https://jevexaai.com/api/health"), prodEnv);
    const healthyBody = await healthy.json();
    assert.equal(healthy.status, 200);
    assert.equal(healthyBody.ok, true);
    assert.equal(healthyBody.status, "ok");
    assert.deepEqual(Object.keys(healthyBody).sort(), ["ok", "status", "time"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ultramax: structured error telemetry carries no PII/secrets and throttles repeats", () => {
  const lines = [];
  const originalError = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  try {
    const err = new Error("failed for user@example.com with Bearer secret-token");
    assert.equal(recordWorkerError({
      category: "billing_webhook_failure",
      route: "/api/webhooks/polar?token=secret",
      status: 502,
      error: err
    }), true);
    // Same category+route within the throttle window is suppressed.
    assert.equal(recordWorkerError({ category: "billing_webhook_failure", route: "/api/webhooks/polar", status: 502 }), false);
  } finally {
    console.error = originalError;
  }
  assert.equal(lines.length, 1);
  const payload = JSON.parse(lines[0]);
  assert.equal(payload.type, "worker_error");
  assert.equal(payload.category, "billing_webhook_failure");
  assert.equal(payload.route, "/api/webhooks/polar");
  assert.equal(payload.status, 502);
  assert.equal(payload.errorName, "Error");
  assert.ok(!lines[0].includes("user@example.com") && !lines[0].includes("secret"), lines[0]);
  assert.equal(normalizeErrorRoute("/api/team/9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1?x=1"), "/api/team/:id");
});

test("ultramax: admin contacts query narrows columns (no select=*)", () => {
  const w = read("worker.js");
  assert.ok(!w.includes("/rest/v1/Contacts?select=*"), "Contacts select=* over-fetch must be gone");
  assert.ok(w.includes("/rest/v1/Contacts?select=name,email,phone,message,created_at"));
});

test("ultramax: turnstile script load retries with backoff, re-injects, exposes proactive state", () => {
  const t = read("turnstile.js");
  assert.match(t, /loadAttempts: 3/);
  assert.match(t, /TURNSTILE_LOAD_BACKOFF_MS = \[400, 1200\]/);
  assert.match(t, /script\.remove\(\)/); // failed element removed before re-inject
  assert.match(t, /turnstileLoader = null/); // next action retries from scratch
  assert.match(t, /export function getTurnstileLoadState/);
  assert.match(t, /JEVEXA_TURNSTILE_STATE/);
  assert.match(t, /jevexa:turnstile-state/);
  assert.match(t, /addEventListener\('online'/);
  assert.match(t, /disable ad-blocker for this site/); // clear user copy
});
