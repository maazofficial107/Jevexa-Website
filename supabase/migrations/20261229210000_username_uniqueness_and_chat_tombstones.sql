-- Migration #40 (2026-12-29, repaired r120) — PREPARED, NOT APPLIED.
-- Username uniqueness + server deletion tombstones + clear-all watermarks
-- (findings S-04 / C-05). Additive only; no price/credit/payment change;
-- protected services untouched.
--
-- Owner gates before applying (ALL required, in this order):
--   1. Fresh manual backup in Supabase dashboard, verified (size + time
--      noted). No backup = do not apply.
--   2. Duplicate check returns 0 rows (only if the column already exists;
--      pre-migration it errors, which is the expected state; verified
--      2026-12-29 read-only: 0 usernames stored, 0 duplicates):
--        select lower(username), count(*) from public.profiles
--        where username is not null group by 1 having count(*) > 1;
--   3. The r120 Worker fixes are deployed first (username claim URL,
--      tombstone writes/checks, clear-all watermark). Applying this file
--      alone changes no behaviour; deploying the Worker first is safe
--      because it must degrade honestly (503 / local-only) until the
--      tables exist.
--   4. Apply this whole file once (SQL editor or psql ON_ERROR_STOP=1).
--      It is idempotent: a re-run after a partial/failed attempt, or an
--      accidental second run, is a no-op and must not error.
--   5. Verify (expect: username column, 3 tables with RLS on, ledger row):
--        select column_name from information_schema.columns
--        where table_schema='public' and table_name='profiles'
--          and column_name='username';
--        select relname, relrowsecurity from pg_class
--        where relname in ('chat_tombstones','memory_tombstones',
--                          'deletion_watermarks');
--        select version from public.applied_migrations
--        where version='20261229210000';
-- Rollback (exact; destructive to the data named there):
--   supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.rollback.sql
--
-- Worker contract (service-role only, via sbRequest PostgREST calls):
--   chat_tombstones(user_id, session_id, deleted_at)
--     PK (user_id, session_id). Upsert on chat delete
--     (Prefer: resolution=merge-duplicates). A chat_sessions upsert for a
--     tombstoned (user_id, session_id) whose client updated_at is at or
--     before deleted_at must be rejected (stale-device resurrection);
--     genuinely newer activity after deleted_at is a recreation and
--     clears the tombstone (worker-enforced, r120).
--   memory_tombstones(user_id, memory_id, deleted_at)
--     PK (user_id, memory_id); memory_id is the user_memories.id UUID
--     stored as text. Same reject-resurrection rule for memory writes.
--   deletion_watermarks(user_id, scope, cleared_at)
--     PK (user_id, scope), scope in ('chat','memory'). Upsert on
--     clear-all with cleared_at = server now(). Any chat/memory whose
--     client updated_at <= cleared_at for that scope must not resurrect;
--     genuinely new items created after cleared_at are unaffected.
--   Tombstone/watermark rows are deletion metadata only: no content,
--   no prompts, no titles. Kept until account deletion (FK cascade) —
--   pruning them would re-open cross-device resurrection from a stale
--   device, so there is deliberately no expiry here.

begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Prerequisites: ledger + #39 applied + profiles table present.
do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the numbered sequence first';
  end if;
  if not exists (select 1 from public.applied_migrations
                 where version = '20261228000900') then
    raise exception 'apply 20261228000900 (#39) first';
  end if;
  if pg_catalog.to_regclass('public.profiles') is null then
    raise exception 'public.profiles missing: username claim column has no home';
  end if;
end $$;

-- 1) Username uniqueness (claim column on profiles). Idempotent: the
--    format check is added only if absent (plain ADD CONSTRAINT would
--    error on re-run — the S-04 defect this repair removes).
alter table public.profiles add column if not exists username text;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'profiles_username_format'
      and conrelid = 'public.profiles'::pg_catalog.regclass
  ) then
    alter table public.profiles
      add constraint profiles_username_format
      check (username is null or username ~ '^[a-z0-9_.-]{3,30}$');
  end if;
end $$;

create unique index if not exists profiles_username_unique
  on public.profiles (lower(username))
  where username is not null;

-- 2) Server tombstones so a deleted chat/memory cannot resurrect from a
--    stale device/tab. Worker writes with the service role; RLS is on
--    with NO client policies and client grants revoked (same pattern as
--    #39 admin_mfa_recovery_codes). session_id/memory_id are text to
--    match chat_sessions.id (text) and to accept the memory UUID as
--    text without a cast failure path in the Worker.
create table if not exists public.chat_tombstones (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id text not null
    check (pg_catalog.length(session_id) between 1 and 200),
  deleted_at timestamptz not null default pg_catalog.now(),
  primary key (user_id, session_id)
);
create table if not exists public.memory_tombstones (
  user_id uuid not null references auth.users(id) on delete cascade,
  memory_id text not null
    check (pg_catalog.length(memory_id) between 1 and 200),
  deleted_at timestamptz not null default pg_catalog.now(),
  primary key (user_id, memory_id)
);

-- 3) Clear-all watermarks: one row per user per scope. Without this a
--    stale device can re-upload everything after "delete all" (C-05).
create table if not exists public.deletion_watermarks (
  user_id uuid not null references auth.users(id) on delete cascade,
  scope text not null check (scope in ('chat', 'memory')),
  cleared_at timestamptz not null default pg_catalog.now(),
  primary key (user_id, scope)
);

-- Lookup indexes: PKs already cover (user_id, id) point checks and
-- per-user listing; deleted_at indexes support admin/audit queries.
create index if not exists chat_tombstones_user_deleted_idx
  on public.chat_tombstones (user_id, deleted_at desc);
create index if not exists memory_tombstones_user_deleted_idx
  on public.memory_tombstones (user_id, deleted_at desc);

alter table public.chat_tombstones enable row level security;
alter table public.memory_tombstones enable row level security;
alter table public.deletion_watermarks enable row level security;

revoke all on table public.chat_tombstones
  from public, anon, authenticated;
revoke all on table public.memory_tombstones
  from public, anon, authenticated;
revoke all on table public.deletion_watermarks
  from public, anon, authenticated;
grant select, insert, update, delete
  on table public.chat_tombstones to service_role;
grant select, insert, update, delete
  on table public.memory_tombstones to service_role;
grant select, insert, update, delete
  on table public.deletion_watermarks to service_role;

comment on table public.chat_tombstones is
  'C-05 deletion metadata only (no content). Service-role Worker only; a tombstoned session_id must never resurrect.';
comment on table public.memory_tombstones is
  'C-05 deletion metadata only (no content). Service-role Worker only; a tombstoned memory_id must never resurrect.';
comment on table public.deletion_watermarks is
  'C-05 clear-all watermark per user/scope (chat|memory). Items with updated_at <= cleared_at must not resurrect.';

-- Ledger registration (idempotent; runs only when owner applies this file).
insert into public.applied_migrations (version, filename, notes)
values ('20261229210000',
        'supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.sql',
        'Username uniqueness + chat/memory tombstones + clear-all watermarks; additive only, owner-applied after fresh verified backup')
on conflict (version) do nothing;

commit;
