# JEVEXA Database Backup, Recovery & Owner Dashboard Steps

Updated 2027-01-02 (UltraMax audit findings D-01/D-02/D-03/D-10/D-11/D-12).
Production project: `JEVEXA` (`byopcuspgnhwsrmsxqvm`), PostgreSQL 17.
Custom migration ledger `public.applied_migrations`: **49 rows**, top
`20270102000200`. Parity check (counts only, service-role):
`select public.jevexa_db_parity_check();`

## What exists today (verified)

- Supabase plan/backups are **not readable through the connector** (no
  billing/backup tool in the allowlist). Owner record: **Free plan = no
  automatic backups, no PITR**, and free projects can pause after
  inactivity (staging `jevexa-staging` is already INACTIVE/paused;
  production was ACTIVE_HEALTHY on 2027-01-02).
- The working backup method is a **manual logical export** before every
  migration: `scripts/db-logical-backup.py` (authorised Supabase connector,
  per-table reads + full catalog schema). Latest: pre-#49 backup
  2027-01-02, 54 tables / 777 rows, integrity + row-count restore drill
  passed, stored outside the repo with chmod 600. It is **not** pg_dump or
  PITR: public schema only, no `auth.users` rows, no secrets, sequential
  reads (run it in a quiet period).
- Backup files contain user data. Never commit them, never put them in the
  repo, never share them outside the owner workspace.

## D-01/D-02 — owner decision needed (money database)

Before taking real Polar payments from unknown customers, pick one:

1. **Upgrade Supabase to Pro** (recommended before earning): daily
   automatic backups, no pausing, leaked-password protection unlocks
   (D-03). PITR is a paid add-on on top.
2. **Free nightly logical backup** (zero spend, weaker): schedule
   `scripts/db-logical-backup.py` nightly from a machine that has the
   Supabase connector authorised, keep at least 7 dated copies outside
   the database, and check the printed table/row counts + SHA-256 each
   morning. This cannot be fully automated from the repo alone: a GitHub
   Action would need a database connection secret added by the owner
   (never commit it), and an unattended agent cron can stall on an
   approval card. It also cannot restore `auth.users` — a full project
   loss would still need Supabase support / Pro backups.

Either way, keep the rule: **verified backup immediately before every
production migration**, then verify ledger + parity + counts after.

Pausing alert (free): point a free uptime monitor at
`https://jevexaai.com/api/health` (5-minute interval, alert to the owner
email) so a paused database is noticed in minutes, not by a customer.
Unpause staging before using it for migration rehearsals and confirm its
ledger matches production first.

## D-03 — leaked-password protection (owner, 2 minutes)

The connector has no Auth-settings tool, so this cannot be enabled from
here. Owner steps: Supabase Dashboard → project `JEVEXA` → Authentication
→ Policies (Password security) → enable **Leaked password protection**,
confirm the minimum password length, screenshot for the record (no
secrets in frame). If the toggle is locked behind Pro, it folds into the
D-01 upgrade decision. Security advisors on 2027-01-02: this is the only
WARN; everything else is INFO (`rls_enabled_no_policy` on service-role-only
tables, by design).

## D-10 — dual ledger / legacy SQL quarantine

`public.applied_migrations` is the only source of truth. The Supabase
native ledger is incomplete by design (and has one misnamed entry); never
decide applies from it, never hand-edit either ledger. Legacy root SQL,
the superseded image-events draft and the prepared social-studio file are
quarantined in `supabase/migrations/README.md` — do not run them. Create
database objects **only via numbered migrations** (dashboard SQL runs as
`supabase_admin`, whose default privileges auto-grant anon/authenticated
and cannot be changed by the migration role — D-07 residual).

## D-11 — secret scan + npm audit (owner/CI)

Working-tree pattern scan 2027-01-02: 705 tracked files, 0 long-secret
hits (1 `AKIA…` pattern inside a base64 proof-video chunk = false
positive). Full git-history scan and `npm audit` could not be completed
in the agent environment (shallow clone, no gitleaks binary, npm registry
audit endpoint returns 403 `policy_denied`). Owner/CI steps:

- GitHub repo → Settings → Code security: enable **secret scanning** and
  **push protection**, screenshot the result; or run
  `git fetch --unshallow && gitleaks detect` locally and share counts only.
- Run `npm audit` from an unrestricted network (dev-only deps:
  esbuild/wrangler; zero runtime npm dependencies) and share the summary.
- Rotate immediately if anything real is found; never paste secret values
  into chat.

## D-12 — admin MFA AAL2 (verified parts + owner proof)

Verified 2027-01-02: `wrangler.jsonc` pins
`JEVEXA_ADMIN_REQUIRE_AAL2=enforce`, Worker code fails closed on typo
values, 1 verified MFA factor enrolled, 10 recovery-code rows,
recovery RPCs are service-role only, `admin_mfa_recovery_codes` is
RLS-on with no client policy/grant. Not verifiable from here: a dashboard
variable override (keep_vars would preserve it) and a live AAL1 rejection.
Owner proof: Cloudflare dashboard screenshot of Worker variables showing
`JEVEXA_ADMIN_REQUIRE_AAL2=enforce` (non-secret vars only), plus one
admin-API attempt without MFA showing 403 `admin_mfa_required`.
