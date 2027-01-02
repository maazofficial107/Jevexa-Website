# JEVEXA Ordered Supabase Migrations

The database is built by **52 numbered migrations** in strict order
(**#1–#49 all applied** on production; #50 welcome-grant guard file is
**SUPERSEDED/DUPLICATE for production — do not apply it there**: its
balance=0 signup-trigger guard effect is already LIVE in production
(verified 2027-01-02, custom ledger top #49 `20270102000200`), so
applying the file would be a duplicate; on a fresh install #50 still
runs in sequence before #51. #51 welcome-credit queue
(`20270102000400`) is **PREPARED, not yet applied** — coordinator
applies it only after a fresh verified logical backup + rolled-back
rehearsal, directly after #49 on production, so the production ledger
then holds **50 rows** ending `20270102000400` (51 numbered files,
#50 never lands on production; a fresh install holds 51 rows).
#49 ledger welcome backfill +
webhook grant revoke applied 2027-01-02 r176 after a fresh verified
logical backup (54 tables/777 rows) + rolled-back rehearsal, ledger 49
rows; #48 UltraMax DB hardening applied 2027-01-02 after a fresh verified
logical backup (54 tables/757 rows), ledger then 48 rows; #45 guest device+IP claim
applied 2026-12-31, #47 workflow client-write revoke applied 2027-01-01
r161 before #46 (its guard exception is in #46), and **#46 team invites
APPLIED 2027-01-01 in r164**, owner-approved, bundled with the copy/UI/i18n
release after a fresh verified logical backup (pre46, 53 tables/745 rows,
restore drill pass; ledger then 47 rows), plus one fresh-install bootstrap
file that is **not** a numbered migration. The guest claim was renumbered
to #45 / `20261231000500` because its original 00300 slot was taken by the
applied CRM+Email #43 and 00400 by the applied Workflow #44; team invites
was renumbered to #46 / `20261231000600` accordingly. Neither migration
may be applied under its old version.
`tests/migration-inventory.test.mjs` asserts that this document lists every
`.sql` file in `supabase/migrations/`, that the numbered sequence below has
exactly 52 entries in the correct order, and that every listed file exists.

Rules that apply everywhere:

- Never edit a migration that has already been applied anywhere. Fix
  forward with a new dated migration.
- Never skip versions, never run the legacy root-level scripts (listed at
  the bottom) as part of this sequence, and never re-apply the baseline
  files to an existing database. In particular `fractional_credits.sql`
  (#11) must never be re-applied after #18 — it now raises an exception
  instead of regressing the computed credit hold.
- Take a verified backup before applying anything to production (below).
- Production state is whatever `public.applied_migrations` says on the
  production project. This document describes the sequence; it does not
  prove what production has applied (see "Production state").

## Canonical sequence (52 migrations)

Applied state (verified on production 2027-01-02): **#1–#49
are all applied** (ledger 49 rows, top `20270102000200`), including #43 (CRM+Email flagship,
`20261231000300_crm_email_flagship.sql`), #44 (Workflow persistence,
`20261231000400_workflow_persistence.sql`, ledger row inserted, tables+RLS
verified) and #45 (guest device+IP claim,
`20261231000500_guest_device_ip_claim.sql`, ledger top verified
2027-01-01: 45 rows ending `20261231000500`; guest limit 3/tool/24h per
device + 30/tool/24h per IP); **#46 team invites APPLIED 2027-01-01 in
r164** (`20261231000600_team_invites_and_linked_members.sql`),
owner-approved and bundled with the copy/UI/i18n release after a fresh
verified logical backup (pre46, 53 tables/745 rows, restore drill pass);
never re-apply; **#47 (workflow client-write revoke,
`20270101000100_workflow_client_write_revoke.sql`) APPLIED 2027-01-01
in r161 after a fresh verified backup** (r160
NEW-M2; #46 is not a prerequisite and its guard permits #47). The applied set
includes #29 (`20261225000200_feature_quota_release.sql`, applied
2026-12-29 after a fresh verified backup) and #40
(`20261229210000_username_uniqueness_and_chat_tombstones.sql`, applied
2026-12-30 after a logical backup). #37/#38 were applied once each on
2026-12-28; never re-apply any applied migration. #38 dropped
only the dead legacy gateway payment RPC
(`jevexa_apply_safepay_payment`); `billing_orders` and all Polar billing
data are preserved.

