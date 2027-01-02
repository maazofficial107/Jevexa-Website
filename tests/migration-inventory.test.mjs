import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// P2-07 + B-07: supabase/migrations/README.md must document every migration
// file, in the correct order, through 20270102000500 (52 numbered
// migrations; #1-#49 all applied incl. #43 CRM+Email, #44 Workflow, #45
// guest device+IP claim, #47 workflow client-write revoke (r161, after
// verified backup, before #46), #46 team invites APPLIED 2027-01-01
// in r164, owner-approved, after fresh verified pre46 backup
// (53 tables/745 rows, restore drill pass; ledger then 47 rows), and
// #48 UltraMax DB hardening APPLIED 2027-01-02 after verified backup
// (54 tables/757 rows) + rolled-back rehearsal; ledger then 48 rows, and
// #49 ledger welcome backfill + webhook grant revoke APPLIED 2027-01-02
// r176 after verified backup (54 tables/777 rows) + rolled-back rehearsal;
// ledger 49 rows),
// with the fresh-install bootstrap documented before fractional_credits.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readme = fs.readFileSync(
  path.join(repoRoot, "supabase/migrations/README.md"), "utf8");

// Canonical sequence: [ledger version, repo-relative file].
const EXPECTED = [
  ["20261001000100", "supabase/jevexa_saas_setup.sql"],
  ["20261001000200", "supabase/credit_system_migration.sql"],
  ["20261001000300", "supabase/chat_sessions_migration.sql"],
  ["20261001000400", "supabase/user_memories_migration.sql"],
  ["20261001000500", "supabase/support_tickets_migration.sql"],
  ["20261101000100", "supabase/migrations/crm_and_outreach.sql"],
  ["20261101000200", "supabase/migrations/team_management.sql"],
  ["20261115000100", "supabase/migrations/workspace_access.sql"],
  ["20261115000200", "supabase/migrations/workspace_integrity.sql"],
  ["20261201000100", "supabase/migrations/polar_billing.sql"],
  ["20261205000100", "supabase/migrations/fractional_credits.sql"],
  ["20261208000100", "supabase/migrations/boost_credits.sql"],
  ["20261210000100", "supabase/migrations/security_invoker_views.sql"],
  ["20261215000100", "supabase/migrations/user_files.sql"],
  ["20261218000100", "supabase/migrations/first_party_telemetry.sql"],
  ["20261221000000", "supabase/migrations/20261221000000_migration_ledger.sql"],
  ["20261221000100", "supabase/migrations/20261221000100_phase1_rls_and_storage_integrity.sql"],
  ["20261221000200", "supabase/migrations/20261221000200_phase1_atomic_credits_and_quotas.sql"],
  ["20261221000300", "supabase/migrations/20261221000300_phase1_polar_hardening_and_alerts.sql"],
  ["20261221000400", "supabase/migrations/20261221000400_phase1_rounding_refunds_disputes_and_hygiene.sql"],
  ["20261223000100", "supabase/migrations/20261223000100_polar_plan_change.sql"],
  ["20261224000100", "supabase/migrations/20261224000100_polar_pending_and_guest_release.sql"],
  ["20261224000200", "supabase/migrations/20261224000200_earning_max_quota_welcome.sql"],
  ["20261224000300", "supabase/migrations/20261224000300_phaseab_config_and_settle_floor.sql"],
  ["20261224000400", "supabase/migrations/20261224000400_polar_cycle_grants.sql"],
  ["20261224000500", "supabase/migrations/20261224000500_provider_finance_ledger.sql"],
  ["20261224000600", "supabase/migrations/20261224000600_web_search_claim_release.sql"],
  ["20261225000100", "supabase/migrations/20261225000100_four_engine_activation.sql"],
  ["20261225000200", "supabase/migrations/20261225000200_feature_quota_release.sql"],
  ["20261227000100", "supabase/migrations/20261227000100_webhook_engine.sql"],
  ["20261228000100", "supabase/migrations/20261228000100_polar_money_edges.sql"],
  ["20261228000200", "supabase/migrations/20261228000200_polar_reconciliation.sql"],
  ["20261228000300", "supabase/migrations/20261228000300_security_hardening.sql"],
  ["20261228000400", "supabase/migrations/20261228000400_telemetry_server_events.sql"],
  ["20261228000500", "supabase/migrations/20261228000500_image_generation_events.sql"],
  ["20261228000600", "supabase/migrations/20261228000600_drop_public_insert_contacts_support.sql"],
  ["20261228000700", "supabase/migrations/20261228000700_grant_policy_hygiene.sql"],
  ["20261228000800", "supabase/migrations/20261228000800_legacy_gateway_cleanup.sql"],
  ["20261228000900", "supabase/migrations/20261228000900_admin_mfa_recovery_codes.sql"],
  ["20261229210000", "supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.sql"],
  ["20261231000100", "supabase/migrations/20261231000100_boost_multi_currency.sql"],
  ["20261231000200", "supabase/migrations/20261231000200_engine_display_rename.sql"],
  ["20261231000300", "supabase/migrations/20261231000300_crm_email_flagship.sql"],
  ["20261231000400", "supabase/migrations/20261231000400_workflow_persistence.sql"],
  ["20261231000500", "supabase/migrations/20261231000500_guest_device_ip_claim.sql"],
  ["20261231000600", "supabase/migrations/20261231000600_team_invites_and_linked_members.sql"],
  ["20270101000100", "supabase/migrations/20270101000100_workflow_client_write_revoke.sql"],
  ["20270102000100", "supabase/migrations/20270102000100_ultramax_db_hardening.sql"],
  ["20270102000200", "supabase/migrations/20270102000200_ledger_welcome_backfill_webhook_grant_revoke.sql"],
  ["20270102000300", "supabase/migrations/20270102000300_welcome_grant_guard.sql"],
  ["20270102000400", "supabase/migrations/20270102000400_welcome_credit_queue.sql"],
  ["20270102000500", "supabase/migrations/20270102000500_search_charge_6_credits.sql"],
];

