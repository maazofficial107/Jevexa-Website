# Migration #29 — Owner Apply Checklist

File: `supabase/migrations/20261225000200_feature_quota_release.sql`
Ledger version: `20261225000200` (#29 of 29; production was at 28 /
`20261225000100` per owner record 2026-12-25 — re-read the ledger before
applying, step 2 below).

**What it does:** adds one RPC, `public.jevexa_feature_quota_release(uuid, uuid)`,
so when an OCR/Social/Analytics/Workflow run fails before settlement the
Worker can delete that exact feature-quota claim instead of the failed run
burning the user's daily quota. Until it is applied, Worker calls are
best-effort no-ops and the claim simply ages out of the 5-minute counting
window — **nothing is broken while you wait, and no deploy is needed after
applying** (the Worker already calls it).

## Review verdict (2026-12-26, read-only)

Safe to apply. Evidence from the SQL itself:

- `create or replace function` + `insert … on conflict (version) do nothing`
  → **idempotent**; re-running the whole file is a no-op.
- `security definer` with `set search_path = ''` and fully-qualified
  `public.` / `pg_catalog.` names → no search-path hijack surface.
- Delete is scoped to `id = p_claim_id AND user_id = p_user_id` → one exact
  claim belonging to that user; null inputs return `{released: false}`.
- `revoke all … from public, anon, authenticated` +
  `grant execute … to service_role` → only the Worker (service role) can
  call it; browser keys cannot.
- Touches no balances, no `credit_transactions`, no pricing, no plans.
  Worst case of a wrong call is one daily feature-quota slot returned.
- Ends with `notify pgrst, 'reload schema'` so PostgREST picks up the RPC.

Minor notes (not blockers, no change requested):

1. Unlike the web-search release (#27), this RPC has no "already settled"
   guard. The Worker only calls it on pre-settlement failure, and the blast
   radius is a quota slot, not credits — acceptable. A future forward
   migration could add the guard if feature-quota abuse ever appears.
2. No explicit `begin; … commit;` wrapper and no prerequisite check that
   `jevexa_feature_quota_claims` (#23) exists. Each statement is atomic on
   its own and the file is idempotent, so a partial failure is fixed by
   re-running the file. Production already has #23 (ledger 28), so the
   prerequisite holds — step 2 confirms it.
3. `supabase/migrations/README.md` header still says "27 numbered
   migrations" while its own table lists 29, and its verification block
   quotes pre-#28 engine rates. Cosmetic doc drift; fix in a docs pass,
   does not affect this migration.

## Owner steps (Supabase SQL Editor, ~5 minutes)

Do these in order. Stop and screenshot if any step errors — do not improvise
SQL, and never paste service-role keys or card details anywhere.

### 1. Backup first

Supabase Dashboard → your project → **Database → Backups**: confirm a recent
backup / PITR window exists (you took a manual backup 2026-12-25; a fresh
check costs nothing). This migration is additive and reversible (rollback
below), but the house rule is backup before any production migration.

### 2. Read current state (read-only)

SQL Editor → run:

```sql
select version, filename, applied_at
from public.applied_migrations
order by version asc;
```

Expect the last row to be `20261225000100` (#28) and **no**
`20261225000200` row yet. If `20261225000200` is already there, stop —
already applied, nothing to do. If the last row is older than #28, stop and
apply the missing migrations in order first (README "Upgrading" section).

### 3. Apply

Open `supabase/migrations/20261225000200_feature_quota_release.sql` from the
repo, copy the **entire file**, paste into a new SQL Editor query, Run.
Expect success with no errors (the `notify` returns no rows; that is fine).
Quiet period preferred, though this takes no table locks worth mentioning.

### 4. Verify (read-only)

```sql
-- Ledger: expect 29 rows, last = 20261225000200
select count(*) as ledger_rows, max(version) as latest
from public.applied_migrations;

-- Function exists and is service_role-only
select pg_catalog.to_regprocedure('public.jevexa_feature_quota_release(uuid, uuid)') is not null
         as release_rpc_exists,
       has_function_privilege('service_role', 'public.jevexa_feature_quota_release(uuid, uuid)', 'execute')
         as service_role_can_call,
       has_function_privilege('anon', 'public.jevexa_feature_quota_release(uuid, uuid)', 'execute')
         as anon_can_call,
       has_function_privilege('authenticated', 'public.jevexa_feature_quota_release(uuid, uuid)', 'execute')
         as authenticated_can_call;
```

Expect: `ledger_rows = 29`, `latest = 20261225000200`,
`release_rpc_exists = true`, `service_role_can_call = true`,
`anon_can_call = false`, `authenticated_can_call = false`.

Optional functional check (safe: fake ids, deletes nothing):

```sql
select public.jevexa_feature_quota_release(
  '00000000-0000-0000-0000-000000000000'::uuid,
  '00000000-0000-0000-0000-000000000000'::uuid);
-- expect {"released": false}
```

### 5. Done — tell Flexa

Send a screenshot of the step-4 results. No Worker deploy, no cache purge,
no setting to flip: the next failed feature run will release its quota claim
automatically.

## Rollback (only if something looks wrong)

The Worker treats a missing RPC as best-effort, so removing it restores the
exact pre-#29 behaviour (claims age out after 5 minutes). In SQL Editor:

```sql
drop function if exists public.jevexa_feature_quota_release(uuid, uuid);
notify pgrst, 'reload schema';
```

Leave the ledger row in place (never hand-edit `applied_migrations` to
rewrite history — house rule in the migrations README). If rollback is ever
needed permanently, ship a forward migration instead and note it here.
Restoring from backup is **not** warranted for this migration; it changes no
data.