| # | Ledger version | File | Purpose |
| --- | --- | --- | --- |
| 1 | `20261001000100` | `supabase/jevexa_saas_setup.sql` | Baseline SaaS schema: `user_credits`, `credit_transactions`, `billing_orders`, signup trigger (100 welcome credits), RLS |
| 2 | `20261001000200` | `supabase/credit_system_migration.sql` | Credit wallet/ledger/reservations, `jevexa_service_pricing` seed, compatibility views |
| 3 | `20261001000300` | `supabase/chat_sessions_migration.sql` | Chat session cross-device persistence |
| 4 | `20261001000400` | `supabase/user_memories_migration.sql` | User persistent memories |
| 5 | `20261001000500` | `supabase/support_tickets_migration.sql` | Support tickets |
| 6 | `20261101000100` | `supabase/migrations/crm_and_outreach.sql` | CRM leads, activities, outreach sequences |
| 7 | `20261101000200` | `supabase/migrations/team_management.sql` | Workspace `team_members` table |
| 8 | `20261115000100` | `supabase/migrations/workspace_access.sql` | Explicit chat/memory RLS and grants |
| 9 | `20261115000200` | `supabase/migrations/workspace_integrity.sql` | CRM ownership FK constraints, team seat limit trigger |
| 10 | `20261201000100` | `supabase/migrations/polar_billing.sql` | Polar checkout/subscription/event tables, `jevexa_polar` + `jevexa_polar_cycle` RPCs |
| 11 | `20261205000100` | `supabase/migrations/fractional_credits.sql` | Fractional `numeric(22,2)` credit ledger, guest limit table. **Fresh-install prerequisite: bootstrap ledger first (below)** |
| 12 | `20261208000100` | `supabase/migrations/boost_credits.sql` | One-time Boost packs (750/$5, 2,000/$10, 5,500/$25), `topup_remaining` bucket, cycle expiry capped at non-Boost balance |
| 13 | `20261210000100` | `supabase/migrations/security_invoker_views.sql` | `security_invoker` on compatibility views |
| 14 | `20261215000100` | `supabase/migrations/user_files.sql` | R2 `user_files` metadata table |
| 15 | `20261218000100` | `supabase/migrations/first_party_telemetry.sql` | Privacy-safe aggregate telemetry counters |
| 16 | `20261221000000` | `supabase/migrations/20261221000000_migration_ledger.sql` | Creates `public.applied_migrations` (if the bootstrap did not) and registers baseline #1–#15 plus itself |
| 17 | `20261221000100` | `supabase/migrations/20261221000100_phase1_rls_and_storage_integrity.sql` | Phase 1 RLS, ownership and storage integrity |
| 18 | `20261221000200` | `supabase/migrations/20261221000200_phase1_atomic_credits_and_quotas.sql` | Atomic credit reserve/settle/release, sweeper, feature/search quotas |
| 19 | `20261221000300` | `supabase/migrations/20261221000300_phase1_polar_hardening_and_alerts.sql` | Polar alert queue, refund/dispute columns, `jevexa_polar_adjust`, rate limits |
| 20 | `20261221000400` | `supabase/migrations/20261221000400_phase1_rounding_refunds_disputes_and_hygiene.sql` | Exact decimal rounding, subscription/Boost refund attribution, dispute lifecycle, atomic welcome wallet, 12 canonical `jevexa_service_pricing` keys |
| 21 | `20261223000100` | `supabase/migrations/20261223000100_polar_plan_change.sql` | Portal plan changes in `jevexa_polar`: upgrade difference grant, downgrade without mid-cycle clawback |
| 22 | `20261224000100` | `supabase/migrations/20261224000100_polar_pending_and_guest_release.sql` | Scheduled (pending) plan changes, out-of-order/duplicate guards, guest-try release |
| 23 | `20261224000200` | `supabase/migrations/20261224000200_earning_max_quota_welcome.sql` | Atomic feature-quota claims, welcome-wallet edge repair, newsletter/contact tables |
| 24 | `20261224000300` | `supabase/migrations/20261224000300_phaseab_config_and_settle_floor.sql` | Platform-config registry (target architecture recorded disabled), active pricing seed sync, settle floor incl. surcharges |
| 25 | `20261224000400` | `supabase/migrations/20261224000400_polar_cycle_grants.sql` | P1-01: per-cycle grant tracking (`cycle_granted`/`cycle_reversed`/`cycle_usage_baseline`) so upgrade differences expire at reset |
| 26 | `20261224000500` | `supabase/migrations/20261224000500_provider_finance_ledger.sql` | Durable provider-attempt finance ledger for margin reconciliation (counts/costs/unit-price snapshot only, RLS on, service_role only); Worker write path flagged `FINANCE_LEDGER_WRITE_ENABLED` (default off), compatible before/after |
| 27 | `20261224000600` | `supabase/migrations/20261224000600_web_search_claim_release.sql` | Web-search daily claim release RPC (`jevexa_web_search_release`, exact claim id + settled-search guard, service_role only) so a definitively failed/non-grounded request does not burn a daily search slot; prepared for owner approval, Worker compatible before/after (missing RPC = release unavailable, request unaffected) |
| 28 | `20261225000100` | `supabase/migrations/20261225000100_four_engine_activation.sql` | Four-engine activation (owner instruction 2026-12-25): ai_chat_max rate 8.00 -> 5.00 (Jevexa Max 5.0x, Pro+), Jevexa Ultra 8.0x from Max, platform config four-engine-v1 enabled; owner applies manually |
| 29 | `20261225000200` | `supabase/migrations/20261225000200_feature_quota_release.sql` | r72 feature-quota claim release RPC (`jevexa_feature_quota_release`, service_role only) so a failed OCR/Social/Analytics/Workflow run does not burn quota; **applied on production 2026-12-29** after a fresh verified backup; never re-apply |
| 30 | `20261227000100` | `supabase/migrations/20261227000100_webhook_engine.sql` | Webhook engine Phase 1 (inbound endpoints, outbound subscriptions, events, deliveries, Credit Rule A quota RPCs, service-role-only secrets, owner RLS); flag `JEVEXA_WEBHOOKS_ENABLED` default OFF, owner applies manually after backup, Worker returns honest 503 until applied+enabled |
| 31 | `20261228000100` | `supabase/migrations/20261228000100_polar_money_edges.sql` | P1 money edges: `polar_orders` net-paid basis + order/cycle refund attribution, pending refund/dispute replay, dispute-won credit restore, 30-minute subscription checkout guard, sweeper respects reservation TTL, expired hold may settle; owner applies manually after backup, Worker compatible before/after |
| 32 | `20261228000200` | `supabase/migrations/20261228000200_polar_reconciliation.sql` | Batch A money gaps + Phase 3 reconciliation: unknown-order refund parking, checkout-id pending replay, old-cycle dispute-won restore, order-level dispute basis, Boost 30-minute checkout guard, stale-revoked guard, stranded-revoked alert, reconciliation dead-letter/unknown-order alerts (alert-only, never auto-grants); NOT applied by authoring batch, coordinator/owner applies after backup, Worker guarded-skip before applied |
| 33 | `20261228000300` | `supabase/migrations/20261228000300_security_hardening.sql` | Batch B security (Phases 4–9): direct PostgREST INSERT/UPDATE revoked for authenticated on CRM/outreach/chat_sessions (SELECT/DELETE own remain, Worker service-role writes), owner-immutable + CRM plan-cap + chat-session guard triggers, rate-limit weighted-window boundary smoothing, newsletter double opt-in columns (prepared, not enforced), image-generation settle floor Standard 12 / Quality 45; NOT applied by authoring batch, coordinator/owner applies after backup and after #32, Worker compatible before/after |
| 34 | `20261228000400` | `supabase/migrations/20261228000400_telemetry_server_events.sql` | Batch D telemetry (Phases 13–15): server-only `signup_completed`/`upgrade_completed`/`purchase_completed` added to the Supabase telemetry check constraint, `jevexa_telemetry_record` allowlist and `jevexa_telemetry_summary` totals/funnel (Worker already emits them server-side; public ingest still rejects them from browsers); `guest_try`/`first_success` deliberately not added (no emitter/definition yet, stay blocked); NOT applied by authoring batch, coordinator/owner applies after backup and after #33, Worker compatible before/after |
| 35 | `20261228000500` | `supabase/migrations/20261228000500_image_generation_events.sql` | Image generation events: atomic per-user daily caps (30/60/120/200) + $2/day global provider-spend ceiling (`jevexa_image_claim`/`jevexa_image_event_update`), flat Standard 12 / Quality 45; applied live 2026-12-28 (custom ledger). Image flag stays OFF until funded + controlled test |
| 36 | `20261228000600` | `supabase/migrations/20261228000600_drop_public_insert_contacts_support.sql` | Drops public INSERT policies on Contacts/support_tickets and revokes client INSERT (Worker service-role is the only write path); applied live 2026-12-28 via the native Supabase ledger — the file has no custom-ledger insert, which #37 backfills. Never edit this applied file |
| 37 | `20261228000700` | `supabase/migrations/20261228000700_grant_policy_hygiene.sql` | Grant/policy hygiene (**applied 2026-12-28, never re-apply**): backfills the #36 custom-ledger row, fixes `handle_crm_leads_updated_at()` search_path + revokes trigger EXECUTE, drops duplicate `credit_transactions` SELECT policy, revokes TRUNCATE/REFERENCES/TRIGGER wart grants, drops webhook INSERT/UPDATE policies, narrows own-row public policies to authenticated, `auth.uid()` initplan rewrite, 10 unindexed-FK indexes. No data/price/credit change. Apply gate: verified backup first (backup/PITR unverified), disposable-DB run, advisor recheck, owner approval |
| 38 | `20261228000800` | `supabase/migrations/20261228000800_legacy_gateway_cleanup.sql` | Legacy gateway cleanup (**applied 2026-12-28, never re-apply**): drops only the dead `jevexa_apply_safepay_payment(text, bigint, text)` RPC; `billing_orders` and all Polar billing records preserved. Apply gate: verified backup, disposable-DB run, caller check, owner approval |
| 39 | `20261228000900` | `supabase/migrations/20261228000900_admin_mfa_recovery_codes.sql` | Admin MFA recovery codes: hash-only `admin_mfa_recovery_codes` table (RLS on, service_role only, no client policies) + replace/redeem/status RPCs (security definer, single-use atomic redeem, regenerate invalidates old set). Additive only; no billing/Polar data touched. Worker degrades honestly (503) until applied |
| 40 | `20261229210000` | `supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.sql` | **APPLIED on production 2026-12-30** after a logical backup; never re-apply: additive `profiles.username` + idempotent format check + unique index on lower(username), chat/memory tombstone tables + `deletion_watermarks` clear-all table (RLS on, no client policies/grants, service-role only; r120 repair S-04/C-05, re-run safe). Rollback: `supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.rollback.sql` (emergency only, verified backup first) |
| 41 | `20261231000100` | `supabase/migrations/20261231000100_boost_multi_currency.sql` | **APPLIED on production 2026-12-31** after a fresh logical backup (owner-approved Boost DB change); never re-apply: Boost multi-currency fixed catalog prices — `currency` column (48-currency allowlist, KWD excluded display-only) on `polar_boost_checkouts` + `polar_orders`, USD tuple pin replaced with pack/credits pin + USD exactness, `jevexa_boost` stores/matches charge currency, subscription orders record charge currency, Boost refund/dispute currency equality. Credits 750/2,000/5,500 and USD $5/$10/$25 unchanged. Rollback: `supabase/migrations/20261231000100_boost_multi_currency.rollback.sql` (emergency only, verified backup first, refused while non-USD rows exist) |
| 42 | `20261231000200` | `supabase/migrations/20261231000200_engine_display_rename.sql` | **APPLIED on production 2026-12-31** (owner-approved r148 engine rename, after pricing-row backup); never re-apply: `jevexa_service_pricing.display_name` only — Jevexa Core/Pro/Max/Ultra -> Fast/Smart/Deep/Expert, rates/service keys unchanged, rollback sibling `supabase/migrations/20261231000200_engine_display_rename.rollback.sql` provided |
| 43 | `20261231000300` | `supabase/migrations/20261231000300_crm_email_flagship.sql` | **APPLIED on production 2026-12-31**; never re-apply: CRM tags/source/soft-delete/AI provenance + outreach A/B/sender/compliance attestation/request_id + `outreach_suppressions`; additive only, Worker backward-compatible before/after, rollback sibling `supabase/migrations/20261231000300_crm_email_flagship.rollback.sql` (refuses while flagship data exists) |
| 44 | `20261231000400` | `supabase/migrations/20261231000400_workflow_persistence.sql` | **APPLIED on production 2026-12-31** (owner-approved Workflow flagship round, after fresh logical backup 49 tables; ledger row inserted, tables+RLS verified); never re-apply: additive `workflows`/`workflow_runs`/`workflow_schedules` with RLS owner policies |
| 45 | `20261231000500` | `supabase/migrations/20261231000500_guest_device_ip_claim.sql` | **APPLIED on production 2026-12-31** (ledger verified 2027-01-01, 45 rows top `20261231000500`); never re-apply (r150 CB-M5): guest device+IP allowance claim/release v2 (`jevexa_guest_limit_v2`/`jevexa_guest_release_v2`, device 3/tool/24h + IP cap 30/tool/24h, hashed ids only, reuses `jevexa_guest_limits`); Worker backward-compatible before/after via IP-only fallback. No balance/price/credit change. Renumbered from #43/`20261231000300` (that slot is the applied CRM+Email #43); do not apply under the old 00300 version |
| 46 | `20261231000600` | `supabase/migrations/20261231000600_team_invites_and_linked_members.sql` | **APPLIED on production 2027-01-01** (r164, owner-approved, bundled copy/UI/i18n release, after fresh verified logical backup pre46 53 tables/745 rows, restore drill pass; ledger 47 rows); never re-apply: Team Admin flagship invites, additive/idempotent — `team_invites` table (hash-only copy-link tokens, expiry, single-use status lifecycle, one-pending-per-email, RLS owner-read/service-write), `team_members.linked_user_id`/`activity_verified`/`invited_at`/`accepted_at`, email bounds constraint, seat trigger re-assert. No price/credit/seat/billing change (team seats Free 3 / Lite 5 / Pro 15 / Max 50, Ultra 250 roster entries, owner included); Worker backward-compatible before applying (invite-link endpoints honest 503 until table exists). Renumbered from #44/`20261231000400` (that slot is the applied Workflow #44, and #45/`20261231000500` is the guest claim); do not apply under the old 00400 version |
| 47 | `20270101000100` | `supabase/migrations/20270101000100_workflow_client_write_revoke.sql` | **APPLIED on production 2027-01-01** (r161, owner-approved, after fresh verified logical backup 53 tables/748 rows; ledger 46 rows top `20270101000100`, client write grants 0, SELECT-only policies verified); never re-apply (r160 NEW-M2): revokes authenticated INSERT/UPDATE/DELETE on `workflows`/`workflow_schedules` (direct PostgREST writes bypass Worker plan caps + 15-minute schedule floor), keeps owner SELECT (lock columns stay Worker-only), drops insert/update/delete policies, service_role keeps full access; pattern of #33. No price/credit/data change; Worker compatible before/after |
| 48 | `20270102000100` | `supabase/migrations/20270102000100_ultramax_db_hardening.sql` | **APPLIED on production 2027-01-02** (owner-approved UltraMax fix-all, after fresh verified logical backup 54 tables/757 rows + rolled-back rehearsal); never re-apply: D-04 wallet `>= 0` CHECKs, D-05 profiles/user_settings/user_usage backfill + `jevexa_db_parity_check()` (service-role only), D-06 dead policies dropped on 6 grant-less tables + profiles guard trigger (client grants stay OFF), D-07 default-privilege revoke for postgres-created objects (supabase_admin defaults cannot be changed by postgres — migrations only, no dashboard DDL), D-08 FK indexes + initplan policies, D-09 `search_path=''` on 6 definers + legacy `deduct_credits` dropped, D-13 duplicate constraints/index dropped. No price/credit/data-value change |
| 49 | `20270102000200` | `supabase/migrations/20270102000200_ledger_welcome_backfill_webhook_grant_revoke.sql` | **APPLIED on production 2027-01-02** (r176, after fresh verified logical backup 54 tables/777 rows + rolled-back rehearsal); never re-apply: I-01 welcome-grant ledger backfill (16 rows, +1,594.00, balances/plan/allowance untouched, starter wallet I-02 untouched), I-03 authenticated INSERT/UPDATE grants revoked on `webhook_endpoints`/`webhook_outbound` (own-row SELECT/DELETE kept, service_role full). Forward recovery only: offsetting ledger row in a new migration, never UPDATE/DELETE the immutable ledger. No price/credit/balance change |
| 50 | `20270102000300` | `supabase/migrations/20270102000300_welcome_grant_guard.sql` | **SUPERSEDED/DUPLICATE for production — do NOT apply there** (verified 2027-01-02: the balance=0 guard effect is already live in production, custom ledger top #49 `20270102000200`; renumbered #49→#50 at the r177 merge). Fresh installs still run this file in sequence before #51: `handle_new_jevexa_user()` creates a balance=0 free wallet with NO welcome ledger row, so the Worker bootstrap farming guard runs before the unchanged 100 welcome credits are granted exactly once (closes confirmed S2 trigger bypass); other auth triggers untouched; no price/credit change |
| 51 | `20270102000400` | `supabase/migrations/20270102000400_welcome_credit_queue.sql` | **PREPARED 2027-01-02 (r179), not yet applied** — coordinator applies after fresh verified logical backup + rolled-back rehearsal, directly after #49 on production (#50 file skipped there, see above; production ledger then 50 rows ending `20270102000400`): hard ceiling 500 welcome grants/UTC day (SQL cap clamp), FIFO `welcome_credit_queue` + `welcome_daily_counter` + deduped `notifications` (RLS on, service-role only), `jevexa_welcome_claim_or_queue`/`jevexa_welcome_queue_process`/`jevexa_welcome_status`/`jevexa_welcome_notification_ack` RPCs (security definer, service-role only), unique `credit_transactions(user_id, reference)` after a duplicate precheck that stops the migration instead of deleting rows. Signup past the ceiling queues pending with `reset_at`; cron allocates FIFO after UTC reset, notification title exactly "Your 100 Welcome Credits Have Been Added!"; welcome stays 100 once, existing/paid unaffected |
| 52 | `20270102000500` | `supabase/migrations/20270102000500_search_charge_6_credits.sql` | **APPLIED on production 2027-01-02 (r180, owner-approved)** after fresh verified logical backup + rolled-back rehearsal: Live Web Search charge +2 -> **+6 credits per billable query** in `jevexa_credit_reserve` (2 sites) and `jevexa_credit_settle` floor (1 site); function bodies otherwise byte-identical to production definitions; prices, plan credits, annual prices, Boost, balances and history unchanged |

Plan/credit values are unchanged by every migration above: Lite 1,000 /
Pro 3,500 / Max 7,500 / Ultra 15,000 credits per month (annual plans reset
monthly, never upfront), Free 100 one-time welcome credits, Boost
750/2,000/5,500. Database plan aliases are `starter` = Lite and
`business` = Max; preserve them.

## Fresh install (new or restored empty database)

Prerequisites provided by the Supabase project itself (not by these files):
the `auth` schema with `auth.users` and `auth.uid()`, the `anon`,
`authenticated` and `service_role` roles, and the `pgcrypto` extension
(the baseline files create it if missing). `public.profiles(id, plan)` is
optional: the Polar functions guard every profile update with
`to_regclass('public.profiles')`, so a fresh database without it still
installs and runs; create it if profile plan sync is wanted.

**Step 0 — bootstrap the ledger first (required).**
`supabase/migrations/00000000000000_bootstrap_ledger.sql`

Baseline #11 (`fractional_credits.sql`) contains a deprecation guard that
references `public.applied_migrations`, but the ledger table is only
created by #16. On a brand-new database that reference fails
(`relation "public.applied_migrations" does not exist`) before the guard's
`to_regclass` check can help, so the sequence cannot complete. The
bootstrap file creates the empty ledger with exactly the DDL, RLS and
grants of #16 and inserts no rows; #16 then registers the baseline
versions as usual, so the final fresh-install ledger (51 rows through
#51) differs from production by exactly the superseded #50 row:
production holds 49 rows through #49 today and 50 rows once #51 is
applied there, because the #50 guard effect is already live and its
file is never applied to production. The bootstrap is idempotent and is **not** recorded in
`applied_migrations`. Run it before #1 (in any case before #11), and only
on a fresh/restored database — never use it to paper over a missing ledger
on a database that has already applied migrations.

Then apply #1 → #51 from the table above, in order, one file at a time
(Supabase SQL Editor or `psql -v ON_ERROR_STOP=1 -f <file>`), stopping on
the first error. On production #47 was applied 2027-01-01 (r161, after
verified backup, before #46 via the guard exception) and #46 was applied
2027-01-01 (r164, owner-approved, bundled release, verified pre46 backup);
the production ledger holds 48 rows after #48 (2027-01-02). Most files wrap themselves in `begin; … commit;`; the
early baseline files (#1–#9) are idempotent `create … if not exists`
scripts. Note that #2 only seeds legacy pricing keys; #20 idempotently
upserts all 12 canonical `public.jevexa_service_pricing` keys expected by
`worker.js` (`ai_chat`, `ai_chat_pro`, `ai_chat_max`, `ai_chat_ultra`,
`content_generation`, `email_outreach`, `mini_crm`, `document_ocr`,
`social_assistant`, `business_analytics`, `workflow_automation`,
`data_management`).

This exact fresh sequence (bootstrap + #1–#27, with mocked
`auth`/roles/`profiles` prerequisites) was verified end-to-end on a
disposable PostgreSQL 17.12 on 2026-12-24: all files applied cleanly,
the ledger held exactly the versions above, and
`tests/polar-credit.sql`, `tests/boost-credit.sql` and
`tests/polar-cycle.sql` passed. That 2026-12-24 verification covered
#1–#27 only; #28–#38 were added later and were not part of that run. Without the bootstrap the same run fails
at #11 as described.

## Upgrading an existing database

1. Read the current state first (read-only):
   ```sql
   select version, filename, applied_at from public.applied_migrations
   order by version asc;
   ```
2. Back up (below) and confirm the backup completed.
3. Apply **only** the missing numbered migrations, in ascending order,
   one file at a time, stopping on the first error. Do not re-run the
   bootstrap, the baseline files, or any already-applied migration.
   Migrations #24 and #25 additionally guard themselves: they raise and
   change nothing if their prerequisite version is missing or a newer
   migration is already applied, and re-running either one is a no-op.
4. Run the verification checks below after each file (or at minimum after
   the last one), and confirm the new ledger row appeared.

The Worker is backward-compatible across #25: it calls `jevexa_polar` /
`jevexa_polar_adjust` with unchanged signatures and never reads or writes
the new cycle columns, so the current Worker works before and after the
migration is applied. No Worker deploy is required for #25 itself.

The Worker is likewise backward-compatible across #26: provider-attempt
telemetry always flows to Worker logs, and the durable ledger insert
runs only when the `FINANCE_LEDGER_WRITE_ENABLED` Worker variable is
exactly `true` (default off). Apply #26 first, verify below, and only
then enable the flag; enabling it early is fail-soft (customer requests
are unaffected) but durable rows are lost and logged as
`finance_ledger_write_failed` with attempted/lost counts. Inserts batch
per request via `ctx.waitUntil`, dedupe on `attempt_id`
(ignore-duplicates), and store counts, costs and the unit-price
snapshot only — no prompts, queries, source URLs or user ids.

The Worker is likewise backward-compatible across #27: before it is
applied, a failed/non-grounded web-search request simply keeps the
previous behaviour (claim counts for up to 5 minutes); after it is
applied, the Worker releases that exact claim. Apply #27 only after
#26, with the same backup prerequisite.

## Backup prerequisite (production)

Before applying any migration to production:

- Confirm a recent Supabase backup / point-in-time recovery window exists
  for the project (Dashboard → Database → Backups), or take a manual
  `pg_dump` of the `public` schema and store it outside the database.
- Note the current maximum ledger version and the row counts of
  `user_credits`, `polar_subscriptions` and `credit_transactions` so a
  restore can be sanity-checked.
- Apply during a quiet period; migrations take brief locks
  (`lock_timeout = '4s'` in the dated files, so they fail fast instead of
  queueing behind long transactions).

## Verification after applying

```sql
-- Ledger: expect 49 rows ending at 20270102000200 on production today;
-- after #51 is applied there expect 50 rows ending at 20270102000400
-- (#50 file superseded for production, never applied there).
-- (production reached #45 / 20261231000500 on 2026-12-31, #47 /
-- 20270101000100 on 2027-01-01 r161 after a fresh verified backup, and
-- #46 / 20261231000600 on 2027-01-01 r164, owner-approved, after the
-- fresh verified pre46 backup (53 tables/745 rows, restore drill pass);
-- #29 was applied 2026-12-29 after a fresh verified backup).
select version, filename, applied_at, notes
from public.applied_migrations order by version asc;
-- Parity (counts only): users = wallets = profiles, missing = 0,
-- negative_wallets = 0, ledger_rows = 49, ledger_top = 20270102000200.
select public.jevexa_db_parity_check();

-- Service pricing: 12 canonical keys, active engine rates 1.00/2.50/5.00/8.00.
select service_key, fixed_credits, credits_per_1000_tokens,
       integration_status, enabled
from public.jevexa_service_pricing order by service_key asc;

-- Workspace FK integrity (expect zeros).
select public.jevexa_check_workspace_fk_integrity();

-- P1-01 columns and helpers (#25).
select column_name, data_type, numeric_precision, numeric_scale, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'polar_subscriptions'
  and column_name in ('cycle_granted', 'cycle_reversed', 'cycle_usage_baseline')
order by column_name;

select pg_catalog.to_regprocedure('public.jevexa_cycle_grant(uuid)') is not null
       as cycle_grant_helper,
       pg_catalog.to_regprocedure('public.jevexa_cycle_consumed(uuid)') is not null
       as cycle_consumed_helper,
       pg_catalog.to_regprocedure('public.jevexa_polar(jsonb)') is not null
       as polar_rpc,
       pg_catalog.to_regprocedure('public.jevexa_polar_adjust(jsonb)') is not null
       as polar_adjust_rpc;

-- Grants: webhook RPCs are service_role-only; cycle helpers are internal.
-- Finance ledger (#26): RLS on, service_role-only, snapshot columns.
select relrowsecurity as rls_enabled,
       has_table_privilege('anon', 'public.provider_attempt_ledger', 'select') as anon_select,
       has_table_privilege('authenticated', 'public.provider_attempt_ledger', 'insert') as auth_insert,
       has_table_privilege('service_role', 'public.provider_attempt_ledger', 'insert') as svc_insert
from pg_class where relname = 'provider_attempt_ledger';
-- Expect: rls_enabled = true, anon_select = false, auth_insert = false,
-- svc_insert = true. After enabling FINANCE_LEDGER_WRITE_ENABLED, rows
-- appear per provider attempt:
select count(*) as ledger_rows,
       count(*) filter (where reconciliation_required) as unresolved
from public.provider_attempt_ledger;

select has_function_privilege('service_role', 'public.jevexa_polar(jsonb)', 'execute')
       as polar_service_only,
       has_function_privilege('anon', 'public.jevexa_polar(jsonb)', 'execute')
       as polar_anon_blocked,
       has_function_privilege('service_role', 'public.jevexa_cycle_grant(uuid)', 'execute')
       as helper_internal;
```

On a disposable database (never production), also run the SQL regression
suites after a fresh install or upgrade:

```bash
psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/polar-credit.sql
psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/boost-credit.sql
psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/polar-cycle.sql
psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/feature-quota-release.sql
```

Each suite rolls back all of its fixtures. `tests/polar-cycle.sql` covers
the P1-01 matrix: every upgrade pair, usage variants, multiple upgrades,
upgrade+renewal, upgrade+downgrade, downgrade+upgrade (no double grant),
pending downgrade renewal, Boost/welcome protection, duplicate and
out-of-order webhooks, annual Jan 31/Feb/leap resets, cancellation,
full/partial refunds and chargeback, reservation-deferred expiry, legacy
open cycles, and never-negative balances. The Lite→Pro zero-usage case
must reset to exactly 3,500 credits (plus any legitimate welcome/Boost
balance).

## Recovery

- A migration that errors inside its transaction rolls back completely;
  fix the cause (usually a missing prerequisite or a divergent live
  value the guard refused to overwrite) and re-run that one file. Do not
  hand-edit the ledger to claim a version that did not apply.
- If a migration applied but behaves wrongly, do not delete ledger rows or
  rewrite history: ship a new forward-fix migration. Customer balances
  and historical `credit_transactions` are never rewritten retroactively;
  any historical correction needs a separate read-only reconciliation and
  explicit owner approval before any deduction.
- Restore from backup only as a last resort and only with owner approval:
  it discards every write since the backup, including payments. Prefer
  forward fixes; the dated migrations are additive and backward-compatible
  by design.
- #25 specifically: it adds three columns and replaces three functions.
  Rolling it back is neither needed nor supported — the previous Worker
  ignores the columns, and the replaced functions preserve all prior
  behavior except the corrected expiry/reversal accounting. Legacy open
  cycles are estimated from the grant transaction plus same-checkout
  `polar:plan-change:` transactions (capped at the current allowance) and
  frozen on first touch; no wallet is touched by the migration itself.

## Production state (separate from this sequence)

This README is the canonical sequence, not a record of production.
Production state must be read from `public.applied_migrations` on the
production project before applying anything. Verified on production
2027-01-02: migrations **#1–#49 are all applied live** (ledger 49 rows), including #29
(`20261225000200`, applied 2026-12-29 after a fresh verified backup),
#40 (`20261229210000`, applied 2026-12-30 after a logical backup),
#41/#42 (applied 2026-12-31), #43 (`20261231000300`, CRM+Email flagship,
applied 2026-12-31), #44 (`20261231000400`, Workflow persistence,
applied 2026-12-31) and #45 (`20261231000500`, guest device+IP claim,
applied 2026-12-31; ledger 45 rows verified 2027-01-01). **#47
(`20270101000100`, workflow client-write revoke) was APPLIED
2027-01-01 in r161** after a fresh verified backup, before #46 (guard
exception in #46); ledger then 46 rows, client write grants verified 0.
**#46 (`20261231000600`, team invites) was APPLIED 2027-01-01 in r164**,
owner-approved, bundled with the copy/UI/i18n release after a fresh
verified logical backup (pre46, 53 tables/745 rows, restore drill pass);
ledger then 47 rows. **#48 (`20270102000100`, UltraMax DB hardening) was
APPLIED 2027-01-02**, owner-approved fix-all, after a fresh verified
logical backup (54 tables/757 rows) and a rolled-back rehearsal; ledger
48 rows, parity users=wallets=profiles, negatives 0. **#49
(`20270102000200`, ledger welcome backfill + webhook grant revoke) was
APPLIED 2027-01-02 in r176** after a fresh verified logical backup
(54 tables/777 rows, mode 600, outside repo) and a rolled-back rehearsal;
ledger 49 rows, backfill 16 rows/+1,594.00, every wallet ledger-diff 0,
balances unchanged, webhook client INSERT/UPDATE grants 0. Never re-apply
#46/#48/#49.
#37/#38 were applied once each on 2026-12-28; never re-apply #37/#38 or any
applied migration. **#50 (`20270102000300_welcome_grant_guard.sql`) is
SUPERSEDED/DUPLICATE for production**: its balance=0 signup-trigger
guard effect is already live there (verified 2027-01-02) while the
custom ledger top remains #49 — do not apply the #50 file to
production. **#51 (`20270102000400_welcome_credit_queue.sql`) is
PREPARED, not applied**; the coordinator applies it after a fresh
verified logical backup + rolled-back rehearsal, directly after #49,
taking the production ledger to 50 rows. Nothing in this paragraph
authorises applying anything.
Do not apply the full historical sequence to production.

