# Migration #29 — Gap-Fill Apply Package (owner-gated, NOT applied)

**Status (verified read-only 2026-12-28):** migration #29
(`supabase/migrations/20261225000200_feature_quota_release.sql`, ledger
version `20261225000200`) was **never applied to production**. Production
has #1–#28 and #30–#36; the custom `applied_migrations` ledger holds 34
rows ending at #35 (`20261228000500`), #36 is in the native Supabase
ledger only, and `public.jevexa_feature_quota_release(uuid, uuid)` does
not exist live. #37/#38 are prepared drafts, not applied.

**Effect today:** the Worker already calls the release RPC best-effort
when an OCR run fails before settlement (and, after the 2026-12-28 local
remediation, when Social/Analytics/Workflow credit reservation fails).
Until #29 lands those calls no-op and the failed run's feature-quota
claim counts for up to 5 minutes. Nothing else is broken; no deploy is
needed after applying.

**Why gap-fill is safe out of order:** #29 depends only on the ledger
(#16) and `public.jevexa_feature_quota_claims` (#23). No migration in
#30–#36 alters either. The original file is unchanged and idempotent
(`create or replace function`, revoke/grant, ledger insert
`on conflict do nothing`, `notify pgrst`): re-running it is a no-op, and
each statement is atomic, so a partial failure is fixed by re-running
the file. It touches no balances, `credit_transactions`, pricing, plans
or Polar data; the delete is scoped to the exact claim id + owner, null
inputs return `{"released": false}`, and EXECUTE is service_role-only
(`security definer`, `set search_path = ''`). Worst case of a wrong call
is one feature-quota slot returned — and even a post-settlement release
cannot double-free quota, because the settled usage row still counts.

## Gate — all four, in order, before production apply

1. **Verified backup (blocker B08).** Supabase Dashboard → Database →
   Backups: confirm a recent backup / PITR window, or take a manual
   `pg_dump` of the `public` schema stored outside the database. Record
   the preflight row counts. No verified backup = do not apply.
2. **Disposable-DB run.** On a throwaway PostgreSQL/Supabase-shaped
   database (never production): fresh-install sequence (bootstrap +
   #1–#38 per `supabase/migrations/README.md`), or at minimum a restored
   copy/snapshot shape with #23 applied and #29 absent; then apply the
   original #29 file and run:
   `psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/feature-quota-release.sql`
   plus `docs/migration-29-gap-fill/postflight.sql`. Expect
   `feature_quota_release_ok`, all postflight booleans as documented,
   and a second run of the #29 file changing nothing (idempotency).
3. **Owner approval** in plain words for this one file.
4. **Quiet period** preferred (the apply takes no meaningful table lock).

## Production steps (Supabase SQL Editor, ~5 minutes)

Stop and screenshot on any error. Never paste service-role keys or card
details anywhere.

1. Run `docs/migration-29-gap-fill/preflight.sql` (read-only). Expect:
   ledger + claims table + claim RPC exist, release RPC absent,
   `migration_29_recorded = false`, 34 ledger rows, latest
   `20261228000500`. If #29 is already recorded and the RPC exists,
   stop — already applied. If the claims table or #23 is missing, stop.
2. Confirm the verified backup from the gate above.
3. Open `supabase/migrations/20261225000200_feature_quota_release.sql`,
   copy the **entire file unchanged**, paste into a new SQL Editor
   query, Run. Expect success (the `notify` returns no rows).
4. Run `docs/migration-29-gap-fill/postflight.sql`. Expect: RPC exists,
   service_role can call, anon/authenticated cannot, 35 ledger rows,
   latest still `20261228000500`, #29 row present, security definer with
   empty search_path, both probes `{"released": false}`.
5. Send Flexa a screenshot of the postflight results. No Worker deploy,
   cache purge or setting flip. Next in sequence after #29: #37, then
   #38, each under its own gate.

## Rollback

Only if something looks wrong: run
`docs/migration-29-gap-fill/rollback.sql` (drops the RPC, reloads the
PostgREST schema). The Worker returns to best-effort no-op behaviour.
Leave the ledger row in place — never hand-edit `applied_migrations`;
a permanent removal ships as a forward migration. Backup restore is not
warranted: #29 changes no data.