const BOOTSTRAP = "supabase/migrations/00000000000000_bootstrap_ledger.sql";

// Numbered table rows: | 1 | `20261001000100` | `supabase/...` | ... |
function documentedSequence() {
  const rows = [];
  for (const line of readme.split("\n")) {
    const m = line.match(/^\|\s*(\d+)\s*\|\s*`(\d{14})`\s*\|\s*`(supabase\/[^`]+\.sql)`\s*\|/);
    if (m) rows.push({ n: Number(m[1]), version: m[2], file: m[3] });
  }
  return rows;
}

test("README documents exactly 52 numbered migrations in canonical order (#51 welcome queue, #52 search charge 6 credits r180)", () => {
  const rows = documentedSequence();
  assert.equal(rows.length, 52, `expected 52 numbered rows, found ${rows.length}`);
  assert.deepEqual(rows.map(r => r.n), EXPECTED.map((_, i) => i + 1));
  assert.deepEqual(rows.map(r => [r.version, r.file]), EXPECTED);
  const versions = rows.map(r => r.version);
  assert.deepEqual(versions, [...versions].sort(), "versions must ascend");
  assert.equal(new Set(versions).size, 52, "versions must be unique");
  assert.match(readme, /20261231000500_guest_device_ip_claim\.sql` \| \*\*APPLIED on production/);
  assert.match(readme, /20261231000600_team_invites_and_linked_members\.sql` \| \*\*APPLIED on production 2027-01-01/);
  assert.match(readme, /#46 team invites APPLIED 2027-01-01 in\s+r164/);
  assert.match(readme, /pre46, 53 tables\/745 rows/);
  assert.match(readme, /ledger\s+49 rows/);
  assert.match(readme, /20270102000100_ultramax_db_hardening\.sql` \| \*\*APPLIED on production 2027-01-02/);
  assert.match(readme, /20270102000200_ledger_welcome_backfill_webhook_grant_revoke\.sql` \| \*\*APPLIED on production 2027-01-02/);
  assert.doesNotMatch(readme, /#46 team invites prepared, NOT applied/);
  assert.doesNotMatch(readme, /20261231000600_team_invites_and_linked_members\.sql` \| \*\*PREPARED/);
  assert.match(readme, /20270101000100_workflow_client_write_revoke\.sql` \| \*\*APPLIED on production 2027-01-01/);
});

test("every documented migration file exists on disk", () => {
  for (const [, file] of EXPECTED) {
    assert.ok(fs.existsSync(path.join(repoRoot, file)), `missing ${file}`);
  }
  assert.ok(fs.existsSync(path.join(repoRoot, BOOTSTRAP)), `missing ${BOOTSTRAP}`);
});

test("README lists every .sql file in supabase/migrations/", () => {
  const onDisk = fs.readdirSync(path.join(repoRoot, "supabase/migrations"))
    .filter(f => f.endsWith(".sql"))
    .sort();
  assert.ok(onDisk.length > 0);
  for (const file of onDisk) {
    assert.ok(
      readme.includes(`supabase/migrations/${file}`),
      `README does not mention supabase/migrations/${file}`);
  }
  // And no numbered-sequence file is missing from the directory listing:
  // every migrations/*.sql in the sequence (plus bootstrap) is on disk.
  const sequenced = EXPECTED.map(([, f]) => f)
    .filter(f => f.startsWith("supabase/migrations/"))
    .map(f => path.basename(f));
  for (const file of [...sequenced, path.basename(BOOTSTRAP)]) {
    assert.ok(onDisk.includes(file), `${file} documented but not on disk`);
  }
});

test("fresh-install bootstrap is documented before fractional_credits (#11)", () => {
  const bootstrapAt = readme.indexOf(BOOTSTRAP);
  assert.ok(bootstrapAt >= 0, "bootstrap file not documented");
  // In the fresh-install section the bootstrap step precedes applying #1-#27
  // and the explanation names the #11 applied_migrations prerequisite.
  const fresh = readme.slice(readme.indexOf("## Fresh install"));
  assert.ok(fresh.indexOf(BOOTSTRAP) < fresh.indexOf("Then apply #1"),
    "bootstrap must be step 0 of the fresh-install sequence");
  assert.match(fresh, /fractional_credits\.sql/);
  assert.match(fresh, /applied_migrations/);
});

test("README covers upgrade, backup, verification, recovery, production state", () => {
  for (const heading of [
    "## Upgrading an existing database",
    "## Backup prerequisite (production)",
    "## Verification after applying",
    "## Recovery",
    "## Production state (separate from this sequence)",
  ]) {
    assert.ok(readme.includes(heading), `missing section: ${heading}`);
  }
  assert.match(readme, /tests\/polar-cycle\.sql/);
  assert.match(readme, /20261224000400/);
});

test("dated migrations register their own ledger version", () => {
  // Each dated migration file from #16 onward inserts its version into
  // applied_migrations (baseline #1-#15 are registered by #16 instead).
  for (const [version, file] of EXPECTED.slice(15)) {
    const sql = fs.readFileSync(path.join(repoRoot, file), "utf8");
    if (version === "20261228000600") {
      // #36 was applied live via the native ledger; its file has no
      // custom-ledger insert and must never be edited. #37 backfills it.
      assert.doesNotMatch(sql, /insert into public\.applied_migrations/i,
        "#36 file must stay as applied (no ledger insert)");
      const hygiene = fs.readFileSync(path.join(repoRoot,
        "supabase/migrations/20261228000700_grant_policy_hygiene.sql"), "utf8");
      assert.ok(hygiene.includes("'20261228000600'"),
        "#37 must backfill the #36 custom-ledger row");
      continue;
    }
    assert.ok(sql.includes(`'${version}'`),
      `${file} does not register ledger version ${version}`);
    assert.match(sql, /insert into public\.applied_migrations/i,
      `${file} has no applied_migrations insert`);
  }
  // The bootstrap must not register itself as a numbered migration.
  const bootstrapSql = fs.readFileSync(path.join(repoRoot, BOOTSTRAP), "utf8");
  assert.doesNotMatch(bootstrapSql, /insert into public\.applied_migrations/i);
  assert.match(bootstrapSql, /create table if not exists public\.applied_migrations/i);
});
