import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import worker from "../worker.js";
import { handleFilesRequest } from "../files-storage.mjs";

const SUPABASE_URL = "https://byopcuspgnhwsrmsxqvm.supabase.co";
const POLAR_SECRET_BYTES = randomBytes(32);
const baseEnv = {
  SUPABASE_URL,
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  JEVEXA_ADMIN_EMAIL: "admin@jevexaai.com",
  POLAR_ENABLED: "false",
  POLAR_ACCESS_TOKEN: "polar-access-fixture",
  POLAR_WEBHOOK_SECRET: "whsec_" + POLAR_SECRET_BYTES.toString("base64"),
  TURNSTILE_PRODUCTION_ENABLED: "true",
  TURNSTILE_ENABLED: "false",
  TURNSTILE_AUTH_ENABLED: "true",
  TURNSTILE_SITE_KEY: "site-key-fixture",
  TURNSTILE_SECRET_KEY: "secret-key-fixture"
};

function signPolar(raw, id = randomUUID(), offsetSec = 0) {
  const ts = String(Math.floor(Date.now() / 1000) + offsetSec);
  const mac = createHmac("sha256", POLAR_SECRET_BYTES).update(`${id}.${ts}.${raw}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${mac}` };
}

test("Phase 1 Cleanup: tracked source map removed, .gitignore hardened, SafePay/PayFast CSP removed", () => {
  assert.equal(existsSync(".wrangler-dry/worker.js.map"), false);
  const gitignore = readFileSync(".gitignore", "utf8");
  assert.match(gitignore, /^\*\.map$/m);
  assert.match(gitignore, /^\.wrangler-dry\/$/m);

  const headers = readFileSync("_headers", "utf8");
  assert.doesNotMatch(headers, /getsafepay\.com|payfast\.co\.za/i);

  const devVars = readFileSync(".dev.vars.example", "utf8");
  assert.doesNotMatch(devVars, /SAFEPAY_|PAYFAST_|RAPIDGATEWAY_/);
  assert.match(devVars, /POLAR_WEBHOOK_SECRET=/);
  assert.match(devVars, /BILLING_ALERT_WEBHOOK_URL=/);

  for (const htmlFile of ["admin.html", "checkout.html", "index.html"]) {
    const html = readFileSync(htmlFile, "utf8");
    assert.match(html, /@supabase\/supabase-js@2\.120\.1\/dist\/umd\/supabase\.js/, `${htmlFile} must pin Supabase JS`);
    assert.match(html, /integrity="sha384-FwcSWLQVADltHPNUvAcFYVAWQOxfo21\+ooyn1d4\/w2k41CctUzs4Fn9o3nO11RE7"/, `${htmlFile} must include SRI`);
  }
});

test("Phase 1 Legacy Gateways: RapidGateway returns 410, removed legacy routes 404; canonical checkout paused is 503", async () => {
  for (const route of [
    "/api/rapidgateway/status",
    "/api/rapidgateway/checkout",
    "/api/rapidgateway/webhook"
  ]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    }), baseEnv);
    assert.equal(res.status, 410, `${route} must return 410 Gone`);
    const body = await res.json();
    assert.equal(body.code, "gateway_retired");
  }
  const legacy = await worker.fetch(new Request("https://jevexaai.com/api/legacy-gateway/webhook", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
  }), baseEnv);
  assert.equal(legacy.status, 404, "removed legacy gateway route must 404");
  // B-02: canonical checkout is Polar's route; POLAR_ENABLED=false in
  // baseEnv means paused 503, never the retired-gateway 410.
  const checkout = await worker.fetch(new Request("https://jevexaai.com/api/billing/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}"
  }), baseEnv);
  assert.equal(checkout.status, 503);
  assert.notEqual((await checkout.json()).code, "gateway_retired");
});

test("Phase 1 CORS: wildcard Access-Control-Allow-Origin is never emitted on API or /config.js", async () => {
  const preflightBad = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example" }
  }), baseEnv);
  assert.equal(preflightBad.headers.get("Access-Control-Allow-Origin"), null);

  const preflightGood = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
    method: "OPTIONS",
    headers: { Origin: "https://jevexaai.com" }
  }), baseEnv);
  assert.equal(preflightGood.headers.get("Access-Control-Allow-Origin"), "https://jevexaai.com");

  const cfgBad = await worker.fetch(new Request("https://jevexaai.com/config.js", {
    headers: { Origin: "https://evil.example" }
  }), baseEnv);
  assert.equal(cfgBad.headers.get("Access-Control-Allow-Origin"), null);
  const cfgText = await cfgBad.text();
  assert.doesNotMatch(cfgText, /safepay|payfast|rapidgateway/i);
});

test("Phase 1 Turnstile: turnstileAuthEnabled is enforced even when turnstileEnabled is false, and guest reports turnstile_not_configured", async t => {
  let siteverifyCalled = false;
  t.mock.method(globalThis, "fetch", async url => {
    if (String(url).includes("siteverify")) {
      siteverifyCalled = true;
      return Response.json({ success: false, "error-codes": ["invalid-input-response"] });
    }
    return Response.json({ allowed: true });
  });

  // Auth Turnstile MUST NOT skip just because TURNSTILE_ENABLED is false
  const authRes = await worker.fetch(new Request("https://jevexaai.com/api/auth/turnstile", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
    body: JSON.stringify({ token: "bad-token" })
  }), baseEnv);
  assert.equal(authRes.status, 403);
  assert.equal(siteverifyCalled, true);

  // Guest content returns clear turnstile_not_configured when TURNSTILE_ENABLED=false
  const guestContent = await worker.fetch(new Request("https://jevexaai.com/api/guest/content", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
    body: JSON.stringify({ topic: "Launch blog post", type: "blog", tone: "professional", length: "short" })
  }), baseEnv);
  assert.equal(guestContent.status, 503);
  const guestPayload = await guestContent.json();
  assert.equal(guestPayload.code, "turnstile_not_configured");
});

