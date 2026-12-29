-- Final-master 2026-12-29 — PREPARED, NOT APPLIED.
-- Owner gates before applying (all required):
--   1. Fresh manual backup in Supabase dashboard, verified (size + time noted).
--   2. Duplicate check returns 0:
--      select lower(username), count(*) from public.profiles
--      where username is not null group by 1 having count(*) > 1;
--      (Verified 2026-12-29 read-only: 0 usernames stored, 0 duplicates.
--       Re-check immediately before applying.)
--   3. Apply in SQL editor, then verify:
--      select column_name from information_schema.columns
--      where table_name='profiles' and column_name='username';
-- Rollback: see 20261229210000_username_uniqueness_and_chat_tombstones.rollback.sql
-- Additive only. No destructive operations. Protected services untouched.

-- 1) Username uniqueness (claim table column on profiles).
alter table public.profiles add column if not exists username text;

alter table public.profiles
  add constraint profiles_username_format
  check (username is null or username ~ '^[a-z0-9_.-]{3,30}$');

create unique index if not exists profiles_username_unique
  on public.profiles (lower(username))
  where username is not null;

-- 2) Server tombstones so a deleted chat/memory cannot resurrect from a
-- stale device/tab. Worker writes with service role; RLS denies clients.
create table if not exists public.chat_tombstones (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id text not null,
  deleted_at timestamptz not null default now(),
  primary key (user_id, session_id)
);
create table if not exists public.memory_tombstones (
  user_id uuid not null references auth.users(id) on delete cascade,
  memory_id text not null,
  deleted_at timestamptz not null default now(),
  primary key (user_id, memory_id)
);
alter table public.chat_tombstones enable row level security;
alter table public.memory_tombstones enable row level security;
-- No client policies: service-role worker only.

-- Ledger registration (idempotent; runs only when owner applies this file).
insert into public.applied_migrations (version, filename, notes)
values ('20261229210000',
        'supabase/migrations/20261229210000_username_uniqueness_and_chat_tombstones.sql',
        'Username uniqueness + chat/memory tombstones; additive only, owner-applied after fresh verified backup')
on conflict (version) do nothing;
