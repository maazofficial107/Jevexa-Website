import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";

// r161 remaining-work release:
// - M1: successful 0-credit workflow runs count toward the advertised
//   monthly run limit for the whole month (previously the quota claim
//   stopped counting after ~5 minutes, so deterministic scheduled runs
//   could reach ~2,880/month against a Free limit of 20).
// - L5: privacy policy discloses every genuinely-used provider.
// - Migration #46 guard permits #47 (20270101000100) so applying #47
//   first does not brick #46; README records #45 as applied.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USER_ID = "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1";
const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function harness({ monthlyRunCount = 0, countStatus = 200 } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    calls.push({ url, method, options });
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: USER_ID, email: "u@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" });
    }
    if (url.pathname.endsWith("/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if (url.pathname === "/rest/v1/user_credits") {
      return Response.json([{ plan: "free", balance: 100 }]);
    }
    if (url.pathname.endsWith("/jevexa_feature_quota_claim")) {
      return Response.json({ allowed: true, used: 0, claim_id: "33333333-4444-4555-8666-777777777777" });
    }
    if (url.pathname.endsWith("/jevexa_feature_quota_release")) {
      return Response.json({ released: true });
    }
    if (url.pathname === "/rest/v1/workflow_runs" && method === "GET") {
      if (countStatus !== 200) return Response.json({ message: "boom" }, { status: countStatus });
      return Response.json([{ id: "44444444-5555-4666-8777-888888888888" }], {
        headers: { "content-range": monthlyRunCount > 0 ? `0-0/${monthlyRunCount}` : "*/0" }
      });
    }
    if (url.pathname === "/rest/v1/workflow_runs" && method === "POST") {
      return Response.json([{ id: "55555555-6666-4777-8888-999999999999" }]);
    }
    throw new Error(`Unexpected request ${method} ${url.pathname}`);
  };
  return {
    calls,
    restore() { globalThis.fetch = originalFetch; }
  };
}

function runRequest() {
  return new Request("https://jevexa.test/api/workflows/run", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
    body: JSON.stringify({
      requestId: "66666666-7777-4888-8999-aaaaaaaaaaaa",
      name: "Deterministic check",
      inputData: { topic: "hello" },
      steps: [{ name: "Echo", type: "transform", config: { template: "Topic: {{input.topic}}" } }]
    })
  });
}

test("M1 r161: monthly completed/partial run count at the Free cap blocks with 429", async () => {
  const h = harness({ monthlyRunCount: 20 });
  try {
    const res = await worker.fetch(runRequest(), { ...baseEnv }, { waitUntil() {} });
    const body = await res.json();
    assert.equal(res.status, 429);
    assert.equal(body.code, "workflow_monthly_limit");
    assert.equal(body.monthlyLimit, 20);
    assert.equal(body.usedThisMonth, 20);
    // Blocked before execution: no run recorded.
    assert.equal(h.calls.filter(c => c.url.pathname === "/rest/v1/workflow_runs" && c.method === "POST").length, 0);
    // The count query is owner-scoped, month-scoped and status-scoped.
    const countCall = h.calls.find(c => c.url.pathname === "/rest/v1/workflow_runs" && c.method === "GET");
    assert.ok(countCall, "monthly run count query issued");
    assert.equal(countCall.url.searchParams.get("owner_id"), `eq.${USER_ID}`);
    assert.match(countCall.url.searchParams.get("status") || "", /completed/);
    assert.match(countCall.url.searchParams.get("status") || "", /partial/);
    assert.match(countCall.url.searchParams.get("created_at") || "", /^gte\./);
  } finally { h.restore(); }
});

test("M1 r161: below the monthly cap a deterministic run still succeeds free", async () => {
  const h = harness({ monthlyRunCount: 19 });
  try {
    const res = await worker.fetch(runRequest(), { ...baseEnv }, { waitUntil() {} });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.creditsUsed, 0);
    assert.equal(h.calls.filter(c => c.url.pathname === "/rest/v1/workflow_runs" && c.method === "POST").length, 1);
  } finally { h.restore(); }
});

test("M1 r161: count-query failure fails open to the atomic claim, never blocks the run", async () => {
  const h = harness({ countStatus: 500 });
  try {
    const res = await worker.fetch(runRequest(), { ...baseEnv }, { waitUntil() {} });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.ok(h.calls.some(c => c.url.pathname.endsWith("/jevexa_feature_quota_claim")),
      "atomic quota claim still enforced");
  } finally { h.restore(); }
});

test("L5 r161: privacy policy discloses genuinely-used providers only", () => {
  const privacy = fs.readFileSync(path.join(repoRoot, "privacy-policy.html"), "utf8");
  assert.match(privacy, /ExchangeRate-API/);
  assert.match(privacy, /currency-api/);
  assert.match(privacy, /Google Fonts/);
  assert.match(privacy, /jsDelivr/);
  assert.match(privacy, /OpenRouter[^<]*downstream|downstream[^<]*OpenRouter/i);
  // Unconnected Social Studio providers must never be listed as processors.
  assert.doesNotMatch(privacy, /Buffer|Hootsuite|Later\.com|Metricool/i);
  // Each disclosed provider is genuinely used in current code.
  const currency = fs.readFileSync(path.join(repoRoot, "currency.mjs"), "utf8");
  assert.match(currency, /open\.er-api\.com/);
  assert.match(currency, /cdn\.jsdelivr\.net\/npm\/@fawazahmed0\/currency-api/);
  const index = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  assert.match(index, /fonts\.googleapis\.com/);
  assert.match(index, /cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/);
});

test("r161/r164: migration #46 guard permits #47 and README records #45 + #46 applied", () => {
  const guard = fs.readFileSync(path.join(
    repoRoot, "supabase/migrations/20261231000600_team_invites_and_linked_members.sql"), "utf8");
  assert.match(guard, /20270101000100/,
    "#46 guard must permit the #47 version so #47-first does not brick #46");
  assert.doesNotMatch(guard, /version > '20261231000600'\) then\s*\n\s*raise exception 'A newer migration/,
    "old guard that bricks #46 after #47 must be gone");
  const readme = fs.readFileSync(path.join(repoRoot, "supabase/migrations/README.md"), "utf8");
  assert.match(readme, /#45 guest device\+IP claim\s+applied/i);
  assert.doesNotMatch(readme, /#45 \(guest device\+IP claim,[^)]*\) and #46 \(team invites,[^)]*\) are prepared, NOT/);
  assert.match(readme, /#46 team invites APPLIED 2027-01-01 in\s+r164/i);
  assert.doesNotMatch(readme, /#46[^\n]*NOT applied/i);
});