## Legacy root-level scripts (not in the sequence)

These files under `supabase/` are historical/one-off scripts. Do not run
them as part of a fresh install or upgrade unless a specific, reviewed
task says so:

- `supabase/complete_credit_and_saas_schema.sql` — older combined schema snapshot
- `supabase/chat_flagship_upgrade_migration.sql`, `supabase/chat_tiers_migration.sql` — superseded chat migrations
- `supabase/monetization_ledger_cleanup_migration.sql` — one-off cleanup
- `supabase/safepay_billing_migration.sql`, `supabase/safepay_service_role_permissions_migration.sql` — retired SafePay gateway
- `supabase/credit_system_staging_verification.sql`, `supabase/fractional_credits_verification.sql` — read-only verification snippets

Superseded draft (not in the 49 sequence, never applied, do not run): `supabase/migrations/20261226000100_image_generation_events.sql` — the original image-events draft, renumbered/replaced by #35 (`20261228000500`). Image generation flag stays OFF until January funding + a controlled Standard/Quality test, even though #35 is applied.

Prepared, NOT applied (do not run without owner approval + fresh verified backup + disposable rehearsal): `supabase/migrations/20261231_social_studio_PREPARED_NOT_APPLIED.sql` — Social Studio tables (brand profiles/assets, social connections with encrypted tokens, campaigns, posts/variants, media, schedules, publish jobs/logs, analytics snapshots, comments, approvals, activity logs) with RLS owner-only policies. Whoever applies it must rename it to the next numbered migration and add the ledger entry.

## Dual ledger + legacy quarantine (D-10, 2027-01-02)

`public.applied_migrations` (custom ledger, 49 rows) is the ONLY source of
truth for what production has applied. The Supabase native ledger
(`list_migrations`) is incomplete by design (earlier migrations were applied
outside it; one entry is even misnamed) — never use it to decide what to
apply, and never hand-edit either ledger. Legacy root-level scripts, the
superseded `20261226000100_image_generation_events.sql` draft and the
prepared-not-applied social-studio file listed above are quarantined by
this README: do not run them on any database. They stay in place (tests and
history reference their paths); renaming/moving them is a separate reviewed
change. Staging (`jevexa-staging`) is paused on the free plan — unpause it
and confirm its ledger matches production before using it for rehearsals.
