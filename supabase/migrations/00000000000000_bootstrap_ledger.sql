-- Fresh-install bootstrap (P2-07): create the migration ledger FIRST.
--
-- Why this exists: baseline migration #11 (fractional_credits.sql) contains
-- a deprecation guard that references public.applied_migrations, but the
-- ledger table itself is only created by migration #16
-- (20261221000000_migration_ledger.sql). On a brand-new database the guard
-- fails to parse/plan ("relation public.applied_migrations does not
-- exist") before its to_regclass check can help, so the documented
-- sequence cannot complete a fresh install.
--
-- This file is the idempotent, documented fix: run it once, before
-- baseline #1 (and in any case before #11), ONLY on a fresh/restored
-- database where the ledger does not exist yet. It creates the empty
-- ledger table with exactly the DDL, RLS and grants of
-- 20261221000000_migration_ledger.sql, and inserts NO rows: migration #16
-- still registers the baseline versions when it runs, so the final ledger
-- is identical to an upgraded database.
--
-- Do NOT use this on an existing production database to "repair" a missing
-- ledger: if production has applied migrations but no ledger table, stop
-- and reconcile from a backup/audit instead of starting an empty ledger.
-- This file is not a numbered ledger migration and must not be recorded
-- in applied_migrations.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

create table if not exists public.applied_migrations (
  version text primary key check (version ~ '^[0-9]{14}$'),
  filename text not null unique,
  checksum_sha256 text,
  applied_at timestamptz not null default now(),
  applied_by text not null default current_user,
  notes text not null default ''
);

alter table public.applied_migrations enable row level security;
revoke all on public.applied_migrations from public, anon, authenticated;
grant select, insert on public.applied_migrations to service_role;

commit;
