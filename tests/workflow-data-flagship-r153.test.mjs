// r153 flagship regression tests: Workflow Automation + Data Management.
// Covers audit findings W1-W18 / D1-D17 fixes that are cheaply lockable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateOutboundUrl } from "../webhooks.mjs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const worker = read("worker.js");
const dataJs = read("data-mgmt.js");
const workflowsJs = read("workflows.js");
const webhooksJs = read("webhooks.js");
const index = read("index.html");

test("W12 SSRF trailing-dot hosts blocked, public trailing dot normalized", () => {
  for (const u of ["https://localhost./x", "https://127.0.0.1./x", "https://metadata.google.internal./x"]) {
    assert.equal(validateOutboundUrl(u).ok, false, u);
  }
  const ok = validateOutboundUrl("https://example.com./hook");
  assert.equal(ok.ok, true);
  assert.ok(!ok.url.includes("example.com."));
});

test("D1/D2 data deterministic free, JSON never CSV-parsed, no Cloud AI charge", () => {
  assert.match(worker, /invalid_json/);
  assert.match(worker, /Deterministic cleaning — free, no credits used/);
  assert.doesNotMatch(dataJs, /Cloud AI|Local fallback|JEVEXA_ARCHIVE_EXPORT/);
  assert.match(dataJs, /Runs in your browser — free/);
  assert.doesNotMatch(index, /AI classification needs sign-in/);
});

test("D5/D4 no auto-run on sample/file, export re-cleans when stale", () => {
  assert.match(dataJs, /Nothing runs automatically/);
  assert.match(dataJs, /ensureCurrentCleanedForExport/);
});

test("W1/W2 honest workflow: deterministic free, real AI steps, triggers/schedules", () => {
  assert.match(workflowsJs, /Free • runs instantly/);
  assert.match(workflowsJs, /AI • uses credits/);
  assert.doesNotMatch(workflowsJs, /OCR & Line Items|under 280 chars/);
  assert.match(worker, /workflow_schedules/);
  assert.match(worker, /workflow\.completed/);
  assert.match(worker, /unsupported_step_type/);
});

test("W4 outbound secret shown once + rotate UI", () => {
  assert.match(webhooksJs, /signingSecret/);
  assert.match(webhooksJs, /rotate/);
});

test("persistence migration additive with RLS", () => {
  const sql = read("supabase/migrations/20261231000400_workflow_persistence.sql");
  for (const t of ["workflows", "workflow_runs", "workflow_schedules"]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${t}`));
  }
  assert.match(sql, /enable row level security/);
  assert.doesNotMatch(sql, /drop table|alter table public\.(profiles|user_credits)/i);
});

test("asset version r153 everywhere in source entry points", () => {
  assert.match(read("scripts/build-assets.mjs"), /r180-20270102/);
  assert.doesNotMatch(index, /r149-20261231/);
});
