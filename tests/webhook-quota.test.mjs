// Credit Rule A (owner-approved 2026-12-27): included monthly quota of
// successful outbound deliveries. Failed never count, inbound free,
// no credit deduction, quota exhausted = honest pause until next month.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OUTBOUND_MONTHLY_QUOTAS, canonicalWebhookPlan, outboundQuotaForPlan,
  quotaMonthWindow, outboundUsage, attemptOutboundDelivery
} from "../webhooks.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(repoRoot, rel), "utf8");

test("quotas match owner-approved Rule A exactly", () => {
  assert.deepEqual({ ...OUTBOUND_MONTHLY_QUOTAS },
    { free: 100, lite: 1000, pro: 5000, max: 20000, ultra: 100000 });
  assert.equal(outboundQuotaForPlan("starter"), 1000);
  assert.equal(outboundQuotaForPlan("business"), 20000);
  assert.equal(outboundQuotaForPlan("guest"), 100);
  assert.equal(outboundQuotaForPlan("unknown"), 100);
  assert.equal(canonicalWebhookPlan(" Pro "), "pro");
});

test("quota window is the UTC calendar month", () => {
  const w = quotaMonthWindow(new Date("2026-12-27T18:05:00Z"));
  assert.equal(w.start, "2026-12-01T00:00:00.000Z");
  assert.equal(w.resetsAt, "2027-01-01T00:00:00.000Z");
});

function mockDeps({ used, plan = "free", patches }) {
  return {
    json: (body, status = 200) => ({ body, status }),
    getUserPlan: async () => plan,
    readJsonResponse: async (res) => res.body,
    sbRequest: async (cfg, path, options = {}) => {
      const method = options.method || "GET";
      if (path.includes("/rpc/webhook_outbound_usage")) {
        return { ok: true, status: 200, body: used };
      }
      if (path.includes("/rpc/webhook_quota_claim")) {
        const quota = JSON.parse(options.body).p_quota;
        return { ok: true, status: 200, body: used < quota };
      }
      if (path.startsWith("/rest/v1/webhook_deliveries") && method === "PATCH") {
        const fields = JSON.parse(options.body);
        patches.push(fields);
        // Claim patch returns the claimed row; later patches return [row].
        return { ok: true, status: 200, body: [{
          id: "d1", user_id: "u1", outbound_id: "o1", event_type: "lead.created",
          status: fields.status, attempts: 2, payload: { type: "lead.created", data: {} }
        }] };
      }
      if (path.startsWith("/rest/v1/webhook_outbound")) {
        return { ok: true, status: 200, body: [{
          id: "o1", user_id: "u1", url: "https://example.com/hook",
          secret: "test-quota-secret-not-real", enabled: true, consecutive_failures: 3
        }] };
      }
      return { ok: true, status: 200, body: [] };
    }
  };
}

test("outboundUsage reports plan quota, used, remaining, reset", async () => {
  const usage = await outboundUsage(mockDeps({ used: 42, plan: "lite", patches: [] }), {}, "u1",
    new Date("2026-12-27T00:00:00Z"));
  assert.equal(usage.plan, "lite");
  assert.equal(usage.quota, 1000);
  assert.equal(usage.used, 42);
  assert.equal(usage.remaining, 958);
  assert.equal(usage.resetsAt, "2027-01-01T00:00:00.000Z");
  assert.equal(usage.inboundFree, true);
  assert.equal(usage.failedNeverCounted, true);
});

test("quota exhausted pauses delivery: no attempt increment, no failure count", async () => {
  const patches = [];
  const result = await attemptOutboundDelivery(
    mockDeps({ used: 100, plan: "free", patches }), {}, { id: "d1" });
  assert.equal(result.status, "quota_paused");
  assert.equal(result.error, "quota_exceeded");
  assert.equal(result.quota, 100);
  const pause = patches.at(-1);
  assert.equal(pause.status, "retrying");
  assert.equal(pause.last_error, "quota_exceeded");
  assert.ok(pause.next_attempt_at > new Date().toISOString());
  assert.equal("attempts" in pause, false, "quota pause must not count as an attempt");
});

test("migration + UI carry Rule A honestly", async () => {
  const sql = await read("supabase/migrations/20261227000100_webhook_engine.sql");
  assert.match(sql, /delivered_at timestamptz/);
  assert.match(sql, /webhook_outbound_usage/);
  assert.match(sql, /status = 'delivered'/);
  const ui = await read("webhooks.js");
  assert.doesNotMatch(ui, /pending owner approval/);
  assert.match(ui, /no credits are used/);
  assert.match(ui, /\/api\/webhooks\/usage/);
  const worker = await read("worker.js");
  assert.match(worker, /getUserPlan: \(userId, cfg\) => getUserPlanStrict\(userId, cfg\)/);
});
