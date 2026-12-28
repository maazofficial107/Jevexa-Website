import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// B-06/B-07: migration #37 is a DRAFT file in the repo only. It must not be
// applied to production until a verified backup exists (backup/PITR is
// unverified), a disposable-DB run passes, advisors are rechecked and the
// owner approves. These static tests pin its safety shape.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sql = fs.readFileSync(path.join(repoRoot,
  "supabase/migrations/20261228000700_grant_policy_hygiene.sql"), "utf8");
const lower = sql.toLowerCase();

test("#37 backfills #36 ledger row and registers itself, never edits #36", () => {
  assert.match(sql, /insert into public\.applied_migrations/i);
  assert.ok(sql.includes("'20261228000600'"), "must backfill #36 version");
  assert.ok(sql.includes(
    "supabase/migrations/20261228000600_drop_public_insert_contacts_support.sql"));
  assert.ok(sql.includes("'20261228000700'"), "must register #37 version");
  assert.ok(sql.includes(
    "supabase/migrations/20261228000700_grant_policy_hygiene.sql"));
  assert.match(lower, /on conflict \(version\) do nothing/);
  // Prerequisite: #35 must already be in the custom ledger.
  assert.ok(sql.includes("'20261228000500'"));
});

test("#37 fixes search_path, duplicate policy, wart grants, webhook policies", () => {
  assert.match(lower,
    /alter function public\.handle_crm_leads_updated_at\(\) set search_path = ''/);
  assert.match(lower,
    /revoke execute on function public\.handle_crm_leads_updated_at\(\)/);
  assert.match(sql, /drop policy if exists "Users view own transactions"\s+on public\.credit_transactions/);
  assert.match(lower, /revoke truncate, references, trigger on table/);
  for (const policy of ["Owners insert own webhook_endpoints",
    "Owners update own webhook_endpoints", "Owners insert own webhook_outbound",
    "Owners update own webhook_outbound"])
    assert.ok(sql.includes(`drop policy if exists "${policy}"`), policy);
  // Initplan rewrite + narrow public own-row policies to authenticated.
  assert.ok(sql.includes("(select auth.uid())"));
  assert.match(lower, /alter policy %i on public\.%i to authenticated/);
});

test("#37 adds exactly the 10 advisor unindexed-FK indexes", () => {
  const indexes = [...sql.matchAll(/create index if not exists (\w+)/gi)]
    .map(m => m[1]);
  assert.deepEqual(indexes.sort(), [
    "idx_credit_reservations_service",
    "idx_crm_activities_lead_id",
    "idx_outreach_sequences_user_lead",
    "idx_polar_alert_queue_user_id",
    "idx_polar_boost_events_attempt",
    "idx_polar_events_attempt",
    "idx_webhook_deliveries_endpoint_id",
    "idx_webhook_deliveries_event_id",
    "idx_webhook_deliveries_outbound_id",
    "idx_webhook_secrets_user_id"
  ].sort());
});

test("#37 mutates no data and changes no prices/credits", () => {
  assert.doesNotMatch(lower, /drop table/);
  assert.doesNotMatch(lower, /delete from/);
  assert.doesNotMatch(lower, /update public\./);
  assert.doesNotMatch(lower, /insert into public\.(?!applied_migrations)/);
  assert.doesNotMatch(lower, /truncate table|truncate public\./);
  // Transactional with fail-fast locks, like the other dated migrations.
  assert.match(lower, /^begin;/m);
  assert.match(lower, /lock_timeout/);
  assert.match(lower, /^commit;/m);
  // Apply gate is written in the file itself.
  assert.match(sql, /verified backup/i);
  assert.match(sql, /DO NOT APPLY|not applied|draft/i);
});
