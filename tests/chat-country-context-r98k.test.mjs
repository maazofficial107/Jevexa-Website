import { settledUsage } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

const userId = "22222222-2222-4222-8222-222222222222";
const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  GROQ_API_KEY: "gsk_unit_test_fixture_not_real"
};

function makeReq(body, country) {
  const reqId = crypto.randomUUID();
  const req = new Request("https://jevexaai.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer unit-token",
      "Idempotency-Key": reqId
    },
    body: JSON.stringify({ requestId: reqId, tier: "lite", thinkingLevel: "low", ...body })
  });
  if (country !== undefined) {
    Object.defineProperty(req, "cf", { value: { country } });
  }
  return req;
}

async function capturePrompts(cases) {
  const prompts = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "pro", balance: 500 }]);
    if (url.pathname === "/rest/v1/jevexa_service_pricing") {
      return Response.json([{ fixed_credits: 1, enabled: true, integration_status: "available" }]);
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 499 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options, 500);
    if (url.hostname === "api.groq.com") {
      prompts.push(JSON.parse(options.body).messages[0].content);
      return Response.json({
        choices: [{ message: { content: "Jawab hazir hai." } }],
        usage: { total_tokens: 40 }
      });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  };
  try {
    for (const c of cases) {
      const res = await worker.fetch(makeReq(c.body, c.country), baseEnv);
      assert.equal(res.status, 200, c.label);
      const data = await res.json();
      assert.ok(!("country" in data) && !("countryCode" in data), "country never returned to client");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  return prompts;
}

test("r98k country-aware: PK/IN/US defaults, unknown neutral, explicit other country wins, body spoof ignored", async () => {
  const prompts = await capturePrompts([
    { label: "PK", country: "PK", body: { message: "police ka number kya hai?" } },
    { label: "IN", country: "IN", body: { message: "police ka number kya hai?" } },
    { label: "US", country: "US", body: { message: "what is the police number?" } },
    { label: "unknown", country: undefined, body: { message: "what is the police number?" } },
    { label: "XX", country: "XX", body: { message: "what is the police number?" } },
    { label: "override", country: "PK", body: { message: "UK mein police ka number kya hai?" } },
    { label: "spoof", country: "PK", body: { message: "police ka number?", country: "US", customSettings: { country: "US" } } }
  ]);
  assert.match(prompts[0], /Pakistan \(PK\)/);
  assert.match(prompts[0], /emergency\/police numbers/);
  assert.match(prompts[1], /India \(IN\)/);
  assert.ok(!prompts[1].includes("Pakistan (PK)"));
  assert.match(prompts[2], /United States \(US\)/);
  assert.match(prompts[3], /country is unknown/);
  assert.match(prompts[3], /Never silently assume the United States/);
  assert.match(prompts[4], /country is unknown/);
  assert.match(prompts[5], /Pakistan \(PK\)/);
  assert.match(prompts[5], /different country, that country wins completely/);
  assert.match(prompts[6], /Pakistan \(PK\)/);
  assert.ok(!prompts[6].includes("United States (US)"), "body country must be ignored");
});

test("r98k country privacy: only cf.country read, guest paths carry context", async () => {
  const src = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.ok(!/cf\?\.(city|region|latitude|longitude|postalCode)/.test(src), "no precise location reads");
  assert.ok((src.match(/getRequestCountryCode\(request\)/g) || []).length >= 4, "auth + guest stream + guest + short-turn");
  assert.match(src, /buildCountryContextPrompt\(getRequestCountryCode\(request\)\)/);
});
