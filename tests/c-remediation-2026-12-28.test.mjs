import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getD1ArchiveBufferStats,
  logTelemetryToD1,
  resetD1ArchiveStateForTests
} from "../d1-archive.mjs";

// Specialist C remediation 2026-12-28: migration #29 gap-fill package,
// quota-release call sites, D1 schema_missing observability, structured
// Resend logs. Local/static + mocked D1 only; nothing here touches
// production, payments, prices or credits.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("migrations README tells the truth: 49 sequence, #1-#48 applied, #49 prepared (#48 UltraMax)", () => {
  const readme = read("supabase/migrations/README.md");
  assert.doesNotMatch(readme, /#1–#36 are applied on production/);
  assert.match(readme, /#29[\s\S]{0,160}applied/);
  assert.match(readme, /20261229210000/);
  assert.match(readme, /never re-apply/);
  assert.match(readme, /Admin MFA recovery codes/);
  assert.match(readme, /49 numbered migrations/);
  assert.match(readme, /#1–#48 all applied/);
  assert.match(readme, /#45 guest device\+IP claim/);
  assert.match(readme, /#46 team invites APPLIED 2027-01-01 in\s+r164/);
  assert.match(readme, /48 rows ending at 20270102000100/);
});

test("#29 file is the original idempotent, service-role-only RPC", () => {
  const sql = read("supabase/migrations/20261225000200_feature_quota_release.sql");
  assert.match(sql, /create or replace function public\.jevexa_feature_quota_release\(/);
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path = ''/);
  assert.match(sql, /where id = p_claim_id and user_id = p_user_id/);
  assert.match(sql, /revoke all on function public\.jevexa_feature_quota_release\(uuid, uuid\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.jevexa_feature_quota_release\(uuid, uuid\) to service_role/);
  assert.match(sql, /'20261225000200'/);
  assert.match(sql, /on conflict \(version\) do nothing/);
  // No money/plan surface.
  assert.doesNotMatch(sql, /user_credits|credit_transactions|polar|pricing/i);
});

test("gap-fill package: preflight/postflight read-only, rollback drops only the RPC", () => {
  const pre = read("docs/migration-29-gap-fill/preflight.sql");
  const post = read("docs/migration-29-gap-fill/postflight.sql");
  const rollback = read("docs/migration-29-gap-fill/rollback.sql");
  for (const sql of [pre, post]) {
    assert.doesNotMatch(sql, /^\s*(insert|update|delete|drop|alter|create)\b/im);
  }
  assert.match(pre, /migration_29_recorded/);
  assert.match(pre, /jevexa_feature_quota_claims/);
  assert.match(post, /has_function_privilege\('anon'/);
  assert.match(post, /expect 35 rows/);
  assert.match(rollback, /drop function if exists public\.jevexa_feature_quota_release\(uuid, uuid\)/);
  assert.doesNotMatch(rollback, /delete from public\.applied_migrations/i);
  const doc = read("docs/ultramax-migration29-owner-steps.md");
  assert.match(doc, /never applied to production/);
  assert.match(doc, /Verified backup \(blocker B08\)/);
  assert.match(doc, /tests\/feature-quota-release\.sql/);
  assert.doesNotMatch(doc, /ledger_rows = 29/);
});

test("disposable SQL suite covers owner/cross-user/idempotent/null/grants", () => {
  const sql = read("tests/feature-quota-release.sql");
  assert.match(sql, /NEVER run on production/);
  assert.match(sql, /cross-user release must be false/);
  assert.match(sql, /repeat release must be false/);
  assert.match(sql, /null release must be false/);
  assert.match(sql, /feature_quota_release_ok/);
  assert.match(sql, /rollback;/);
});

test("worker releases the quota claim on every pre-settlement failure path", () => {
  const worker = read("worker.js");
  const calls = worker.match(/await releaseFeatureQuotaClaim\(cfg, user\.id, (ocrQuota|socialQuota|analyticsQuota|wfQuota)\)/g) || [];
  // Merged r151: 10 OCR (file/storage/reserve/safety/no-text/fallback/
  // settlement, incl. unconfirmed-settlement guard) + 1 Social direct
  // release (reserve failure uses its idempotent wrapper) + 1 analytics
  // reserve failure + workflow r150 reserve failure/abort/zero-succeeded/
  // settlement failure (4) = 16 direct releaseFeatureQuotaClaim calls.
  // Deterministic-only workflow runs never reserve, and monthly quota
  // counts only runs with at least one succeeded step.
  assert.equal(calls.length, 16);
  for (const q of ["ocrQuota", "analyticsQuota"]) {
    assert.match(worker, new RegExp(
      `if \\(reserveResult\\.errorResponse\\) \\{ await releaseFeatureQuotaClaim\\(cfg, user\\.id, ${q}\\); return reserveResult\\.errorResponse; \\}`));
  }
  // Social releases via its idempotent wrapper on reserve failure.
  assert.match(worker, /if \(reserveResult\.errorResponse\) \{ await releaseSocialQuota\(\); return reserveResult\.errorResponse; \}/);
  // OCR settlement error releases quota only when the charge did not
  // land (unconfirmed settlement keeps the quota consumed).
  assert.match(worker, /if \(!unconfirmed\) await releaseFeatureQuotaClaim\(cfg, user\.id, ocrQuota\);/);
  assert.match(worker, /if \(estimate\.aiSteps > 0\) \{[\s\S]{0,600}reserveServiceCredits/);
  assert.match(worker, /if \(reserveResult\.errorResponse\) \{\s*await releaseFeatureQuotaClaim\(cfg, user\.id, wfQuota\);/);
  assert.match(worker, /if \(succeeded === 0\) await releaseFeatureQuotaClaim\(cfg, user\.id, wfQuota\);/);
  assert.match(worker, /runResult\.aborted[\s\S]{0,200}await releaseFeatureQuotaClaim\(cfg, user\.id, wfQuota\);/);
});

test("Resend logs are structured and carry no PII or key material", () => {
  const worker = read("worker.js");
  const logs = worker.match(/type: "resend_notification", flow: "(contact|support_ticket)"/g) || [];
  assert.equal(logs.length, 4);
  assert.doesNotMatch(worker, /console\.(error|warn)\("[^"]*(Resend|email)[^"]*", [^)]*(email|ticketId|RESEND_API_KEY)/i);
});

test("D1 missing-table failure reports schema_missing, still falls back", async () => {
  resetD1ArchiveStateForTests();
  const db = {
    prepare: () => ({ bind: () => ({}) }),
    batch: async () => { throw new Error("D1_ERROR: no such table: telemetry_archive"); }
  };
  const res = await logTelemetryToD1({ DB: db },
    { event: "pricing_view", path: "/pricing" }, { flushImmediately: true });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "schema_missing");
  assert.equal(getD1ArchiveBufferStats().lastFailureReason, "schema_missing");
  assert.equal(getD1ArchiveBufferStats().inCooldown, true);
  resetD1ArchiveStateForTests();
});