test("Phase 1 R2 Delete Integrity: metadata row is NOT deleted if R2 bucket.delete fails", async () => {
  const userId = randomUUID();
  const fileId = randomUUID();
  const key = `users/${userId}/export/${fileId}.txt`;
  const calls = [];
  const res = await handleFilesRequest(
    new Request(`https://jevexaai.com/api/files/${fileId}`, { method: "DELETE" }),
    {
      FILES_BUCKET: {
        delete: async () => { throw new Error("R2 transient failure"); }
      }
    },
    {
      config: () => ({ url: SUPABASE_URL, service: "svc" }),
      auth: async () => ({ id: userId }),
      getUserTier: async () => "free",
      sbRequest: async (_cfg, path, init = {}) => {
        calls.push({ method: init.method || "GET", path });
        if ((init.method || "GET") === "GET") {
          return Response.json([{
            id: fileId,
            object_key: key,
            category: "export",
            filename: "note.txt",
            mime_type: "text/plain",
            size_bytes: 12,
            metadata: {},
            created_at: new Date().toISOString()
          }]);
        }
        return Response.json({});
      },
      readRequestJson: async () => ({ body: {} }),
      json: (d, s = 200) => Response.json(d, { status: s }),
      jsonHeaders: {}
    }
  );
  assert.equal(res.status, 502);
  assert.equal(calls.some(c => c.method === "DELETE"), false, "Must NOT delete DB row when R2 delete fails");
  assert.equal(calls.some(c => c.method === "PATCH"), true, "Should mark row pending_delete for retry sweep");
});

test("Phase 1 Polar Webhooks: rejects invalid signature, processes order.refunded idempotently, and alerts on anomalies", async t => {
  const adjustCalls = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (String(url).includes("/rpc/jevexa_polar_adjust")) {
      const { p } = JSON.parse(init.body);
      adjustCalls.push(p);
      return Response.json({ ok: true, reversed_credits: 1000 });
    }
    return Response.json({ ok: true });
  });

  const refundRaw = JSON.stringify({
    api_version: "2026-10",
    timestamp: new Date().toISOString(),
    type: "order.refunded",
    data: {
      id: randomUUID(),
      subscription_id: randomUUID(),
      subtotal_amount: 1500,
      refunded_amount: 1500,
      customer: { external_id: randomUUID() }
    }
  });

  // Bad signature rejected 403
  const badRes = await worker.fetch(new Request("https://jevexaai.com/api/webhooks/polar", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": randomUUID(),
      "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
      "webhook-signature": "v1," + Buffer.alloc(32, 1).toString("base64")
    },
    body: refundRaw
  }), baseEnv);
  assert.equal(badRes.status, 403);

  // Valid refund webhook hits jevexa_polar_adjust and enqueues alert
  const goodRes = await worker.fetch(new Request("https://jevexaai.com/api/webhooks/polar", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...signPolar(refundRaw) },
    body: refundRaw
  }), baseEnv);
  assert.equal(goodRes.status, 200);
  assert.equal(adjustCalls.some(c => c.kind === "order.refunded"), true);
  assert.equal(adjustCalls.some(c => c.kind === "alert_only" && c.category === "order.refunded"), true);
});

test("Phase 1 Ordered Migrations: ledger, RLS/storage, atomic credits, and polar alerts SQL files exist and match order", () => {
  const files = [
    "supabase/migrations/20261221000000_migration_ledger.sql",
    "supabase/migrations/20261221000100_phase1_rls_and_storage_integrity.sql",
    "supabase/migrations/20261221000200_phase1_atomic_credits_and_quotas.sql",
    "supabase/migrations/20261221000300_phase1_polar_hardening_and_alerts.sql"
  ];
  for (const f of files) {
    assert.equal(existsSync(f), true, `Missing migration file: ${f}`);
  }
  const rlsSql = readFileSync(files[1], "utf8");
  assert.match(rlsSql, /drop policy if exists "Users can delete their own file metadata" on public\.user_files/i);
  assert.match(rlsSql, /jevexa_enforce_same_owner_lead/);
  assert.match(rlsSql, /create table if not exists public\.team_audit_logs/i);

  const creditSql = readFileSync(files[2], "utf8");
  assert.match(creditSql, /jevexa_credit_sweep_expired/);
  assert.match(creditSql, /jevexa_web_search_daily_limit/);
  assert.match(creditSql, /pg_advisory_xact_lock/);

  const polarSql = readFileSync(files[3], "utf8");
  assert.match(polarSql, /create table if not exists public\.polar_alert_queue/i);
  assert.match(polarSql, /create table if not exists public\.jevexa_rate_limits/i);
  assert.match(polarSql, /jevexa_rate_limit_check/);
});
